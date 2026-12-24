// Parent-side export orchestration, ported from the `export-video` IPC handler and
// helpers in upstream electron/main.ts (prepareExportAvatars, writeAudioVizGridFile,
// runWorkerExport, parallel segments, runConcatMp4, muxPcmAudioIntoVideo,
// replaceExportOutput). Electron APIs are replaced by plain Node.
import { fork, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { writeAudioVizGridFile } from './audio-viz.js';
import { probeOutputMedia, resolveFfmpegBinary } from './binaries.js';
import { resolveLocalMediaPath } from './media-server.js';
import { getParallelSegmentConcurrency, muxPcmAudioIntoVideo, runConcatMp4 } from './parallel.js';
import { getWorkerPath, PACKAGE_ROOT, replaceExportOutput } from './paths.js';
import {
  computeDurationInFrames,
  ProjectError,
  type CliRenderConfig,
  type ExportFormat,
  type ExportHardware,
  type ExportQuality,
  type LoadedProject,
} from './project.js';
import { prepareExportAvatars } from './remote-assets.js';

export interface ProgressPayload {
  progress: number;
  elapsedMs?: number;
  estimatedRemainingMs?: number | null;
  stage?: string;
}

export interface ExportRenderOptions {
  outputPath: string;
  quality?: ExportQuality;
  hardware?: ExportHardware;
  concurrency?: number;
  /** Abort the export: the worker receives a `cancel` IPC message, temp files are removed. */
  signal?: AbortSignal;
  onProgress?: (payload: ProgressPayload) => void;
  onWarning?: (message: string) => void;
}

export interface StillRenderOptions {
  outputPath: string;
  timeSeconds?: number;
  signal?: AbortSignal;
  onProgress?: (payload: ProgressPayload) => void;
  onWarning?: (message: string) => void;
}

/**
 * Thrown when a render was cancelled through options.signal (or the worker reported
 * cancellation). `error.code === 'EXPORT_CANCELLED'`, `error.cancelled === true`.
 */
export class ExportCancelledError extends Error {
  readonly code = 'EXPORT_CANCELLED';
  readonly cancelled = true;
  constructor(message = 'Export cancelled') {
    super(message);
    this.name = 'ExportCancelledError';
  }
}

const CANCEL_KILL_GRACE_MS = 8000;

const isCancellationLike = (error: any, signal?: AbortSignal): boolean => Boolean(
  signal?.aborted
  || error instanceof ExportCancelledError
  || error?.code === 'EXPORT_CANCELLED'
  || error?.cancelled === true
  || /Export cancelled/i.test(error?.message || ''),
);

const toCancellationError = (error: any, signal?: AbortSignal): ExportCancelledError => {
  if (error instanceof ExportCancelledError) return error;
  if (signal?.aborted) return new ExportCancelledError();
  return new ExportCancelledError(typeof error?.message === 'string' && error.message ? 'Export cancelled' : 'Export cancelled');
};

const throwIfAborted = (signal?: AbortSignal) => {
  if (signal?.aborted) {
    throw new ExportCancelledError();
  }
};

const MAX_WORKER_LOG_CHARS = 64 * 1024;
const WORKER_LOG_TRUNCATION_MARKER = '\n...[worker log truncated]...\n';

const compactWorkerLog = (text: string): string => stripVTControlCharacters(text)
  .replace(/\r\n?/g, '\n')
  .split('\n')
  .filter((line) => !/Setting the current frame to \d+|delayRender\(\).*handle was cleared after \d+ms/.test(line))
  .join('\n');

const appendWorkerLog = (current: string, chunk: Buffer | string): string => {
  const combined = compactWorkerLog(current + chunk.toString());
  if (combined.length <= MAX_WORKER_LOG_CHARS) return combined;
  const available = Math.max(0, MAX_WORKER_LOG_CHARS - WORKER_LOG_TRUNCATION_MARKER.length);
  const headLength = Math.ceil(available * 0.4);
  const tailLength = Math.max(0, available - headLength);
  return `${combined.slice(0, headLength)}${WORKER_LOG_TRUNCATION_MARKER}${combined.slice(-tailLength)}`;
};

export const runWorkerExport = (
  workerPath: string,
  message: Record<string, unknown>,
  onProgress?: (payload: ProgressPayload) => void,
  options: { signal?: AbortSignal } = {},
): Promise<any> => new Promise((resolve, reject) => {
  const signal = options.signal;
  if (signal?.aborted) {
    reject(new ExportCancelledError());
    return;
  }

  let workerStdErr = '';
  let workerStdOut = '';
  let settled = false;
  let cancelSent = false;
  let killTimer: NodeJS.Timeout | null = null;
  let exportTimeout: NodeJS.Timeout | null = null;
  let worker: ChildProcess;

  const detach = () => {
    signal?.removeEventListener('abort', onAbort);
    if (killTimer) {
      clearTimeout(killTimer);
      killTimer = null;
    }
    if (exportTimeout) {
      clearTimeout(exportTimeout);
      exportTimeout = null;
    }
  };

  const finishResolve = (value: any) => {
    if (settled) return;
    settled = true;
    detach();
    resolve(value);
  };

  const finishReject = (error: Error & { cancelled?: boolean; code?: string }) => {
    if (settled) return;
    settled = true;
    detach();
    reject(error);
  };

  const finishCancelled = () => {
    finishReject(new ExportCancelledError());
  };

  const sendCancelToWorker = () => {
    if (cancelSent || settled) return;
    cancelSent = true;
    try {
      worker.send({ type: 'cancel' });
    } catch {
      // The worker may already have exited.
    }
    // Remotion's cancelSignal normally settles the worker within a second or two.
    // If a stage cannot be interrupted (e.g. a stuck browser launch), kill it.
    killTimer = setTimeout(() => {
      if (settled) return;
      try { worker.kill(); } catch { /* ignore */ }
      finishCancelled();
    }, CANCEL_KILL_GRACE_MS);
    killTimer.unref?.();
  };

  function onAbort() {
    sendCancelToWorker();
  }

  worker = fork(workerPath, [], {
    windowsHide: true,
    // Pin cwd to the package root so Remotion's managed browser cache resolves to
    // <package>/node_modules/.remotion. Project paths in the payload are absolute.
    cwd: PACKAGE_ROOT,
    stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
    env: {
      ...process.env,
      POMCHAT_ROOT: PACKAGE_ROOT,
    },
  } as any);

  exportTimeout = setTimeout(() => {
    finishReject(new Error('Export timeout: operation took too long'));
    worker.kill();
  }, 5 * 60 * 60 * 1000);
  exportTimeout.unref?.();

  signal?.addEventListener('abort', onAbort, { once: true });

  worker.stdout?.on('data', (chunk) => {
    workerStdOut = appendWorkerLog(workerStdOut, chunk);
  });

  worker.stderr?.on('data', (chunk) => {
    workerStdErr = appendWorkerLog(workerStdErr, chunk);
  });

  worker.on('message', (message: any) => {
    if (!message) return;
    if (message.type === 'progress') {
      if (!cancelSent) onProgress?.(message.payload);
      return;
    }

    if (message.type === 'result') {
      finishResolve({
        ...message.payload,
        workerDetails: {
          stdout: workerStdOut.trim() || null,
          stderr: workerStdErr.trim() || null,
        },
      });
      worker.kill();
      return;
    }

    if (message.type === 'error') {
      if (cancelSent || signal?.aborted || message.payload?.cancelled === true) {
        finishCancelled();
        worker.kill();
        return;
      }
      const detail = [message.payload?.message, workerStdErr.trim() || '', workerStdOut.trim() || ''].filter(Boolean).join('\n');
      if (message.type === 'error' && typeof message.payload?.code === 'string') {
        // Preserve structured error codes raised by the worker (e.g. SNAPSHOT_TOO_LARGE).
        const coded = new Error(message.payload?.message || detail || 'Export failed') as Error & { cancelled?: boolean; code?: string };
        coded.code = message.payload.code;
        finishReject(coded);
        worker.kill();
        return;
      }
      const error = new Error(detail || 'Export failed') as Error & { cancelled?: boolean };
      error.cancelled = false;
      finishReject(error);
      worker.kill();
    }
  });

  worker.on('error', (error) => {
    if (cancelSent || signal?.aborted) {
      finishCancelled();
      return;
    }
    finishReject(error as Error & { cancelled?: boolean });
  });

  worker.on('exit', (code) => {
    if (settled) return;
    if (cancelSent || signal?.aborted) {
      finishCancelled();
      return;
    }
    const detail = code && code !== 0
      ? [
          `Export worker exited with code ${code}`,
          workerStdErr.trim() || '',
          workerStdOut.trim() || '',
        ].filter(Boolean).join('\n')
      : 'Export worker exited before returning a result';
    finishReject(new Error(detail));
  });

  try {
    worker.send(message);
  } catch (error) {
    finishReject(error instanceof Error ? error : new Error(String(error)));
    worker.kill();
  }
});

const CRF_BY_QUALITY: Record<ExportQuality, number> = { fast: 28, balance: 20, high: 14 };
const X264_PRESET_BY_QUALITY: Record<ExportQuality, string> = { fast: 'fast', balance: 'veryfast', high: 'ultrafast' };

const cloneConfig = (config: CliRenderConfig): CliRenderConfig => JSON.parse(JSON.stringify(config));

/**
 * Output extension selects alpha format: `.mov` -> mov-alpha (ProRes 4444), `.webm` ->
 * webm-alpha (VP8 + alpha). Other extensions keep the project exportFormat.
 */
export const resolveExportFormatForOutput = (outputPath: string, configured: ExportFormat): ExportFormat => {
  const ext = path.extname(outputPath).toLowerCase();
  if (ext === '.mov') return 'mov-alpha';
  if (ext === '.webm') return 'webm-alpha';
  return configured;
};

const buildRenderConfig = (
  project: LoadedProject,
  options: { quality?: ExportQuality; hardware?: ExportHardware; concurrency?: number },
  exportFormatOverride?: ExportFormat,
): { config: CliRenderConfig; warnings: string[] } => {
  const config = cloneConfig(project.config);
  const warnings = [...project.warnings];
  if (options.quality) {
    if (!['fast', 'balance', 'high'].includes(options.quality)) {
      throw new ProjectError(`Invalid quality "${options.quality}". Expected fast, balance or high.`, 'CLI_INVALID_OPTION');
    }
    config.exportQuality = options.quality;
  }
  if (options.hardware) {
    if (!['auto', 'gpu', 'cpu'].includes(options.hardware)) {
      throw new ProjectError(`Invalid hardware "${options.hardware}". Expected auto, gpu or cpu.`, 'CLI_INVALID_OPTION');
    }
    config.exportHardware = options.hardware;
  }
  if (options.concurrency !== undefined) {
    if (!Number.isFinite(options.concurrency) || options.concurrency < 1) {
      throw new ProjectError(`Invalid concurrency "${options.concurrency}". Expected a positive integer.`, 'CLI_INVALID_OPTION');
    }
    config.renderConcurrency = Math.round(options.concurrency);
  }
  // `.mov` / `.webm` output extensions select the corresponding alpha export format.
  if (exportFormatOverride) {
    config.exportFormat = exportFormatOverride;
  }
  // Same mapping the desktop app applies before calling export-video.
  config.crf = CRF_BY_QUALITY[config.exportQuality];
  config.x264Preset = X264_PRESET_BY_QUALITY[config.exportQuality];
  // A manually selected export range is a clip operation. Use lossless PCM rather
  // than stream-copy/AAC so the end of the clip has no codec padding (upstream rule).
  if (config.exportRangeCustomized === true && config.exportFormat !== 'webm-alpha') {
    config.audioTranscodeCodec = 'pcm-16';
  } else {
    delete config.audioTranscodeCodec;
  }
  return { config, warnings };
};

/** Shared preparation before forking the worker: remote avatars + audio viz analysis. */
const prepareConfigForWorker = async (
  config: CliRenderConfig,
  warnings: string[],
  onWarning?: (message: string) => void,
  signal?: AbortSignal,
): Promise<{ cleanup: () => void }> => {
  throwIfAborted(signal);
  const warn = (message: string) => {
    warnings.push(message);
    onWarning?.(message);
  };

  const controller = new AbortController();
  const relayAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', relayAbort, { once: true });
  }
  try {
    await prepareExportAvatars(config.speakers || {}, controller.signal, warn);
  } finally {
    signal?.removeEventListener('abort', relayAbort);
  }
  throwIfAborted(signal);

  let audioVizGridPath: string | null = null;
  const hasAudioViz = Array.isArray(config.background?.slides)
    && config.background.slides.some((slide: any) => slide?.type === 'audio-viz');
  if (config.audioPath && hasAudioViz) {
    // Precompute the analysis once (upstream main.ts writeAudioVizGridFile), then hand
    // it to the worker as a local file.
    const audioSource = resolveLocalMediaPath(config.audioPath) || config.audioPath;
    try {
      audioVizGridPath = await writeAudioVizGridFile(resolveFfmpegBinary(null), audioSource, os.tmpdir(), signal);
      if (signal?.aborted) {
        try { fs.rmSync(audioVizGridPath, { force: true }); } catch { /* ignore */ }
        throw new ExportCancelledError();
      }
      config.audioVizGridPath = audioVizGridPath;
    } catch (error) {
      if (signal?.aborted || error instanceof ExportCancelledError) {
        if (audioVizGridPath) {
          try { fs.rmSync(audioVizGridPath, { force: true }); } catch { /* ignore */ }
        }
        throw new ExportCancelledError();
      }
      console.error('Failed to prepare the audio visualization grid for export:', error);
      warn(`Audio visualization analysis failed; rendering without it (${error instanceof Error ? error.message : String(error)})`);
    }
  }
  throwIfAborted(signal);

  return {
    cleanup: () => {
      if (audioVizGridPath) {
        try {
          fs.rmSync(audioVizGridPath, { force: true });
        } catch {
          // The analysis file lives in the temp directory; leaving it behind is harmless.
        }
      }
    },
  };
};

const ensureOutputDirectory = (outputPath: string) => {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
};

const makeTemporaryOutputPath = (outputPath: string, extension: string, marker = 'part') => {
  const baseName = path.basename(outputPath, path.extname(outputPath));
  return path.join(
    path.dirname(outputPath),
    `.${baseName}.${process.pid}.${Date.now()}.${marker}${extension}`,
  );
};

const removeFileQuietly = (filePath: string | null | undefined) => {
  if (!filePath) return;
  try {
    fs.rmSync(filePath, { force: true });
  } catch {
    // Best effort cleanup; never mask the original error.
  }
};

const getRealTempRoot = (): string => (fs.realpathSync.native ? fs.realpathSync.native(os.tmpdir()) : fs.realpathSync(os.tmpdir()));

interface ParallelExportContext {
  workerPath: string;
  config: CliRenderConfig;
  exportRange: { start: number; end: number };
  outputPath: string;
  temporaryOutputPath: string;
  onProgress?: (payload: ProgressPayload) => void;
  signal?: AbortSignal;
}

/**
 * Two-worker parallel export, ported from upstream main.ts `export-video` handler.
 * The range is split into two equal frame segments (floor(total/2)); each worker renders
 * one segment, then the segments are concatenated (stream copy, reencode fallback) and,
 * for local audio, the full PCM audio track is muxed over the concatenated video.
 */
const runParallelExport = async ({
  workerPath,
  config,
  exportRange,
  outputPath,
  temporaryOutputPath,
  onProgress,
  signal,
}: ParallelExportContext): Promise<any | null> => {
  const fps = typeof config.fps === 'number' && Number.isFinite(config.fps) ? config.fps : 30;
  const totalFrames = computeDurationInFrames(exportRange.start, exportRange.end, fps);
  const firstSegmentFrames = Math.floor(totalFrames / 2);
  if (firstSegmentFrames < 1 || totalFrames - firstSegmentFrames < 1) {
    return null;
  }
  throwIfAborted(signal);

  const splitTime = exportRange.start + firstSegmentFrames / fps;
  const tempDir = fs.mkdtempSync(path.join(getRealTempRoot(), 'pomchat-parallel-export-'));
  const outputExt = path.extname(outputPath) || '.mp4';
  const localAudioSourcePath = resolveLocalMediaPath(config.audioPath);
  const shouldPcmMuxParallelAudio = Boolean(localAudioSourcePath && fs.existsSync(localAudioSourcePath));
  // Remote (non-local) audio is rendered inside each segment as PCM and concatenated.
  const shouldPcmTranscodeParallelRenderedAudio = Boolean(config.audioPath && !shouldPcmMuxParallelAudio);
  // Remotion only permits H.264 + PCM when the intermediate file uses a MOV/MKV extension.
  const segmentOutputExt = shouldPcmTranscodeParallelRenderedAudio ? '.mov' : outputExt;
  const segmentAPath = path.join(tempDir, `segment-a${segmentOutputExt}`);
  const segmentBPath = path.join(tempDir, `segment-b${segmentOutputExt}`);
  const perSegmentConcurrency = getParallelSegmentConcurrency(config.renderConcurrency);
  const workerProgress = [0, 0];
  const startedAt = Date.now();

  const parallelSegmentConfig: CliRenderConfig = shouldPcmMuxParallelAudio
    ? { ...config, audioPath: '' }
    : shouldPcmTranscodeParallelRenderedAudio
      ? { ...config, audioTranscodeCodec: 'pcm-16' }
      : { ...config };

  // If one segment fails (non-cancel), cancel the sibling worker instead of leaving it rendering.
  const siblingAbort = new AbortController();
  const segmentSignal = signal ? AbortSignal.any([signal, siblingAbort.signal]) : siblingAbort.signal;

  const emitProgress = (payload: ProgressPayload) => {
    onProgress?.(payload);
  };

  try {
    const aggregateProgress = (segmentIndex: number, payload: any) => {
      workerProgress[segmentIndex] = Math.max(0, Math.min(1, payload?.progress || 0));
      const combined = (workerProgress[0] + workerProgress[1]) / 2;
      emitProgress({
        ...payload,
        // The worker already reserves 0–10% for preparation and 10–95%
        // for encoding. Keep that allocation when aggregating two workers.
        progress: Math.min(0.95, combined),
        stage: `Parallel render ${segmentIndex + 1}/2: ${payload?.stage || 'Rendering'}`,
      });
    };

    const runSegment = (segmentIndex: number) => runWorkerExport(
      workerPath,
      {
        type: 'render',
        payload: {
          ...parallelSegmentConfig,
          outputPath: segmentIndex === 0 ? segmentAPath : segmentBPath,
          exportRange: segmentIndex === 0
            ? { start: exportRange.start, end: splitTime }
            : { start: splitTime, end: exportRange.end },
          renderConcurrency: perSegmentConcurrency,
        },
      },
      (payload) => aggregateProgress(segmentIndex, payload),
      { signal: segmentSignal },
    );

    const settled: Array<{ status: 'fulfilled'; value: any } | { status: 'rejected'; reason: any }> = new Array(2);
    let failure: any = null;
    const tasks = [0, 1].map((segmentIndex) => runSegment(segmentIndex).then(
      (value) => {
        settled[segmentIndex] = { status: 'fulfilled', value };
      },
      (reason) => {
        settled[segmentIndex] = { status: 'rejected', reason };
        if (!failure) {
          failure = reason;
          // Cancel the sibling segment if this was not already a user cancellation.
          if (!isCancellationLike(reason, signal)) {
            siblingAbort.abort();
          }
        }
      },
    ));
    await Promise.all(tasks);

    if (failure) {
      if (isCancellationLike(failure, signal) || isCancellationLike(settled.find((entry) => entry.status === 'rejected')?.reason, signal)) {
        throw toCancellationError(failure, signal);
      }
      throw failure;
    }
    throwIfAborted(signal);

    emitProgress({
      progress: 0.97,
      elapsedMs: Date.now() - startedAt,
      estimatedRemainingMs: null,
      stage: 'Concatenating parallel segments',
    });

    const concatenatedVideoPath = shouldPcmMuxParallelAudio
      ? path.join(tempDir, `concatenated${outputExt}`)
      : temporaryOutputPath;
    const concatStartedAt = Date.now();
    const concatResult = runConcatMp4([segmentAPath, segmentBPath], concatenatedVideoPath);
    const concatMs = Date.now() - concatStartedAt;

    const segmentDiagnostics = settled
      .map((entry) => (entry.status === 'fulfilled' ? entry.value?.renderDiagnostics : null))
      .filter(Boolean);
    const renderedDurationSeconds = segmentDiagnostics.reduce((total: number, diagnostics: any) => (
      total + (typeof diagnostics.renderedDurationSeconds === 'number' ? diagnostics.renderedDurationSeconds : 0)
    ), 0);
    const durationSeconds = Math.max(0.1, renderedDurationSeconds || (exportRange.end - exportRange.start));

    let parallelAudioMuxResult: { audioMode: string; audioEncoder: string } | null = null;
    let audioMuxMs = 0;
    if (shouldPcmMuxParallelAudio) {
      throwIfAborted(signal);
      emitProgress({
        progress: 0.985,
        elapsedMs: Date.now() - startedAt,
        estimatedRemainingMs: null,
        stage: 'Muxing PCM audio',
      });
      const audioMuxStartedAt = Date.now();
      parallelAudioMuxResult = muxPcmAudioIntoVideo({
        silentVideoPath: concatenatedVideoPath,
        audioSourcePath: localAudioSourcePath as string,
        outputPath: temporaryOutputPath,
        startTime: Math.max(0, exportRange.start || 0),
        duration: durationSeconds,
      });
      audioMuxMs = Date.now() - audioMuxStartedAt;
    }
    throwIfAborted(signal);

    const outputMedia = probeOutputMedia(temporaryOutputPath);
    const elapsedMs = Date.now() - startedAt;
    const actualEncoders = [...new Set(segmentDiagnostics.map((diagnostics: any) => diagnostics.actualEncoder).filter(Boolean))];
    const expectedEncoders = [...new Set(segmentDiagnostics.map((diagnostics: any) => diagnostics.expectedEncoder).filter(Boolean))];
    const hardwareStates = segmentDiagnostics
      .map((diagnostics: any) => diagnostics.hardwareAccelerated)
      .filter((value: unknown): value is boolean => typeof value === 'boolean');
    const segmentHardwareAccelerated = hardwareStates.length === 2 ? hardwareStates.every(Boolean) : null;
    const finalEncoder = concatResult.videoEncoder || actualEncoders[0] || expectedEncoders[0] || null;
    const finalHardwareAccelerated = concatResult.mode === 'reencode' ? false : segmentHardwareAccelerated;
    const audioPipelines = [
      ...segmentDiagnostics.map((diagnostics: any) => diagnostics.audioPipeline),
      ...(parallelAudioMuxResult ? ['ffmpeg-postmux'] : []),
    ].filter(Boolean);
    const audioMuxModes = [
      ...segmentDiagnostics.map((diagnostics: any) => diagnostics.audioMuxMode),
      parallelAudioMuxResult?.audioMode,
    ].filter(Boolean);
    // Aggregate view for the parallel path. audioPipeline/audioMuxMode are convenience
    // fields for CLI summaries; audioPipelines/audioMuxModes keep upstream's set shape.
    const primaryAudioPipeline = parallelAudioMuxResult ? 'ffmpeg-postmux' : (audioPipelines[0] ?? null);
    const primaryAudioMuxMode = parallelAudioMuxResult?.audioMode ?? (audioMuxModes[0] ?? null);
    const renderDiagnostics = {
      mode: 'parallel-segments',
      requestedHardware: config.exportHardware || 'auto',
      actualEncoders,
      expectedEncoders,
      finalEncoder,
      finalEncoderSource: concatResult.mode === 'reencode' ? 'parallelConcat' : 'segmentCopy',
      encoderSources: [...new Set(segmentDiagnostics.map((diagnostics: any) => diagnostics.encoderSource).filter(Boolean))],
      ffmpegVideoEncoders: [...new Set(segmentDiagnostics.flatMap((diagnostics: any) => diagnostics.ffmpegVideoEncoders || []))],
      hardwareAccelerated: finalHardwareAccelerated,
      browserGls: [...new Set(segmentDiagnostics.map((diagnostics: any) => diagnostics.browserGl).filter(Boolean))],
      fallbackUsed: segmentDiagnostics.some((diagnostics: any) => diagnostics.fallbackUsed),
      concatMode: concatResult.mode,
      concatVideoEncoder: concatResult.videoEncoder,
      concatAudioEncoder: concatResult.audioEncoder,
      audioPipelines: [...new Set(audioPipelines)],
      audioMuxModes: [...new Set(audioMuxModes)],
      audioPipeline: primaryAudioPipeline,
      audioMuxMode: primaryAudioMuxMode,
      audioTranscodeCodec: parallelAudioMuxResult?.audioEncoder
        || segmentDiagnostics.map((diagnostics: any) => diagnostics.audioTranscodeCodec).find(Boolean)
        || null,
      audioMuxMs: parallelAudioMuxResult ? audioMuxMs : null,
      outputMedia,
      concatMs,
      renderedDurationSeconds: durationSeconds,
      exportParallelSegments: {
        totalFrames,
        firstSegmentFrames,
        secondSegmentFrames: totalFrames - firstSegmentFrames,
        splitTime,
        perSegmentConcurrency,
        segmentRange: [
          { start: exportRange.start, end: splitTime },
          { start: splitTime, end: exportRange.end },
        ],
        localAudioMuxed: shouldPcmMuxParallelAudio,
        renderedAudioAsPcm: shouldPcmTranscodeParallelRenderedAudio,
      },
      segments: segmentDiagnostics,
    };
    const encoderLabel = finalEncoder || 'unknown';
    const accelerationLabel = renderDiagnostics.hardwareAccelerated === true
      ? 'hardware'
      : renderDiagnostics.hardwareAccelerated === false
        ? 'software'
        : 'unconfirmed';
    return {
      success: true,
      outputPath,
      elapsedMs,
      realTimeFactor: elapsedMs / (durationSeconds * 1000),
      renderDiagnostics,
      message: `Exported with parallel segments in ${(elapsedMs / 1000).toFixed(2)}s, encoder ${encoderLabel} (${accelerationLabel}), concat ${(concatMs / 1000).toFixed(2)}s${parallelAudioMuxResult ? `, audio ${parallelAudioMuxResult.audioMode}` : ''}`,
    };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
};

export const exportVideo = async (project: LoadedProject, options: ExportRenderOptions) => {
  if (!options.outputPath) {
    throw new ProjectError('Missing output path (-o <file>).', 'CLI_MISSING_OUTPUT');
  }
  const signal = options.signal;
  const exportStartedAt = Date.now();
  const outputPath = path.resolve(options.outputPath);
  const formatOverride = resolveExportFormatForOutput(outputPath, project.config.exportFormat);
  ensureOutputDirectory(outputPath);
  const { config, warnings } = buildRenderConfig(project, options, formatOverride);
  const outputExtension = path.extname(outputPath)
    || (config.exportFormat === 'mov-alpha' ? '.mov' : config.exportFormat === 'webm-alpha' ? '.webm' : '.mp4');
  const temporaryOutputPath = makeTemporaryOutputPath(outputPath, outputExtension);
  config.outputPath = temporaryOutputPath;
  let cleanup = () => undefined as void;

  try {
    throwIfAborted(signal);
    const prepared = await prepareConfigForWorker(config, warnings, options.onWarning, signal);
    cleanup = prepared.cleanup;
    throwIfAborted(signal);
    const workerPath = getWorkerPath();

    const canUseParallelSegments = Boolean(
      config.exportParallelSegments === true
      && config.exportFormat !== 'mov-alpha'
      && config.exportFormat !== 'webm-alpha'
      && config.exportRange
      && typeof config.exportRange.start === 'number'
      && typeof config.exportRange.end === 'number'
      && config.exportRange.end > config.exportRange.start,
    );

    let result: any = null;
    if (canUseParallelSegments) {
      result = await runParallelExport({
        workerPath,
        config,
        exportRange: config.exportRange,
        outputPath,
        temporaryOutputPath,
        onProgress: options.onProgress,
        signal,
      });
    }

    if (!result) {
      throwIfAborted(signal);
      result = await runWorkerExport(
        workerPath,
        { type: 'render', payload: config },
        options.onProgress,
        { signal },
      );
    }

    throwIfAborted(signal);
    replaceExportOutput(temporaryOutputPath, outputPath);
    return {
      success: true as const,
      outputPath,
      elapsedMs: result.elapsedMs as number,
      realTimeFactor: result.realTimeFactor as number,
      message: result.message as string,
      renderDiagnostics: result.renderDiagnostics ?? null,
      warnings,
    };
  } catch (error: any) {
    removeFileQuietly(temporaryOutputPath);
    if (isCancellationLike(error, signal)) {
      throw toCancellationError(error, signal);
    }
    throw error;
  } finally {
    cleanup();
  }
};

export const renderStill = async (project: LoadedProject, options: StillRenderOptions) => {
  if (!options.outputPath) {
    throw new ProjectError('Missing output path (-o <file>).', 'CLI_MISSING_OUTPUT');
  }
  const signal = options.signal;
  const outputPath = path.resolve(options.outputPath);
  const timeSeconds = options.timeSeconds ?? 0;
  if (!Number.isFinite(timeSeconds) || timeSeconds < 0) {
    throw new ProjectError(`Invalid --time value: ${String(options.timeSeconds)}. Expected seconds >= 0.`, 'CLI_INVALID_OPTION');
  }
  const { config, warnings } = buildRenderConfig(project, {});
  // Stills are always a single frame; parallel segments do not apply.
  config.exportParallelSegments = false;
  const fps = config.fps;
  const durationInFrames = computeDurationInFrames(config.exportRange.start, config.exportRange.end, fps);
  const durationSeconds = durationInFrames / fps;
  if (timeSeconds > durationSeconds + 1e-6) {
    throw new ProjectError(
      `--time ${timeSeconds}s is outside the rendered range (0-${durationSeconds.toFixed(3)}s).`,
      'CLI_TIME_OUT_OF_RANGE',
    );
  }
  const frame = Math.max(0, Math.min(durationInFrames - 1, Math.round(timeSeconds * fps)));
  ensureOutputDirectory(outputPath);
  const extension = path.extname(outputPath) || '.png';
  const stillTempPath = makeTemporaryOutputPath(outputPath, extension);
  config.outputPath = stillTempPath;
  config.frame = frame;
  let cleanup = () => undefined as void;

  try {
    throwIfAborted(signal);
    const prepared = await prepareConfigForWorker(config, warnings, options.onWarning, signal);
    cleanup = prepared.cleanup;
    throwIfAborted(signal);
    const workerPath = getWorkerPath();
    const result = await runWorkerExport(
      workerPath,
      { type: 'still', payload: config },
      options.onProgress,
      { signal },
    );
    throwIfAborted(signal);
    replaceExportOutput(stillTempPath, outputPath);
    return {
      success: true as const,
      outputPath,
      width: result.width as number,
      height: result.height as number,
      fps: result.fps as number,
      frame: result.frame as number,
      durationInFrames: result.durationInFrames as number,
      requestedTimeSeconds: timeSeconds,
      compositionTimeSeconds: result.compositionTimeSeconds as number,
      elapsedMs: result.elapsedMs as number,
      browserGl: result.browserGl as string,
      message: result.message as string,
      warnings,
    };
  } catch (error: any) {
    removeFileQuietly(stillTempPath);
    if (isCancellationLike(error, signal)) {
      throw toCancellationError(error, signal);
    }
    throw error;
  } finally {
    cleanup();
  }
};
