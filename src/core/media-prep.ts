// Port of the media-preparation helpers from upstream electron/remotion-worker.cjs:
// prepareInputProps, GIF avatar transcode cache, background video normalization and
// FFmpeg audio post-muxing.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { resolveFfmpegBinary, resolveFfprobeBinary } from './binaries.js';
import {
  resolveLocalMediaPath,
  toMediaUrl,
  type LocalMediaServer,
} from './media-server.js';
import {
  getAvatarGifTranscodeDir,
  getBackgroundVideoTranscodeDir,
} from './paths.js';

const parseFfmpegFraction = (value: unknown): number | null => {
  if (typeof value !== 'string' || !value.trim()) return null;
  const [numStr, denStr] = value.split('/');
  const num = Number(numStr);
  const den = denStr !== undefined ? Number(denStr) : 1;
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return null;
  return num / den;
};

export const canSkipBackgroundVideoTranscode = (
  videoPath: string,
  binariesDirectory: string | null | undefined,
  normalizedFps: number,
  trimStart: number,
  trimDuration: number | null,
) => {
  if (trimStart > 0.001 || path.extname(videoPath).toLowerCase() !== '.mp4') {
    return null;
  }
  try {
    const raw = execFileSync(resolveFfprobeBinary(binariesDirectory), [
      '-v', 'error',
      '-select_streams', 'v:0',
      '-show_entries', 'stream=codec_name,pix_fmt,width,height,r_frame_rate,avg_frame_rate:format=duration',
      '-of', 'json',
      videoPath,
    ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).toString();
    const parsed = JSON.parse(raw);
    const stream = Array.isArray(parsed?.streams) ? parsed.streams[0] : null;
    if (!stream) return null;
    if (stream.codec_name !== 'h264' || stream.pix_fmt !== 'yuv420p') return null;
    if (!Number.isInteger(stream.width) || !Number.isInteger(stream.height) || stream.width % 2 !== 0 || stream.height % 2 !== 0) {
      return null;
    }
    const rFps = parseFfmpegFraction(stream.r_frame_rate);
    const avgFps = parseFfmpegFraction(stream.avg_frame_rate);
    if (rFps === null || avgFps === null) return null;
    if (Math.abs(rFps - normalizedFps) > 0.05 || Math.abs(avgFps - normalizedFps) > 0.05) {
      return null;
    }
    const duration = Number(parsed?.format?.duration);
    if (trimDuration !== null && (!Number.isFinite(duration) || Math.abs(duration - trimDuration) > 0.5)) {
      return null;
    }
    return { duration: Number.isFinite(duration) ? duration : null };
  } catch {
    return null;
  }
};

export const transcodeGifAvatarToMp4 = (gifPath: string | null, binariesDirectory?: string | null): string | null => {
  if (!gifPath || path.extname(gifPath).toLowerCase() !== '.gif' || !fs.existsSync(gifPath)) {
    return gifPath;
  }

  const stat = fs.statSync(gifPath);
  const hash = crypto.createHash('sha1').update(`${gifPath}:${stat.size}:${stat.mtimeMs}`).digest('hex');
  const outputPath = path.join(getAvatarGifTranscodeDir(), `${hash}.mp4`);
  if (fs.existsSync(outputPath)) {
    return outputPath;
  }

  try {
    execFileSync(resolveFfmpegBinary(binariesDirectory), [
      '-y',
      '-i', gifPath,
      '-movflags', '+faststart',
      '-pix_fmt', 'yuv420p',
      '-vf', 'fps=30,scale=trunc(iw/2)*2:trunc(ih/2)*2',
      outputPath,
    ], { stdio: 'ignore', windowsHide: true });
    return outputPath;
  } catch {
    return gifPath;
  }
};

export const normalizeBackgroundVideoForRender = (
  videoPath: string | null,
  binariesDirectory: string | null | undefined,
  fps: number,
  exportRange: { start?: number; end?: number } | null | undefined,
) => {
  if (!videoPath || !/\.(mp4|webm|mov|mkv)(\?|$)/i.test(videoPath) || !fs.existsSync(videoPath)) {
    return { path: videoPath, trimmedToExportRange: false, duration: null as number | null };
  }

  const stat = fs.statSync(videoPath);
  const normalizedFps = Math.max(1, Math.round(Number.isFinite(fps) ? fps : 30));
  const trimStart = exportRange && typeof exportRange.start === 'number' ? Math.max(0, exportRange.start) : 0;
  const trimDuration = exportRange && typeof exportRange.start === 'number' && typeof exportRange.end === 'number'
    ? Math.max(0.1, exportRange.end - exportRange.start + 1 / normalizedFps)
    : null;
  const hash = crypto.createHash('sha1').update(`${videoPath}:${stat.size}:${stat.mtimeMs}:${normalizedFps}:${trimStart}:${trimDuration ?? 'full'}`).digest('hex');
  const outputPath = path.join(getBackgroundVideoTranscodeDir(), `${hash}.mp4`);
  if (fs.existsSync(outputPath)) {
    return { path: outputPath, trimmedToExportRange: Boolean(trimDuration), duration: trimDuration };
  }

  const directMatch = canSkipBackgroundVideoTranscode(videoPath, binariesDirectory, normalizedFps, trimStart, trimDuration);
  if (directMatch) {
    return { path: videoPath, trimmedToExportRange: false, duration: directMatch.duration };
  }

  const tempOutputPath = `${outputPath}.tmp-${process.pid}-${Date.now()}.mp4`;
  try {
    const command = [
      '-y',
      ...(trimStart > 0 ? ['-ss', String(trimStart)] : []),
      '-i', videoPath,
      ...(trimDuration ? ['-t', String(trimDuration)] : []),
      '-an',
      '-movflags', '+faststart',
      '-pix_fmt', 'yuv420p',
      '-vf', `fps=${normalizedFps},setpts=PTS-STARTPTS,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p`,
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '18',
      '-vsync', 'cfr',
      '-video_track_timescale', String(normalizedFps * 1000),
      tempOutputPath,
    ];
    execFileSync(resolveFfmpegBinary(binariesDirectory), command, { stdio: 'ignore', windowsHide: true });
    try {
      fs.renameSync(tempOutputPath, outputPath);
    } catch (renameError) {
      fs.rmSync(tempOutputPath, { force: true });
      if (!fs.existsSync(outputPath)) {
        throw renameError;
      }
    }
    return { path: outputPath, trimmedToExportRange: Boolean(trimDuration), duration: trimDuration };
  } catch {
    fs.rmSync(tempOutputPath, { force: true });
    return { path: videoPath, trimmedToExportRange: false, duration: null as number | null };
  }
};

/** FFmpeg post-mux of the local audio track into a silent Remotion render. */
export const muxAudioIntoVideo = ({
  binariesDirectory,
  silentVideoPath,
  audioSourcePath,
  outputPath,
  startTime,
  duration,
  audioCodec,
}: {
  binariesDirectory?: string | null;
  silentVideoPath: string;
  audioSourcePath: string;
  outputPath: string;
  startTime: number;
  duration: number;
  audioCodec?: string | null;
}): { audioMode: string } => {
  const ffmpegBinary = resolveFfmpegBinary(binariesDirectory);
  const baseArgs = [
    '-y',
    '-i', silentVideoPath,
    ...(startTime > 0 ? ['-ss', String(startTime)] : []),
    '-t', String(duration),
    '-i', audioSourcePath,
    '-map', '0:v:0',
    '-map', '1:a:0',
    '-movflags', '+faststart',
    '-avoid_negative_ts', 'make_zero',
    '-t', String(duration),
  ];
  const usePcmTranscode = audioCodec === 'pcm-16' || audioCodec === 'pcm_s16le';

  if (usePcmTranscode) {
    execFileSync(ffmpegBinary, [
      ...baseArgs,
      '-c:v', 'copy',
      '-c:a', 'pcm_s16le',
      '-af', 'aresample=async=1:first_pts=0',
      outputPath,
    ], { stdio: 'pipe', windowsHide: true });
    return { audioMode: 'pcm-transcode' };
  }

  // Preserve the source audio stream whenever the selected container accepts it.
  try {
    execFileSync(ffmpegBinary, [
      ...baseArgs,
      '-c', 'copy',
      outputPath,
    ], { stdio: 'pipe', windowsHide: true });
    return { audioMode: 'copy' };
  } catch {
    // Some containers cannot carry the source audio codec. Retry with lossless
    // PCM instead of AAC so clipped exports do not gain encoder delay/padding
    // at the end of the selected range.
    execFileSync(ffmpegBinary, [
      ...baseArgs,
      '-c:v', 'copy',
      '-c:a', 'pcm_s16le',
      '-af', 'aresample=async=1:first_pts=0',
      outputPath,
    ], { stdio: 'pipe', windowsHide: true });
    return { audioMode: 'pcm-transcode-fallback' };
  }
};

export const prepareInputProps = (config: any, mediaServer: LocalMediaServer, binariesDirectory?: string | null) => {
  const remapMarkdownImagePaths = (text: string) => {
    if (typeof text !== 'string' || !text) {
      return text;
    }
    return text.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_match, alt, src) => {
      const mediaUrl = toMediaUrl((src || '').trim(), mediaServer);
      return `![${alt}](${mediaUrl})`;
    });
  };

  const speakers = Object.fromEntries(
    Object.entries(config.speakers || {}).map(([key, speaker]: [string, any]) => [
      key,
      {
        ...speaker,
        avatar: (() => {
          const localPath = resolveLocalMediaPath(speaker.avatar);
          const mediaPath = transcodeGifAvatarToMp4(localPath, binariesDirectory);
          if (mediaPath && path.isAbsolute(mediaPath)) {
            return mediaServer.urlForPath(mediaPath);
          }
          return toMediaUrl(speaker.avatar, mediaServer);
        })(),
      },
    ]),
  );

  const localBackgroundPath = resolveLocalMediaPath(config.background?.image);
  const normalizedBackground = config.exportParallelSegments
    ? normalizeBackgroundVideoForRender(localBackgroundPath, binariesDirectory, config.fps, config.exportRange)
    : { path: localBackgroundPath, trimmedToExportRange: false, duration: null as number | null };
  const normalizedBackgroundPath = normalizedBackground.path;
  const backgroundImage = normalizedBackgroundPath && path.isAbsolute(normalizedBackgroundPath)
    ? mediaServer.urlForPath(normalizedBackgroundPath)
    : toMediaUrl(config.background?.image, mediaServer);

  return {
    ...config,
    content: Array.isArray(config.content)
      ? config.content.map((item: any) => item?.type === 'text'
        ? { ...item, text: remapMarkdownImagePaths(item.text || '') }
        : item)
      : config.content,
    audioPath: toMediaUrl(config.audioPath, mediaServer),
    // The CLI analyses the audio once and hands the result to the worker; the
    // render reads those numbers instead of decoding audio itself.
    audioVizGrid: config.audioVizGridPath ? mediaServer.urlForPath(config.audioVizGridPath) : undefined,
    audioVizGridPath: undefined,
    fontPresets: Object.fromEntries(
      Object.entries(config.fontPresets || {}).map(([key, preset]: [string, any]) => [
        key,
        {
          ...preset,
          filePath: toMediaUrl(preset?.filePath, mediaServer),
        },
      ]),
    ),
    background: {
      ...config.background,
      image: backgroundImage,
      duration: normalizedBackground.trimmedToExportRange
        ? normalizedBackground.duration
        : config.background?.duration,
      renderStartsAtZero: normalizedBackground.trimmedToExportRange || config.background?.renderStartsAtZero === true,
      slides: Array.isArray(config.background?.slides)
        ? config.background.slides.map((slide: any) => ({
            ...slide,
            image: toMediaUrl(slide?.image, mediaServer),
          }))
        : [],
    },
    speakers,
  };
};
