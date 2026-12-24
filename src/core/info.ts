// Static project summary for `pomchat info`: no browser, no bundling, no rendering, no network.
import { computeDurationInFrames, type ExportFormat, type ExportHardware, type ExportQuality } from './project.js';
import { isPlainObject } from '../schema/constants.js';
import { readProjectDocument, validateProjectDocument, type ValidationIssue } from './validate.js';

export interface ProjectInfo {
  ok: true;
  command: 'info';
  project: string;
  valid: boolean;
  projectId: string | null;
  title: string;
  fps: number;
  width: number;
  height: number;
  dimensions: { width: number; height: number };
  exportRange: { start: number; end: number };
  durationInFrames: number;
  durationSeconds: number;
  contentCount: number;
  speakers: {
    count: number;
    list: Array<{ id: string; name: string; type: string }>;
  };
  layers: { total: number; image: number; text: number; audioViz: number };
  background: { type: 'none' | 'image' | 'gif' | 'video'; image: string; slideCount: number };
  hasAudio: boolean;
  audioPath: string;
  hasAudioViz: boolean;
  subtitleFormat: string;
  export: {
    format: ExportFormat;
    quality: ExportQuality;
    hardware: ExportHardware;
    rangeCustomized: boolean;
    parallelSegments: boolean;
    concurrency: number | null;
    logEnabled: boolean;
  };
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

const finiteOr = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

const backgroundType = (image: string): 'none' | 'image' | 'gif' | 'video' => {
  if (!image.trim()) return 'none';
  const clean = image.split(/[?#]/)[0];
  if (/\.gif$/i.test(clean)) return 'gif';
  if (/\.(mp4|webm|mov|mkv)$/i.test(clean)) return 'video';
  return 'image';
};

export const inspectProject = (projectFilePath: string): ProjectInfo => {
  const document = readProjectDocument(projectFilePath);
  const parsed = document.parsed;
  const { errors, warnings, summary } = validateProjectDocument(parsed, document.projectDir);

  const fps = typeof parsed.fps === 'number' && Number.isFinite(parsed.fps) && parsed.fps > 0
    ? Math.max(1, Math.round(parsed.fps))
    : 60;
  const width = typeof parsed.dimensions?.width === 'number' && Number.isFinite(parsed.dimensions.width) && parsed.dimensions.width > 0
    ? Math.max(16, Math.round(parsed.dimensions.width))
    : 1920;
  const height = typeof parsed.dimensions?.height === 'number' && Number.isFinite(parsed.dimensions.height) && parsed.dimensions.height > 0
    ? Math.max(16, Math.round(parsed.dimensions.height))
    : 1080;
  const rangeStart = finiteOr(parsed.exportRange?.start, 0);
  const rangeEnd = finiteOr(parsed.exportRange?.end, 0);
  const durationInFrames = computeDurationInFrames(rangeStart, rangeEnd, fps);
  const durationSeconds = Math.round((durationInFrames / fps) * 1e6) / 1e6;

  const rawSpeakers = isPlainObject(parsed.speakers) ? parsed.speakers : {};
  const speakerList = Object.entries(rawSpeakers).map(([id, speaker]: [string, any]) => ({
    id,
    name: typeof speaker?.name === 'string' ? speaker.name : id,
    type: typeof speaker?.type === 'string' ? speaker.type : 'speaker',
  }));

  const rawImage = typeof parsed.background?.image === 'string' ? parsed.background.image : '';
  const audioPath = typeof parsed.audioPath === 'string' ? parsed.audioPath : '';

  return {
    ok: true,
    command: 'info',
    project: document.projectFilePath,
    valid: errors.length === 0,
    projectId: typeof parsed.projectId === 'string' ? parsed.projectId : null,
    title: typeof parsed.projectTitle === 'string' ? parsed.projectTitle : 'PomChat Project',
    fps,
    width,
    height,
    dimensions: { width, height },
    exportRange: { start: rangeStart, end: rangeEnd },
    durationInFrames,
    durationSeconds,
    contentCount: summary.contentCount,
    speakers: { count: speakerList.length, list: speakerList },
    layers: summary.layers,
    background: {
      type: backgroundType(rawImage),
      image: rawImage,
      slideCount: summary.slideCount,
    },
    hasAudio: Boolean(audioPath.trim()),
    audioPath,
    hasAudioViz: summary.layers.audioViz > 0,
    subtitleFormat: typeof parsed.subtitleFormat === 'string' ? parsed.subtitleFormat : 'ass',
    export: {
      format: parsed.exportFormat === 'mov-alpha' || parsed.exportFormat === 'webm-alpha' ? parsed.exportFormat : 'mp4',
      quality: parsed.exportQuality === 'fast' || parsed.exportQuality === 'high' ? parsed.exportQuality : 'balance',
      hardware: parsed.exportHardware === 'gpu' || parsed.exportHardware === 'cpu' ? parsed.exportHardware : 'auto',
      rangeCustomized: parsed.exportRangeCustomized === true,
      parallelSegments: parsed.exportParallelSegments === true,
      concurrency: typeof parsed.exportConcurrency === 'number' && Number.isFinite(parsed.exportConcurrency)
        ? parsed.exportConcurrency
        : null,
      logEnabled: parsed.exportLogEnabled === true,
    },
    errors,
    warnings,
  };
};
