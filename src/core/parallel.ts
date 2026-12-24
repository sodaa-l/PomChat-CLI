// Parent-side helpers for parallel segment exports, ported from upstream electron/main.ts:
// getCpuCount, runConcatMp4 and muxPcmAudioIntoVideo. Electron APIs are not used.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { probeHasAudioStream, resolveFfmpegBinary } from './binaries.js';

const mediaProcessOptions = { windowsHide: true };

export const getCpuCount = (): number => Math.max(
  1,
  typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length,
);

/** Per-segment Remotion render concurrency for the parallel path (upstream: min(4, floor(cpu/2))). */
export const getParallelSegmentConcurrency = (requested?: number | null): number => {
  const upstreamCap = Math.max(1, Math.min(4, Math.floor(getCpuCount() / 2)));
  if (typeof requested !== 'number' || !Number.isFinite(requested)) {
    return upstreamCap;
  }
  return Math.max(1, Math.min(upstreamCap, Math.round(requested)));
};

export interface ConcatResult {
  mode: 'copy' | 'reencode';
  videoEncoder: string | null;
  audioEncoder: string | null;
}

/**
 * Concatenate segment files. Tries stream copy first (fast, lossless); if the segments
 * are not container-compatible it re-encodes with libx264 (and PCM audio if every segment
 * has an audio stream), matching upstream runConcatMp4.
 */
export const runConcatMp4 = (segmentPaths: string[], outputPath: string, binariesDirectory?: string | null): ConcatResult => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pomchat-concat-'));
  const listPath = path.join(tempDir, 'segments.txt');
  const escapeConcatPath = (value: string) => value.replace(/'/g, `'\\''`);

  fs.writeFileSync(
    listPath,
    segmentPaths.map((segmentPath) => `file '${escapeConcatPath(path.resolve(segmentPath))}'`).join('\n'),
    'utf-8',
  );

  try {
    const ffmpegBinary = resolveFfmpegBinary(binariesDirectory);

    try {
      execFileSync(ffmpegBinary, [
        '-y',
        '-fflags', '+genpts',
        '-f', 'concat',
        '-safe', '0',
        '-i', listPath,
        '-c', 'copy',
        '-movflags', '+faststart',
        '-avoid_negative_ts', 'make_zero',
        outputPath,
      ], { ...mediaProcessOptions, stdio: 'pipe' });
      return {
        mode: 'copy',
        videoEncoder: null,
        audioEncoder: null,
      };
    } catch {
      const hasAudioInAllSegments = segmentPaths.every((segmentPath) => probeHasAudioStream(segmentPath, binariesDirectory));
      execFileSync(ffmpegBinary, [
        '-y',
        '-i', segmentPaths[0],
        '-i', segmentPaths[1],
        '-filter_complex', hasAudioInAllSegments
          ? '[0:v:0][0:a:0][1:v:0][1:a:0]concat=n=2:v=1:a=1[outv][outa]'
          : '[0:v:0][1:v:0]concat=n=2:v=1:a=0[outv]',
        '-map', '[outv]',
        '-c:v', 'libx264',
        '-preset', 'veryfast',
        '-crf', '20',
        '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart',
        ...(hasAudioInAllSegments
          ? ['-map', '[outa]', '-c:a', 'pcm_s16le', '-af', 'aresample=async=1:first_pts=0']
          : []),
        outputPath,
      ], { ...mediaProcessOptions, stdio: 'pipe' });
      return {
        mode: 'reencode',
        videoEncoder: 'libx264',
        audioEncoder: hasAudioInAllSegments ? 'pcm_s16le' : null,
      };
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
};

/** Lossless PCM audio post-mux used by the parallel path (upstream muxPcmAudioIntoVideo). */
export const muxPcmAudioIntoVideo = ({
  silentVideoPath,
  audioSourcePath,
  outputPath,
  startTime,
  duration,
  binariesDirectory,
}: {
  silentVideoPath: string;
  audioSourcePath: string;
  outputPath: string;
  startTime: number;
  duration: number;
  binariesDirectory?: string | null;
}): { audioMode: string; audioEncoder: string } => {
  const ffmpegBinary = resolveFfmpegBinary(binariesDirectory);
  const exportDuration = Math.max(0.1, Number.isFinite(duration) ? duration : 0.1);
  const baseArgs = [
    '-y',
    '-i', silentVideoPath,
    ...(startTime > 0 ? ['-ss', String(startTime)] : []),
    '-t', String(exportDuration),
    '-i', audioSourcePath,
    '-map', '0:v:0',
    '-map', '1:a:0',
    '-c:v', 'copy',
    '-c:a', 'pcm_s16le',
    '-af', 'aresample=async=1:first_pts=0',
    '-movflags', '+faststart',
    '-avoid_negative_ts', 'make_zero',
    '-t', String(exportDuration),
    outputPath,
  ];

  execFileSync(ffmpegBinary, baseArgs, { ...mediaProcessOptions, stdio: 'pipe' });
  return {
    audioMode: 'pcm-transcode',
    audioEncoder: 'pcm_s16le',
  };
};
