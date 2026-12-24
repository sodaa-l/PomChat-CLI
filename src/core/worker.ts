// Headless export worker, ported from upstream electron/remotion-worker.cjs.
// Differences from upstream:
//  - Electron packaging lookups (process.resourcesPath, app.asar) removed; modules come
//    from the regular node_modules tree and the composition from <package>/src/remotion.
//  - Browser is resolved via Remotion ensureBrowser (Chrome Headless Shell) unless
//    POMCHAT_BROWSER_EXECUTABLE is set.
//  - Adds a "still" job type (renderStill) next to "render".
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bundle } from '@remotion/bundler';
import {
  ensureBrowser,
  makeCancelSignal,
  openBrowser,
  renderFrames,
  renderMedia,
  renderStill,
  selectComposition,
} from '@remotion/renderer';
import { patchMacCompositorBinaries, probeOutputMedia, resolveFfmpegBinary } from './binaries.js';
import { muxAudioIntoVideo, prepareInputProps } from './media-prep.js';
import { createLocalMediaServer, resolveLocalMediaPath } from './media-server.js';
import {
  getRemotionBundleCacheDir,
  PACKAGE_ROOT,
  pruneCacheSubdirs,
  REMOTION_ENTRY_POINT,
  SNAPSHOT_ENTRY_POINT,
} from './paths.js';
import {
  SNAPSHOT_COMPOSITION_ID,
  SNAPSHOT_HEIGHT_MARKER,
  SNAPSHOT_MAX_OUTPUT_PIXELS,
  SNAPSHOT_MAX_OUTPUT_SIDE,
  SNAPSHOT_MEASURE_CANVAS_HEIGHT,
  SNAPSHOT_VIDEO_EXT_RE,
  type SnapshotCompositionProps,
} from '../snapshot/types';
import { toMediaUrl } from './media-server.js';
import { planFrames, renderSparse } from './static-frames.js';

let activeCancel: (() => void) | null = null;
let cancelRequested = false;
const bundleCache = new Map<string, Promise<string>>();

const getBrowserExecutable = (): string | null => {
  const fromEnv = process.env.POMCHAT_BROWSER_EXECUTABLE?.trim();
  return fromEnv ? path.resolve(fromEnv) : null;
};

const getRenderConcurrency = (requestedConcurrency: unknown): number => {
  const cpuCount = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  const maxConcurrency = Math.max(1, cpuCount);
  if (typeof requestedConcurrency !== 'number' || !Number.isFinite(requestedConcurrency)) {
    return Math.min(maxConcurrency, 8);
  }
  return Math.max(1, Math.min(maxConcurrency, Math.round(requestedConcurrency)));
};

const estimateRemainingMs = (elapsedMs: number, progress: number): number | null => {
  if (progress <= 0 || progress >= 1) {
    return null;
  }
  return Math.max(0, Math.round(elapsedMs * ((1 - progress) / progress)));
};

const sendMessage = (message: unknown) => {
  if (typeof process.send === 'function') {
    process.send(message);
  }
};

const computeRemotionBundleFingerprint = (entryPoint: string): string => {
  const appBaseDir = PACKAGE_ROOT;
  const hash = crypto.createHash('sha1');
  hash.update(`v1|${entryPoint}|${process.platform}|${process.arch}`);

  const hashFile = (filePath: string) => {
    try {
      const stat = fs.statSync(filePath);
      if (stat.isFile()) {
        hash.update(`|${path.relative(appBaseDir, filePath)}:${stat.size}:${stat.mtimeMs}`);
      }
    } catch {
      // Ignore optional paths.
    }
  };

  const hashTree = (dirPath: string) => {
    if (!fs.existsSync(dirPath)) return;
    const entries = fs.readdirSync(dirPath, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        hashTree(fullPath);
      } else if (entry.isFile()) {
        hashFile(fullPath);
      }
    }
  };

  hashFile(path.join(appBaseDir, 'package.json'));
  hashFile(path.join(appBaseDir, 'src', 'fontPresets.ts'));
  hashFile(path.join(appBaseDir, 'src', 'utils', 'avatarFallback.ts'));
  hashTree(path.join(appBaseDir, 'src', 'remotion'));
  hashTree(path.join(appBaseDir, 'src', 'components', 'chat'));
  hashTree(path.join(appBaseDir, 'src', 'snapshot'));

  return hash.digest('hex').slice(0, 16);
};

const getBundle = async (entryPoint: string = REMOTION_ENTRY_POINT): Promise<string> => {
  const cached = bundleCache.get(entryPoint);
  if (cached) {
    return cached;
  }
  if (!fs.existsSync(entryPoint)) {
    throw new Error(`Remotion entry not found: ${entryPoint} (is POMCHAT_ROOT / package src present?)`);
  }

  const cacheRoot = getRemotionBundleCacheDir();
  const fingerprint = computeRemotionBundleFingerprint(entryPoint);
  const dirName = `bundle-${fingerprint}`;
  const targetDir = path.join(cacheRoot, dirName);
  const readyMarker = path.join(targetDir, '.bundle-ready');
  const indexHtml = path.join(targetDir, 'index.html');

  if (fs.existsSync(readyMarker) && fs.existsSync(indexHtml)) {
    const ready = Promise.resolve(targetDir);
    bundleCache.set(entryPoint, ready);
    return ready;
  }

  const stagingDir = path.join(cacheRoot, `${dirName}.tmp-${process.pid}-${Date.now()}`);
  const pending = (async () => {
    try {
      const builtDir = await bundle({
        entryPoint,
        outDir: stagingDir,
        onProgress: () => undefined,
      });
      fs.writeFileSync(path.join(builtDir, '.bundle-ready'), 'ok');
      try {
        fs.renameSync(builtDir, targetDir);
      } catch (renameError) {
        fs.rmSync(builtDir, { recursive: true, force: true });
        if (!fs.existsSync(readyMarker) || !fs.existsSync(indexHtml)) {
          throw renameError;
        }
      }
      pruneCacheSubdirs(cacheRoot, dirName, 2);
      return targetDir;
    } catch (error) {
      fs.rmSync(stagingDir, { recursive: true, force: true });
      bundleCache.delete(entryPoint);
      throw error;
    }
  })();
  bundleCache.set(entryPoint, pending);
  return pending;
};

const ENCODING_PROGRESS_START = 0.1;
const ENCODING_PROGRESS_END = 0.95;

const runRender = async (config: any) => {
  const startedAt = Date.now();
  const { cancelSignal, cancel } = makeCancelSignal();
  activeCancel = cancel;
  if (cancelRequested) {
    cancel();
  }
  const mediaServer = await createLocalMediaServer();
  const binariesDirectory = patchMacCompositorBinaries();
  const browserExecutable = getBrowserExecutable();

  const resolveHardwareStrategy = () => {
    const mode = config.exportHardware || 'auto';

    if (mode === 'cpu') {
      return { hardwareAcceleration: 'disable', gl: 'swiftshader' };
    }
    if (mode === 'gpu') {
      // Remotion 4.0.484+ supports NVIDIA NVENC on Windows; keep GPU preference but
      // allow the software retry below.
      return { hardwareAcceleration: 'if-possible', gl: 'angle' };
    }
    // Auto mode: platform-aware defaults
    if (process.platform === 'darwin') {
      return { hardwareAcceleration: 'disable', gl: 'swiftshader' };
    }
    return { hardwareAcceleration: 'if-possible', gl: 'angle' };
  };

  const hardwareStrategy = resolveHardwareStrategy();
  const isBrowserGlError = (error: any, failedStage: string) => {
    const message = (error && error.message ? error.message : '').toLowerCase();
    if (failedStage === 'browser') {
      return true;
    }
    return (
      message.includes('gpu process') ||
      message.includes('angle') ||
      message.includes('swiftshader') ||
      message.includes('webgl') ||
      message.includes('egl') ||
      message.includes('vulkan') ||
      message.includes('opengl') ||
      message.includes('d3d11') ||
      message.includes('direct3d')
    );
  };
  const isVideoEncoderError = (error: any) => {
    const message = (error && error.message ? error.message : '').toLowerCase();
    return (
      message.includes('hardware acceleration') ||
      message.includes('hardware encoder') ||
      message.includes('nvenc') ||
      message.includes('nvcuda') ||
      message.includes('libcuda') ||
      message.includes('videotoolbox') ||
      message.includes('error while opening encoder') ||
      message.includes('failed to initialize encoder') ||
      message.includes('no capable devices found')
    );
  };
  const resolveNextFallbackStrategy = (strategy: any, error: any, failedStage: string, isAlphaExport: boolean) => {
    const canFallbackGl = strategy.gl !== 'swiftshader';
    const canFallbackEncoder = !isAlphaExport && strategy.hardwareAcceleration !== 'disable';
    const glFailed = canFallbackGl && isBrowserGlError(error, failedStage);
    const encoderFailed = canFallbackEncoder && isVideoEncoderError(error);

    if (glFailed && !encoderFailed) {
      return {
        strategy: { ...strategy, gl: 'swiftshader' },
        reason: 'Browser GPU/ANGLE unavailable, falling back to SwiftShader',
        progressLabel: 'Browser GPU unavailable, retrying with SwiftShader',
      };
    }
    if (encoderFailed && !glFailed) {
      return {
        strategy: { ...strategy, hardwareAcceleration: 'disable' },
        reason: 'Hardware video encoder unavailable, falling back to software encoder',
        progressLabel: 'Hardware encoder unavailable, retrying with software encoder',
      };
    }
    if (glFailed || encoderFailed) {
      return {
        strategy: { hardwareAcceleration: 'disable', gl: 'swiftshader' },
        reason: 'GPU and hardware encoder unavailable, falling back to CPU',
        progressLabel: 'GPU unavailable, retrying with CPU',
      };
    }
    return null;
  };

  try {
    const inputProps = prepareInputProps(config, mediaServer, binariesDirectory);
    const localAudioSourcePath = resolveLocalMediaPath(config.audioPath);
    const exportFormat = config.exportFormat === 'mov-alpha' || config.exportFormat === 'webm-alpha' ? config.exportFormat : 'mp4';
    const isMovAlpha = exportFormat === 'mov-alpha';
    const isWebmAlpha = exportFormat === 'webm-alpha';
    const isAlphaExport = isMovAlpha || isWebmAlpha;
    const shouldPostMuxLocalAudio = (exportFormat === 'mp4' || exportFormat === 'mov-alpha') && Boolean(localAudioSourcePath);
    const renderCodec = isMovAlpha ? 'prores' : isWebmAlpha ? 'vp8' : 'h264';
    const shouldTranscodeRenderedAudio = config.audioTranscodeCodec === 'pcm-16';
    const renderAudioCodec = shouldPostMuxLocalAudio
      ? null
      : config.audioPath
        ? (isWebmAlpha ? 'opus' : shouldTranscodeRenderedAudio ? 'pcm-16' : 'aac')
        : null;
    if (shouldPostMuxLocalAudio) {
      // Keep local audio out of Remotion's stitch step. FFmpeg post-muxing below
      // applies the export-range offset and preserves the source track when possible.
      inputProps.audioPath = '';
    }
    const renderPixelFormat = isMovAlpha ? 'yuva444p10le' : isWebmAlpha ? 'yuva420p' : 'yuv420p';
    const renderImageFormat = isAlphaExport ? 'png' : 'jpeg';
    const renderJpegQuality = isAlphaExport ? undefined : 92;

    inputProps.transparentBackground = isAlphaExport;
    if (isAlphaExport) {
      inputProps.background = {
        ...(inputProps.background || {}),
        image: '',
        blur: 0,
        brightness: 1,
        // A transparent export drops the background: only overlay assets survive.
        // Audio visualizations are kept on any layer, since they are generated content
        // rather than part of the replaced background.
        slides: Array.isArray(inputProps.background?.slides)
          ? inputProps.background.slides.filter((slide: any) => slide?.layer === 'overlay' || slide?.type === 'audio-viz')
          : [],
      };
    }
    const durationSeconds = Math.max(0.1, inputProps.exportRange.end - inputProps.exportRange.start);
    const expectedEncoderForStrategy = (strategy: any): string | null => {
      if (renderCodec === 'h264') {
        if (strategy.hardwareAcceleration !== 'disable') {
          if (process.platform === 'darwin') return 'h264_videotoolbox';
          if (process.platform === 'win32' || process.platform === 'linux') return 'h264_nvenc';
        }
        return 'libx264';
      }
      if (renderCodec === 'prores') {
        return strategy.hardwareAcceleration !== 'disable' && process.platform === 'darwin' ? 'prores_videotoolbox' : 'prores_ks';
      }
      if (renderCodec === 'vp8') return 'libvpx';
      return null;
    };
    const isHardwareVideoEncoder = (encoder: string | null) => Boolean(encoder) && /(?:_nvenc|_videotoolbox|_qsv|_amf|_vaapi|_mediacodec)$/i.test(encoder as string);
    const diagnostics: any = {
      requestedHardware: config.exportHardware || 'auto',
      codec: renderCodec,
      exportFormat,
      dimensions: config.dimensions || null,
      fps: config.fps || null,
      durationSeconds,
      renderConcurrency: getRenderConcurrency(config.renderConcurrency),
      audioSource: config.audioPath ? (localAudioSourcePath ? 'local' : 'remote') : 'none',
      audioPipeline: shouldPostMuxLocalAudio
        ? 'ffmpeg-postmux'
        : shouldTranscodeRenderedAudio
          ? 'remotion-pcm-transcode'
          : config.audioPath
            ? 'remotion'
            : 'none',
      audioTranscodeCodec: shouldTranscodeRenderedAudio ? 'pcm_s16le' : null,
      audioMuxMode: null,
      attempts: [],
      fallbackUsed: false,
      fallbackReason: null,
      fallbackReasons: [],
      logMessages: [],
    };
    let activeAttempt: any = null;
    const collectRemotionLog = ({ previewString }: { previewString: string }) => {
      const message = typeof previewString === 'string' ? previewString : '';
      const encoderMatch = message.match(/Encoder:\s*([^,]+),\s*hardware accelerated:\s*(true|false)/i);
      if (encoderMatch && activeAttempt) {
        activeAttempt.actualEncoder = encoderMatch[1].trim();
        activeAttempt.hardwareAccelerated = encoderMatch[2].toLowerCase() === 'true';
        return;
      }
      if (/Hardware encoder ".+" not available|Hardware accelerated encoding disabled/i.test(message)) {
        const safeMessage = message.replace(/\s+/g, ' ').trim();
        if (safeMessage && diagnostics.logMessages.length < 8 && !diagnostics.logMessages.includes(safeMessage)) {
          diagnostics.logMessages.push(safeMessage);
        }
      }
    };

    let lastProgressSentAt = 0;
    let lastProgressValue = -1;
    let lastStage = '';

    const sendProgress = (progress: number, stage: string, force = false) => {
      const now = Date.now();
      const progressChanged = Math.abs(progress - lastProgressValue) >= 0.02;
      const stageChanged = stage !== lastStage;
      const intervalPassed = now - lastProgressSentAt >= 160;
      if (!force && !progressChanged && !stageChanged && !intervalPassed) {
        return;
      }

      lastProgressSentAt = now;
      lastProgressValue = progress;
      lastStage = stage;
      const elapsedMs = Date.now() - startedAt;
      sendMessage({
        type: 'progress',
        payload: {
          progress,
          elapsedMs,
          estimatedRemainingMs: estimateRemainingMs(elapsedMs, progress),
          stage,
        },
      });
    };

    sendProgress(0.02, 'Bundling Remotion composition', true);
    const bundleStartedAt = Date.now();
    const serveUrl = await getBundle();
    diagnostics.bundleMs = Date.now() - bundleStartedAt;

    sendProgress(0.045, 'Preparing browser', true);
    const browserPrepareStartedAt = Date.now();
    await ensureBrowser({ browserExecutable, logLevel: 'error' });
    diagnostics.browserPrepareMs = Date.now() - browserPrepareStartedAt;
    if (cancelRequested) {
      throw new Error('Export cancelled');
    }

    const renderOnce = async (strategy: any) => {
      const effectiveHardwareAcceleration = isAlphaExport ? 'disable' : strategy.hardwareAcceleration;
      const attempt: any = {
        strategy: strategy.hardwareAcceleration,
        effectiveHardwareAcceleration,
        browserGl: strategy.gl,
        expectedEncoder: expectedEncoderForStrategy({ ...strategy, hardwareAcceleration: effectiveHardwareAcceleration }),
        actualEncoder: null,
        hardwareAccelerated: null,
        encoderSource: null,
        ffmpegVideoEncoders: [],
        quality: null,
        phaseMs: {},
        failedStage: null,
        error: null,
        success: false,
      };
      diagnostics.attempts.push(attempt);
      activeAttempt = attempt;

      let currentStage = 'browser';
      let browser: any = null;
      try {
        sendProgress(0.06, 'Launching browser');
        const browserStartedAt = Date.now();
        browser = await openBrowser('chrome', {
          browserExecutable,
          chromeMode: 'headless-shell',
          chromiumOptions: {
            disableWebSecurity: true,
            gl: strategy.gl,
          },
          logLevel: 'error',
        });
        attempt.phaseMs.browser = Date.now() - browserStartedAt;

        currentStage = 'composition';
        sendProgress(0.08, 'Resolving composition');
        const compositionStartedAt = Date.now();
        const composition = await selectComposition({
          serveUrl,
          id: 'PodchatRender',
          inputProps,
          puppeteerInstance: browser,
          logLevel: 'error',
          onLog: collectRemotionLog,
          binariesDirectory,
          browserExecutable,
          chromiumOptions: {
            disableWebSecurity: true,
            gl: strategy.gl,
          },
        } as any);
        attempt.phaseMs.composition = Date.now() - compositionStartedAt;

        sendProgress(ENCODING_PROGRESS_START, isMovAlpha ? 'Encoding MOV alpha (FFmpeg)' : isWebmAlpha ? 'Encoding WebM alpha (FFmpeg)' : 'Encoding video (FFmpeg)');
        const qualityOptions: any = strategy.hardwareAcceleration === 'disable' && !isAlphaExport
          ? {
              x264Preset: config.x264Preset || 'veryfast',
              crf: config.crf || 20,
            }
          : !isAlphaExport
            ? {
                videoBitrate: `${Math.max(2, Math.round(
                  (({ fast: 6, balance: 10, high: 16 } as Record<string, number>)[config.exportQuality] || 10)
                  * (composition.width * composition.height / (1920 * 1080))
                  * (composition.fps / 30),
                ))}M`,
              }
            : {};
        attempt.quality = { ...qualityOptions };

        currentStage = 'render';
        const renderStartedAt = Date.now();
        const frameOptions: any = {
          serveUrl, composition, puppeteerInstance: browser, inputProps, cancelSignal,
          logLevel: 'warn', onLog: collectRemotionLog,
          concurrency: getRenderConcurrency(config.renderConcurrency),
          imageFormat: renderImageFormat, jpegQuality: renderJpegQuality,
          binariesDirectory, browserExecutable,
          chromiumOptions: { disableWebSecurity: true, gl: strategy.gl },
        };
        const frames = !isAlphaExport && !inputProps.audioPath && typeof renderFrames === 'function'
          ? planFrames(config, composition as any, resolveLocalMediaPath) : null;
        if (frames) {
          const encoder = attempt.expectedEncoder;
          const total = composition.durationInFrames;
          attempt.captureMode = 'jpeg-ffconcat';
          attempt.frameReuse = { rendered: frames.length, reused: total - frames.length, total };
          const timings = await renderSparse({
            renderFrames: renderFrames as any, options: frameOptions, frames, binary: resolveFfmpegBinary(binariesDirectory),
            encoder, quality: qualityOptions, output: config.outputPath,
            onProgress: (written, captured) => {
              const ratio = (written / total + captured / frames.length) / 2;
              sendProgress(ENCODING_PROGRESS_START + ratio * (ENCODING_PROGRESS_END - ENCODING_PROGRESS_START), 'Encoding video (FFmpeg)');
            },
          });
          Object.assign(attempt.frameReuse, timings);
          attempt.ffmpegVideoEncoders.push(encoder);
          attempt.actualEncoder = encoder;
          attempt.hardwareAccelerated = isHardwareVideoEncoder(encoder);
          attempt.encoderSource = 'ffmpegArgs';
        } else await renderMedia({
          ...frameOptions,
          // Keep alpha exports on the original PNG sequence path. Dynamic MP4
          // negotiates shared memory with the browser and FFmpeg, with JPEG fallback.
          disableSharedMemoryCapture: isAlphaExport,
          disallowParallelEncoding: isAlphaExport,
          codec: renderCodec,
          proResProfile: isMovAlpha ? '4444' : undefined,
          audioCodec: renderAudioCodec,
          outputLocation: config.outputPath,
          overwrite: true,
          ffmpegOverride: ({ type, args }: { type: string; args: string[] }) => {
            if (Array.isArray(args)) {
              if (type === 'pre-stitcher') {
                if (args.includes('remotionshm')) attempt.captureMode = 'remotionshm';
                else if (args.includes('image2pipe')) attempt.captureMode = 'jpeg';
              } else if (isAlphaExport) {
                attempt.captureMode = 'png';
              }
              let videoEncoder = '';
              for (let index = args.lastIndexOf('-i') + 1; index < args.length - 1; index += 1) {
                if (!['-c:v', '-vcodec', '-codec:v'].includes(args[index])) continue;
                const encoder = args[index + 1];
                if (typeof encoder !== 'string' || encoder === 'copy') continue;
                videoEncoder = encoder;
                if (!attempt.ffmpegVideoEncoders.includes(encoder)) {
                  attempt.ffmpegVideoEncoders.push(encoder);
                }
                attempt.actualEncoder = encoder;
                attempt.hardwareAccelerated = isHardwareVideoEncoder(encoder);
                attempt.encoderSource = 'ffmpegArgs';
              }

              // NVENC/VideoToolbox may prepend encoder delay through B-frames.
              // Disable B-frames for hardware H.264 so timestamps start at zero.
              if (type === 'pre-stitcher' && renderCodec === 'h264' && isHardwareVideoEncoder(videoEncoder)) {
                const nextArgs = [...args];
                const bFrameIndex = nextArgs.findIndex((arg) => arg === '-bf');
                if (bFrameIndex >= 0 && bFrameIndex + 1 < nextArgs.length) {
                  nextArgs[bFrameIndex + 1] = '0';
                } else {
                  nextArgs.splice(Math.max(0, nextArgs.length - 1), 0, '-bf', '0');
                }
                return nextArgs;
              }
            }
            return args;
          },
          ...qualityOptions,
          pixelFormat: renderPixelFormat,
          hardwareAcceleration: isAlphaExport ? 'disable' : strategy.hardwareAcceleration,
          onProgress: ({ progress, stitchStage, renderedFrames, encodedFrames }: any) => {
            const normalized = Math.max(0, Math.min(1, progress || 0));
            const totalFrames = Math.max(1, composition.durationInFrames || 1);
            const renderedRatio = Math.max(0, Math.min(1, (renderedFrames || 0) / totalFrames));
            const encodedRatio = Math.max(0, Math.min(1, (encodedFrames || 0) / totalFrames));

            let stage = isMovAlpha ? 'Encoding MOV alpha (FFmpeg)' : isWebmAlpha ? 'Encoding WebM alpha (FFmpeg)' : 'Encoding video (FFmpeg)';
            // Use normalized progress as baseline to avoid long stalls
            // when encodedFrames updates are sparse on some platforms.
            let weightedProgress = ENCODING_PROGRESS_START + Math.max(renderedRatio, normalized * 0.55) * (ENCODING_PROGRESS_END - ENCODING_PROGRESS_START) * 0.5;

            if (stitchStage === 'encoding') {
              stage = isMovAlpha ? 'Encoding MOV alpha (FFmpeg)' : isWebmAlpha ? 'Encoding WebM alpha (FFmpeg)' : 'Encoding video (FFmpeg)';
              weightedProgress = ENCODING_PROGRESS_START + Math.max(encodedRatio, normalized) * (ENCODING_PROGRESS_END - ENCODING_PROGRESS_START);
            } else if (stitchStage === 'muxing') {
              stage = 'Muxing audio/video';
              weightedProgress = 0.95 + normalized * 0.03;
            } else if (normalized >= 0.99) {
              stage = 'Finalizing video';
              weightedProgress = 0.98;
            }

            sendProgress(Math.max(ENCODING_PROGRESS_START, Math.min(0.99, weightedProgress)), stage);
          },
        } as any);
        attempt.phaseMs.render = Date.now() - renderStartedAt;
        attempt.success = true;

        return composition;
      } catch (error: any) {
        attempt.failedStage = currentStage;
        attempt.error = error && error.message ? error.message : String(error);
        throw error;
      } finally {
        if (browser) {
          await browser.close({ silent: true }).catch(() => undefined);
        }
      }
    };

    let composition: any;
    let muxedAudioMode: string | null = null;
    if (cancelRequested) {
      throw new Error('Export cancelled');
    }
    let usedStrategy = { ...hardwareStrategy };
    const attemptedStrategies = new Set<string>();
    while (true) {
      const strategyKey = `${usedStrategy.gl}:${isAlphaExport ? 'disable' : usedStrategy.hardwareAcceleration}`;
      attemptedStrategies.add(strategyKey);
      try {
        composition = await renderOnce(usedStrategy);
        break;
      } catch (error: any) {
        if (cancelRequested) {
          throw error;
        }
        const failedStage = activeAttempt?.failedStage || 'render';
        const fallback = resolveNextFallbackStrategy(usedStrategy, error, failedStage, isAlphaExport);
        if (!fallback) {
          throw error;
        }
        const nextKey = `${fallback.strategy.gl}:${isAlphaExport ? 'disable' : fallback.strategy.hardwareAcceleration}`;
        if (attemptedStrategies.has(nextKey)) {
          throw error;
        }
        console.warn(`${fallback.reason}:`, error && error.message ? error.message : error);
        diagnostics.fallbackUsed = true;
        diagnostics.fallbackReason = fallback.reason;
        diagnostics.fallbackReasons.push(fallback.reason);
        sendProgress(0.15, fallback.progressLabel);
        usedStrategy = fallback.strategy;
      }
    }

    const renderedDurationSeconds = composition
      ? Math.max(0.1, composition.durationInFrames / composition.fps)
      : durationSeconds;
    diagnostics.renderedDurationSeconds = renderedDurationSeconds;

    if (shouldPostMuxLocalAudio) {
      if (cancelRequested) {
        throw new Error('Export cancelled');
      }
      sendProgress(0.97, 'Muxing audio/video', true);
      const muxStartedAt = Date.now();

      const tempDir = fs.mkdtempSync(path.join(path.dirname(config.outputPath), '.pomchat-postmux-'));
      const silentVideoPath = path.join(tempDir, path.basename(config.outputPath));

      try {
        fs.renameSync(config.outputPath, silentVideoPath);
        const exportDuration = renderedDurationSeconds;
        const muxResult = muxAudioIntoVideo({
          binariesDirectory,
          silentVideoPath,
          audioSourcePath: localAudioSourcePath as string,
          outputPath: config.outputPath,
          startTime: Math.max(0, inputProps.exportRange.start || 0),
          duration: exportDuration,
          audioCodec: config.audioTranscodeCodec,
        });
        muxedAudioMode = muxResult.audioMode;
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
      diagnostics.audioMuxMode = muxedAudioMode;
      diagnostics.audioMuxMs = Date.now() - muxStartedAt;
    }

    if (cancelRequested) {
      throw new Error('Export cancelled');
    }

    diagnostics.outputMedia = probeOutputMedia(config.outputPath, binariesDirectory);
    const finalAttempt = diagnostics.attempts[diagnostics.attempts.length - 1] || null;
    diagnostics.final = finalAttempt;
    diagnostics.expectedEncoder = finalAttempt?.expectedEncoder || null;
    diagnostics.actualEncoder = finalAttempt?.actualEncoder || null;
    diagnostics.captureMode = finalAttempt?.captureMode || null;
    diagnostics.encoderSource = finalAttempt?.encoderSource || null;
    diagnostics.ffmpegVideoEncoders = finalAttempt?.ffmpegVideoEncoders || [];
    diagnostics.hardwareAccelerated = finalAttempt?.hardwareAccelerated ?? null;
    diagnostics.browserGl = finalAttempt?.browserGl || null;
    diagnostics.strategy = finalAttempt?.strategy || null;
    diagnostics.effectiveHardwareAcceleration = finalAttempt?.effectiveHardwareAcceleration || null;
    diagnostics.totalMs = Date.now() - startedAt;
    const encoderLabel = diagnostics.actualEncoder || diagnostics.expectedEncoder || 'unknown';
    const accelerationLabel = diagnostics.hardwareAccelerated === true
      ? 'hardware'
      : diagnostics.hardwareAccelerated === false
        ? 'software'
        : 'unconfirmed';

    const elapsedMs = Date.now() - startedAt;
    const realTimeFactor = elapsedMs / (renderedDurationSeconds * 1000);
    sendProgress(1, 'Done', true);
    sendMessage({
      type: 'result',
      payload: {
        success: true,
        outputPath: config.outputPath,
        elapsedMs,
        realTimeFactor,
        renderDiagnostics: diagnostics,
        message: `Exported ${composition.width}x${composition.height} @ ${composition.fps}fps in ${(elapsedMs / 1000).toFixed(2)}s (${realTimeFactor.toFixed(2)}x realtime), encoder ${encoderLabel} (${accelerationLabel}), GL ${diagnostics.browserGl || 'unknown'}${diagnostics.fallbackUsed ? `, fallback (${diagnostics.fallbackReason || 'software'})` : ''}${muxedAudioMode ? `, audio ${muxedAudioMode}` : ''}`,
      },
    });
  } finally {
    if (activeCancel === cancel) {
      activeCancel = null;
    }
    await mediaServer.close();
  }
};

const strategyGlOrder = (): Array<'angle' | 'swiftshader'> => {
  const primary: 'angle' | 'swiftshader' = process.platform === 'darwin' ? 'swiftshader' : 'angle';
  return primary === 'swiftshader' ? ['swiftshader'] : ['angle', 'swiftshader'];
};

const runStill = async (config: any) => {
  const startedAt = Date.now();
  const { cancelSignal, cancel } = makeCancelSignal();
  activeCancel = cancel;
  if (cancelRequested) {
    cancel();
  }
  const mediaServer = await createLocalMediaServer();
  const binariesDirectory = patchMacCompositorBinaries();
  const browserExecutable = getBrowserExecutable();
  let lastProgressSentAt = 0;

  const checkCancelled = () => {
    if (cancelRequested) {
      throw new Error('Export cancelled');
    }
  };

  const sendProgress = (progress: number, stage: string, force = false) => {
    const now = Date.now();
    if (!force && now - lastProgressSentAt < 160) return;
    lastProgressSentAt = now;
    const elapsedMs = Date.now() - startedAt;
    sendMessage({
      type: 'progress',
      payload: { progress, elapsedMs, estimatedRemainingMs: estimateRemainingMs(elapsedMs, progress), stage },
    });
  };

  try {
    const inputProps = prepareInputProps(config, mediaServer, binariesDirectory);
    // A still needs no audio playback; audio visualizations use the precomputed grid.
    inputProps.audioPath = '';
    inputProps.transparentBackground = false;
    checkCancelled();

    sendProgress(0.05, 'Bundling Remotion composition', true);
    const serveUrl = await getBundle();
    checkCancelled();

    sendProgress(0.25, 'Preparing browser', true);
    await ensureBrowser({ browserExecutable, logLevel: 'error' });
    checkCancelled();

    let lastError: any = null;
    for (const gl of strategyGlOrder()) {
      let browser: any = null;
      try {
        checkCancelled();
        sendProgress(0.5, 'Rendering still frame', true);
        browser = await openBrowser('chrome', {
          browserExecutable,
          chromeMode: 'headless-shell',
          chromiumOptions: { disableWebSecurity: true, gl },
          logLevel: 'error',
        });
        checkCancelled();
        const composition = await selectComposition({
          serveUrl,
          id: 'PodchatRender',
          inputProps,
          puppeteerInstance: browser,
          logLevel: 'error',
          browserExecutable,
          chromiumOptions: { disableWebSecurity: true, gl },
        } as any);
        checkCancelled();
        const totalFrames = composition.durationInFrames;
        const requestedFrame = Number(config.frame);
        const frame = Math.max(0, Math.min(totalFrames - 1, Number.isFinite(requestedFrame) ? Math.round(requestedFrame) : 0));
        await renderStill({
          serveUrl,
          composition,
          frame,
          output: config.outputPath,
          imageFormat: 'png',
          inputProps,
          puppeteerInstance: browser,
          logLevel: 'error',
          browserExecutable,
          chromiumOptions: { disableWebSecurity: true, gl },
          binariesDirectory,
          onLog: () => undefined,
          cancelSignal,
        } as any);
        if (cancelRequested) {
          throw new Error('Export cancelled');
        }
        const elapsedMs = Date.now() - startedAt;
        sendProgress(1, 'Done', true);
        sendMessage({
          type: 'result',
          payload: {
            success: true,
            outputPath: config.outputPath,
            frame,
            fps: composition.fps,
            width: composition.width,
            height: composition.height,
            durationInFrames: totalFrames,
            compositionTimeSeconds: (inputProps.exportRange?.start || 0) + frame / composition.fps,
            elapsedMs,
            browserGl: gl,
            message: `Rendered still frame ${frame} (${composition.width}x${composition.height}) at composition time ${((inputProps.exportRange?.start || 0) + frame / composition.fps).toFixed(3)}s in ${(elapsedMs / 1000).toFixed(2)}s`,
          },
        });
        return;
      } catch (error: any) {
        if (cancelRequested) {
          throw error;
        }
        lastError = error;
        console.warn(`Still render with GL ${gl} failed:`, error && error.message ? error.message : error);
      } finally {
        if (browser) {
          await browser.close({ silent: true }).catch(() => undefined);
        }
      }
    }
    throw lastError || new Error('Still render failed');
  } finally {
    if (activeCancel === cancel) {
      activeCancel = null;
    }
    await mediaServer.close();
  }
};

const snapshotError = (code: string, message: string) => Object.assign(new Error(message), { code });

const remapSnapshotMarkdownImages = (text: string, mediaServer: any): string => {
  if (typeof text !== 'string' || !text) return text;
  return text.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_match, alt, src) => {
    const mediaUrl = toMediaUrl(String(src || '').trim(), mediaServer);
    return `![${alt}](${mediaUrl})`;
  });
};

/** Map absolute local paths in the snapshot payload to the worker's local media server. */
const prepareSnapshotInputProps = (config: any, mediaServer: any, binariesDirectory: any): SnapshotCompositionProps => {
  const speakers = Object.fromEntries(
    Object.entries(config.speakers || {}).map(([key, speaker]: [string, any]) => [
      key,
      {
        ...speaker,
        avatar: speaker?.avatar ? toMediaUrl(speaker.avatar, mediaServer) : speaker?.avatar,
      },
    ]),
  );
  const fontPresets = Object.fromEntries(
    Object.entries(config.fontPresets || {}).map(([key, preset]: [string, any]) => [
      key,
      { ...preset, filePath: preset?.filePath ? toMediaUrl(preset.filePath, mediaServer) : preset?.filePath },
    ]),
  );
  const rawBackground = String(config.backgroundImageSrc || '');
  const backgroundImageSrc = rawBackground && !SNAPSHOT_VIDEO_EXT_RE.test(rawBackground)
    ? toMediaUrl(rawBackground, mediaServer)
    : '';
  const subtitles = (Array.isArray(config.subtitles) ? config.subtitles : []).map((item: any) => ({
    key: String(item.key),
    start: Number(item.start) || 0,
    end: Number(item.end) || 0,
    speakerId: String(item.speakerId),
    text: remapSnapshotMarkdownImages(String(item.text || ''), mediaServer),
  }));
  return {
    mode: config.mode,
    canvasWidth: config.canvasWidth,
    canvasHeight: config.canvasHeight,
    snapshotWidth: config.snapshotWidth,
    snapshotHeight: config.snapshotHeight,
    exportScale: config.exportScale,
    contentWidth: config.contentWidth,
    subtitles,
    speakers: speakers as any,
    chatLayout: config.chatLayout || {},
    fontPresets,
    backgroundImageSrc,
    backgroundMode: config.backgroundMode,
    backgroundColor: config.backgroundColor,
    backgroundImageSizing: config.backgroundImageSizing,
    tileAlign: config.tileAlign,
    backgroundBlur: config.backgroundBlur,
    backgroundBrightness: config.backgroundBrightness,
    sidePadding: config.sidePadding,
    bubbleWidthPercent: config.bubbleWidthPercent,
    fallbackBackgroundColor: config.fallbackBackgroundColor,
  };
};

/**
 * Bubble snapshot (long image) job: measure natural height with a tiny renderStill pass,
 * then render the final PNG at exportWidth x exportHeight (CSS transform scale).
 */
const runSnapshot = async (config: any) => {
  const startedAt = Date.now();
  const { cancelSignal, cancel } = makeCancelSignal();
  activeCancel = cancel;
  if (cancelRequested) cancel();
  const mediaServer = await createLocalMediaServer();
  const binariesDirectory = patchMacCompositorBinaries();
  const browserExecutable = getBrowserExecutable();
  let lastProgressSentAt = 0;
  let browser: any = null;
  let lastError: any = null;

  const checkCancelled = () => {
    if (cancelRequested) throw new Error('Export cancelled');
  };
  const sendProgress = (progress: number, stage: string, force = false) => {
    const now = Date.now();
    if (!force && now - lastProgressSentAt < 160) return;
    lastProgressSentAt = now;
    const elapsedMs = Date.now() - startedAt;
    sendMessage({
      type: 'progress',
      payload: { progress, elapsedMs, estimatedRemainingMs: estimateRemainingMs(elapsedMs, progress), stage },
    });
  };

  try {
    const prepared = prepareSnapshotInputProps(config, mediaServer, binariesDirectory);
    const measureWidth = Math.max(1, Math.round(prepared.snapshotWidth));
    sendProgress(0.05, 'Bundling snapshot composition', true);
    const serveUrl = await getBundle(SNAPSHOT_ENTRY_POINT);
    checkCancelled();

    sendProgress(0.22, 'Preparing browser', true);
    await ensureBrowser({ browserExecutable, logLevel: 'error' });
    checkCancelled();

    for (const gl of strategyGlOrder()) {
      try {
        sendProgress(0.42, 'Measuring snapshot layout', true);
        browser = await openBrowser('chrome', {
          browserExecutable,
          chromeMode: 'headless-shell',
          chromiumOptions: { disableWebSecurity: true, gl },
          logLevel: 'error',
        });
        checkCancelled();
        const baseFrameOptions = {
          serveUrl,
          inputProps: undefined as any,
          puppeteerInstance: browser,
          logLevel: 'error',
          browserExecutable,
          chromiumOptions: { disableWebSecurity: true, gl },
          binariesDirectory,
          cancelSignal,
        } as any;

        // Pass 1: tiny canvas, report natural content height via console.log marker.
        const measureProps: SnapshotCompositionProps = {
          ...prepared,
          mode: 'measure',
          canvasWidth: measureWidth,
          canvasHeight: SNAPSHOT_MEASURE_CANVAS_HEIGHT,
          snapshotHeight: 0,
          exportScale: 1,
        };
        const measureComposition = await selectComposition({
          ...baseFrameOptions,
          id: SNAPSHOT_COMPOSITION_ID,
          inputProps: measureProps,
        } as any);
        let measuredHeight: number | null = null;
        await renderStill({
          ...baseFrameOptions,
          inputProps: measureProps,
          composition: measureComposition,
          frame: 0,
          output: config.measureOutputPath,
          imageFormat: 'png',
          overwrite: true,
          onBrowserLog: (log: any) => {
            const match = String(log?.text ?? '').match(/POMCHAT_SNAPSHOT_HEIGHT:(\d+)/);
            if (match) measuredHeight = Number(match[1]);
          },
        } as any);
        checkCancelled();
        if (!measuredHeight || !Number.isFinite(measuredHeight) || measuredHeight < 1) {
          throw snapshotError('SNAPSHOT_HEIGHT_MEASURE_FAILED', 'Bubble snapshot layout measurement did not report a height.');
        }

        const exportScale = Number(config.exportScale);
        const finalWidth = Math.max(1, Math.round(prepared.snapshotWidth * exportScale));
        const finalHeight = Math.max(1, Math.round(measuredHeight * exportScale));
        if (finalWidth > SNAPSHOT_MAX_OUTPUT_SIDE || finalHeight > SNAPSHOT_MAX_OUTPUT_SIDE) {
          throw snapshotError(
            'SNAPSHOT_TOO_LARGE',
            `Bubble snapshot output ${finalWidth}x${finalHeight} exceeds the maximum side length of ${SNAPSHOT_MAX_OUTPUT_SIDE}px. Reduce --scale, --side-padding or the selected subtitle range.`,
          );
        }
        if (finalWidth * finalHeight > SNAPSHOT_MAX_OUTPUT_PIXELS) {
          throw snapshotError(
            'SNAPSHOT_TOO_LARGE',
            `Bubble snapshot output ${finalWidth}x${finalHeight} (${Math.round(finalWidth * finalHeight / 1_000_000)} MP) exceeds the ${Math.round(SNAPSHOT_MAX_OUTPUT_PIXELS / 1_000_000)} MP safety limit. Reduce --scale, --side-padding or the selected subtitle range.`,
          );
        }

        sendProgress(0.72, 'Rendering snapshot PNG', true);
        const finalProps: SnapshotCompositionProps = {
          ...prepared,
          mode: 'render',
          canvasWidth: finalWidth,
          canvasHeight: finalHeight,
          snapshotHeight: measuredHeight,
          exportScale,
        };
        const finalComposition = await selectComposition({
          ...baseFrameOptions,
          id: SNAPSHOT_COMPOSITION_ID,
          inputProps: finalProps,
        } as any);
        await renderStill({
          ...baseFrameOptions,
          inputProps: finalProps,
          composition: finalComposition,
          frame: 0,
          output: config.outputPath,
          imageFormat: 'png',
          overwrite: true,
        } as any);
        checkCancelled();

        const elapsedMs = Date.now() - startedAt;
        sendProgress(1, 'Done', true);
        sendMessage({
          type: 'result',
          payload: {
            success: true,
            outputPath: config.outputPath,
            width: finalWidth,
            height: finalHeight,
            snapshotWidth: prepared.snapshotWidth,
            snapshotHeight: measuredHeight,
            exportScale,
            contentWidth: prepared.contentWidth,
            browserGl: gl,
            elapsedMs,
            message: `Rendered bubble snapshot ${finalWidth}x${finalHeight} (layout ${Math.round(prepared.snapshotWidth)}x${measuredHeight} @ ${exportScale}x) in ${(elapsedMs / 1000).toFixed(2)}s`,
          },
        });
        return;
      } catch (error: any) {
        if (cancelRequested) throw error;
        if (error?.code === 'SNAPSHOT_TOO_LARGE' || error?.code === 'SNAPSHOT_HEIGHT_MEASURE_FAILED') throw error;
        lastError = error;
        console.warn(`Snapshot render with GL ${gl} failed:`, error && error.message ? error.message : error);
      } finally {
        if (browser) {
          await browser.close({ silent: true }).catch(() => undefined);
          browser = null;
        }
      }
    }
    throw lastError || snapshotError('SNAPSHOT_RENDER_FAILED', 'Bubble snapshot render failed.');
  } finally {
    if (activeCancel === cancel) activeCancel = null;
    try {
      if (config.measureOutputPath) fs.rmSync(config.measureOutputPath, { force: true });
    } catch {
      // Best-effort cleanup of the measurement PNG.
    }
    await mediaServer.close();
  }
};

const sendError = (error: any) => {
  const errorMessage = error && error.message ? error.message : 'Unknown export error';
  const stack = error && error.stack ? error.stack : '';
  console.error('Export error:', errorMessage, stack);
  sendMessage({
    type: 'error',
    payload: {
      message: cancelRequested ? 'Export cancelled' : errorMessage,
      cancelled: cancelRequested,
      ...(error && typeof error.code === 'string' ? { code: error.code } : {}),
    },
  });
};

// Pin the working directory to the package root so Remotion resolves its managed
// Chrome Headless Shell under <package>/node_modules/.remotion regardless of the
// caller's cwd. All project paths in the payload are already absolute.
try {
  process.chdir(PACKAGE_ROOT);
} catch {
  // Best effort.
}

process.on('message', (message: any) => {
  if (!message) {
    return;
  }

  if (message.type === 'cancel') {
    cancelRequested = true;
    activeCancel?.();
    return;
  }

  if (message.type === 'still' && message.payload) {
    cancelRequested = false;
    runStill(message.payload).catch(sendError);
    return;
  }

  if (message.type === 'snapshot' && message.payload) {
    cancelRequested = false;
    runSnapshot(message.payload).catch(sendError);
    return;
  }

  if (message.type !== 'render' || !message.payload) {
    return;
  }

  cancelRequested = false;
  runRender(message.payload).catch(sendError);
});
