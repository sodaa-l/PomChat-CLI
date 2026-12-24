// Project (.pomchat) loading and normalization.
//
// Upstream saves `getProjectConfig()` as JSON: a plain object with projectTitle, fps,
// dimensions, chatLayout, background, audioPath, exportRange, exportFormat, speakers,
// content, etc. Resources inside the project folder are stored as paths relative to the
// .pomchat file (e.g. "assets/audio.m4a"). This module mirrors upstream's
// sanitizeProjectConfig + getExportConfig path resolution so desktop projects render
// without modification.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AUDIO_VIZ_BAR_LIMITS,
  AUDIO_VIZ_GAIN_LIMITS,
  AUDIO_VIZ_SMOOTHING_LIMITS,
} from '../remotion/audioVizGrid';
import {
  AUDIO_VIZ_DEFAULT_ALIGNMENT,
  AUDIO_VIZ_DEFAULT_COLOR,
  AUDIO_VIZ_DEFAULT_COLORS,
  AUDIO_VIZ_DEFAULT_MODE,
  AUDIO_VIZ_MAX_COLORS,
  AUDIO_VIZ_MIN_COLORS,
} from '../remotion/audioVizLayout';
import type { BackgroundSlideItem, PodchatExportInput, SpeakerConfig } from '../remotion/types';

export type ExportFormat = 'mp4' | 'mov-alpha' | 'webm-alpha';
export type ExportQuality = 'fast' | 'balance' | 'high';
export type ExportHardware = 'auto' | 'gpu' | 'cpu';

export interface CliRenderConfig extends PodchatExportInput {
  projectId?: string;
  assPath?: string;
  subtitleFormat?: string;
  exportFormat: ExportFormat;
  exportQuality: ExportQuality;
  exportHardware: ExportHardware;
  exportRangeCustomized?: boolean;
  exportParallelSegments?: boolean;
  exportConcurrency?: number | null;
  renderConcurrency?: number;
  crf?: number;
  x264Preset?: string;
  audioTranscodeCodec?: string | null;
  audioVizGridPath?: string;
  outputPath?: string;
  [key: string]: unknown;
}

export interface LoadedProject {
  projectFilePath: string;
  projectDir: string;
  config: CliRenderConfig;
  warnings: string[];
}

export class ProjectError extends Error {
  code: string;
  constructor(message: string, code = 'PROJECT_ERROR') {
    super(message);
    this.name = 'ProjectError';
    this.code = code;
  }
}

// Defaults copied from upstream src/App.tsx (DEFAULT_BUBBLE_STYLE / DEFAULT_CHAT_LAYOUT).
const DEFAULT_BUBBLE_STYLE = {
  bgColor: '#2563eb',
  textColor: '#ffffff',
  nameColor: '#ffffff',
  nameStrokeWidth: 0,
  nameStrokeColor: '#000000',
  borderRadius: 28,
  opacity: 0.9,
  borderWidth: 0,
  avatarBorderColor: '#ffffff',
  avatarBorderWidth: 4,
  borderColor: '#ffffff',
  borderOpacity: 1,
  margin: 14,
  paddingX: 20,
  paddingY: 12,
  shadowSize: 1,
  fontFamily: 'system-ui',
  fontSize: 30,
  fontWeight: 'normal',
  trackIndex: 1,
  trackPaddingLeft: 5,
  trackPaddingRight: 5,
};

const DEFAULT_CHAT_LAYOUT = {
  paddingTop: 0,
  paddingBottom: 40,
  paddingX: 48,
  paddingLeft: 48,
  paddingRight: 48,
  bubbleScale: 1.5,
  bubbleMaxWidthPercent: 70,
  bubbleLineHeight: 1.35,
  avatarSize: 80,
  speakerNameSize: 22,
  timestampFontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  timestampSize: 16,
  timestampColor: '#FFFFFFA6',
  animationStyle: 'rise',
  animationDuration: 0.2,
  maxVisibleBubbles: 15,
  showAvatar: true,
  showSpeakerName: true,
  showTimestamp: true,
  interruptionEnabled: false,
  showMeta: true,
  compactMode: false,
  compactSpacing: 14,
  independentTracksEnabled: false,
  trackCount: 1,
};

const DEFAULT_ANNOTATION_SPEAKER = {
  name: 'Annotation',
  avatar: '',
  side: 'center',
  type: 'annotation',
  style: {
    ...DEFAULT_BUBBLE_STYLE,
    bgColor: '#111827',
    textColor: '#ffffff',
    borderRadius: 28,
    annotationBorderRadius: 28,
    paddingX: 24,
    paddingY: 12,
    maxWidth: 720,
    fontSize: 24,
    annotationPosition: 'bottom',
    annotationAlign: 'center',
    annotationTextAlign: 'center',
    annotationMarginX: 0,
    annotationFollowGlobalPadding: true,
  },
};

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isRemoteValue = (value: string) => /^(https?:\/\/|data:|blob:)/i.test(value);

/**
 * Resolve a project resource value like upstream main.ts resolveProjectResourcePath:
 * remote/data URLs pass through, relative paths resolve against the .pomchat directory,
 * absolute paths and file:// URLs become local absolute paths.
 */
export const resolveProjectResourcePath = (projectDir: string, value: unknown): string => {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (/^www\./i.test(trimmed)) return `https://${trimmed}`;
  if (isRemoteValue(trimmed)) return trimmed;
  if (/^file:\/\//i.test(trimmed)) {
    try {
      return fileURLToPath(trimmed);
    } catch {
      return trimmed;
    }
  }
  if (path.isAbsolute(trimmed) || trimmed.startsWith('\\\\')) {
    return path.normalize(trimmed);
  }
  return path.resolve(projectDir, trimmed);
};

const MARKDOWN_ESCAPABLE_CHARS = new Set(['\\', '[', ']', '(', ')', '<', '>', '!', '*', '_', '`', '#', '+', '-', '.', '|', '{', '}']);

/**
 * Rewrite markdown image sources in bubble text (port of upstream extractMarkdownImageLinks /
 * replaceMarkdownImageLinkSrcs), resolving relative links against the project directory.
 */
export const resolveMarkdownImagePaths = (projectDir: string, input: string): string => {
  if (!input || !input.includes('![')) return input;
  const matches: Array<{ start: number; end: number; alt: string; src: string }> = [];
  let cursor = 0;
  while (cursor < input.length) {
    const start = input.indexOf('![', cursor);
    if (start < 0) break;
    let i = start + 2;
    let alt = '';
    while (i < input.length) {
      const char = input[i];
      if (char === ']' && input[i - 1] !== '\\') break;
      alt += char;
      i += 1;
    }
    if (i >= input.length || input[i] !== ']' || input[i + 1] !== '(') {
      cursor = start + 2;
      continue;
    }
    i += 2;
    while (i < input.length && /\s/.test(input[i])) i += 1;
    let src = '';
    if (input[i] === '<') {
      i += 1;
      while (i < input.length) {
        const char = input[i];
        if (char === '>' && input[i - 1] !== '\\') {
          i += 1;
          break;
        }
        src += char;
        i += 1;
      }
      while (i < input.length && input[i] !== ')') i += 1;
    } else {
      let depth = 0;
      while (i < input.length) {
        const char = input[i];
        if (char === '\\' && i + 1 < input.length) {
          const nextChar = input[i + 1];
          if (MARKDOWN_ESCAPABLE_CHARS.has(nextChar)) {
            src += nextChar;
            i += 2;
          } else {
            // Preserve Windows-style paths like C:\foo\bar.png.
            src += char;
            i += 1;
          }
          continue;
        }
        if (char === '(') {
          depth += 1;
          src += char;
          i += 1;
          continue;
        }
        if (char === ')') {
          if (depth === 0) break;
          depth -= 1;
          src += char;
          i += 1;
          continue;
        }
        src += char;
        i += 1;
      }
    }
    if (i >= input.length || input[i] !== ')') {
      cursor = start + 2;
      continue;
    }
    matches.push({ start, end: i + 1, alt, src: src.trim() });
    cursor = i + 1;
  }
  if (!matches.length) return input;
  let result = '';
  let last = 0;
  for (const match of matches) {
    result += input.slice(last, match.start);
    result += `![${match.alt}](${resolveProjectResourcePath(projectDir, match.src)})`;
    last = match.end;
  }
  result += input.slice(last);
  return result;
};

const normalizeSlide = (projectDir: string, slide: any, index: number, warnings: string[]): BackgroundSlideItem => {
  const type = slide?.type === 'text' ? 'text' : slide?.type === 'audio-viz' ? 'audio-viz' : 'image';
  const image = typeof slide?.image === 'string' ? resolveProjectResourcePath(projectDir, slide.image) : '';
  const text = typeof slide?.text === 'string' ? slide.text : '';
  if (type === 'image' && image) {
    checkLocalFile(image, `background slide #${index + 1} image`, warnings);
  }
  const colors = Array.isArray(slide?.audioVizColors)
    ? slide.audioVizColors.filter((color: unknown) => typeof color === 'string' && color).slice(0, AUDIO_VIZ_MAX_COLORS)
    : [];
  return {
    id: typeof slide?.id === 'string' && slide.id ? slide.id : `slide-${index + 1}`,
    isTemplate: slide?.isTemplate === true,
    type,
    name: typeof slide?.name === 'string' ? slide.name : undefined,
    image,
    text,
    start: isFiniteNumber(slide?.start) ? slide.start : 0,
    end: isFiniteNumber(slide?.end) ? slide.end : 3,
    fit: slide?.fit === 'contain' || slide?.fit === 'fill' ? slide.fit : 'cover',
    position: typeof slide?.position === 'string' ? slide.position : 'center',
    scale: isFiniteNumber(slide?.scale) ? slide.scale : 1,
    offsetX: isFiniteNumber(slide?.offsetX) ? slide.offsetX : 0,
    offsetY: isFiniteNumber(slide?.offsetY) ? slide.offsetY : 0,
    rotation: isFiniteNumber(slide?.rotation) ? slide.rotation : 0,
    backgroundOrder: isFiniteNumber(slide?.backgroundOrder) ? slide.backgroundOrder : index,
    overlayOrder: isFiniteNumber(slide?.overlayOrder) ? slide.overlayOrder : index,
    layer: slide?.layer === 'overlay' ? 'overlay' : 'background',
    inheritBackgroundFilters: slide?.inheritBackgroundFilters !== false,
    animationStyle: ['none', 'fade', 'rise', 'pop', 'slide', 'blur'].includes(slide?.animationStyle) ? slide.animationStyle : 'none',
    animationDuration: isFiniteNumber(slide?.animationDuration) ? slide.animationDuration : 0,
    opacity: isFiniteNumber(slide?.opacity) ? slide.opacity : 1,
    imageBorderColor: typeof slide?.imageBorderColor === 'string' ? slide.imageBorderColor : '#FFFFFF',
    imageBorderWidth: isFiniteNumber(slide?.imageBorderWidth) ? slide.imageBorderWidth : 0,
    imageShadowColor: typeof slide?.imageShadowColor === 'string' ? slide.imageShadowColor : '#00000066',
    imageShadowSize: isFiniteNumber(slide?.imageShadowSize) ? slide.imageShadowSize : 0,
    textColor: typeof slide?.textColor === 'string' ? slide.textColor : '#FFFFFF',
    textStrokeColor: typeof slide?.textStrokeColor === 'string' ? slide.textStrokeColor : '#000000',
    textStrokeWidth: isFiniteNumber(slide?.textStrokeWidth) ? slide.textStrokeWidth : 0,
    textShadowColor: typeof slide?.textShadowColor === 'string' ? slide.textShadowColor : '#00000088',
    textShadowSize: isFiniteNumber(slide?.textShadowSize) ? slide.textShadowSize : 0,
    fontFamily: typeof slide?.fontFamily === 'string' ? slide.fontFamily : 'system-ui',
    fontSize: isFiniteNumber(slide?.fontSize) ? slide.fontSize : 96,
    fontWeight: typeof slide?.fontWeight === 'string' ? slide.fontWeight : '700',
    textAlign: typeof slide?.textAlign === 'string' && ['left', 'center', 'right'].includes(slide.textAlign) ? slide.textAlign : 'center',
    audioVizMode: slide?.audioVizMode === 'energy' ? 'energy' : AUDIO_VIZ_DEFAULT_MODE,
    audioVizColorMode: slide?.audioVizColorMode === 'gradient' ? 'gradient' : 'solid',
    audioVizColor: typeof slide?.audioVizColor === 'string' && slide.audioVizColor ? slide.audioVizColor : AUDIO_VIZ_DEFAULT_COLOR,
    audioVizColors: colors.length >= AUDIO_VIZ_MIN_COLORS ? colors : [...AUDIO_VIZ_DEFAULT_COLORS],
    audioVizCornerStyle: slide?.audioVizCornerStyle === 'square' ? 'square' : 'rounded',
    audioVizAlignment: slide?.audioVizAlignment === 'center' ? 'center' : AUDIO_VIZ_DEFAULT_ALIGNMENT,
    audioVizBars: isFiniteNumber(slide?.audioVizBars)
      ? Math.min(AUDIO_VIZ_BAR_LIMITS.max, Math.max(AUDIO_VIZ_BAR_LIMITS.min, Math.round(slide.audioVizBars)))
      : undefined,
    audioVizGain: isFiniteNumber(slide?.audioVizGain)
      ? Math.min(AUDIO_VIZ_GAIN_LIMITS.max, Math.max(AUDIO_VIZ_GAIN_LIMITS.min, slide.audioVizGain))
      : undefined,
    audioVizSmoothing: isFiniteNumber(slide?.audioVizSmoothing)
      ? Math.min(AUDIO_VIZ_SMOOTHING_LIMITS.max, Math.max(AUDIO_VIZ_SMOOTHING_LIMITS.min, slide.audioVizSmoothing))
      : undefined,
    audioVizWidth: isFiniteNumber(slide?.audioVizWidth) && slide.audioVizWidth > 0 ? Math.round(slide.audioVizWidth) : undefined,
    audioVizHeight: isFiniteNumber(slide?.audioVizHeight) && slide.audioVizHeight > 0 ? Math.round(slide.audioVizHeight) : undefined,
    visible: slide?.visible !== false,
  };
};

const checkLocalFile = (value: string, label: string, warnings: string[]) => {
  if (!value || isRemoteValue(value)) return;
  if (!fs.existsSync(value)) {
    warnings.push(`${label} not found: ${value}`);
  }
};

const normalizeFontPresets = (parsed: any, projectDir: string, warnings: string[]) => {
  const merged = {
    ...(parsed?.ui?.fontPresets && typeof parsed.ui.fontPresets === 'object' ? parsed.ui.fontPresets : {}),
    ...(parsed?.fontPresets && typeof parsed.fontPresets === 'object' ? parsed.fontPresets : {}),
  };
  return Object.fromEntries(Object.entries(merged).map(([key, preset]: [string, any]) => {
    const filePath = resolveProjectResourcePath(projectDir, preset?.filePath);
    checkLocalFile(filePath, `font preset "${key}" file`, warnings);
    return [key, {
      ...preset,
      id: typeof preset?.id === 'string' ? preset.id : key,
      name: typeof preset?.name === 'string' ? preset.name : key,
      family: typeof preset?.family === 'string' ? preset.family : '',
      filePath,
    }];
  }));
};

export const computeDurationInFrames = (start: number, end: number, fps: number): number => {
  const durationInFrames = Math.max(0.1, end - start) * fps;
  const nearestInteger = Math.round(durationInFrames);
  // Decimal export ranges can produce values such as 333.00000000000006.
  // Do not let floating-point noise make Math.ceil() add an extra frame.
  return Math.max(1, Math.abs(durationInFrames - nearestInteger) < 1e-7 ? nearestInteger : Math.ceil(durationInFrames));
};

export interface LoadProjectOptions {
  /** Override exportRange (seconds, composition time) from --range. */
  range?: { start: number; end: number };
  onWarning?: (message: string) => void;
  requireExistingRange?: boolean;
}

export const loadProject = (projectFilePath: string, options: LoadProjectOptions = {}): LoadedProject => {
  const absoluteProjectPath = path.resolve(projectFilePath);
  let raw: string;
  try {
    raw = fs.readFileSync(absoluteProjectPath, 'utf8');
  } catch (error: any) {
    throw new ProjectError(`Cannot read project file: ${absoluteProjectPath} (${error?.code || error?.message || 'read error'})`, 'PROJECT_NOT_FOUND');
  }
  let parsed: any;
  try {
    parsed = JSON.parse(raw);
  } catch (error: any) {
    throw new ProjectError(`Project file is not valid JSON: ${absoluteProjectPath} (${error?.message || 'parse error'})`, 'PROJECT_INVALID_JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ProjectError('Project file must contain a JSON object (PomChat .pomchat project).', 'PROJECT_INVALID_SHAPE');
  }

  const projectDir = path.dirname(absoluteProjectPath);
  const warnings: string[] = [];
  const emitWarning = (message: string) => {
    warnings.push(message);
    options.onWarning?.(message);
  };

  const fps = isFiniteNumber(parsed.fps) && parsed.fps > 0 ? Math.max(1, Math.round(parsed.fps)) : 60;
  const width = isFiniteNumber(parsed.dimensions?.width) && parsed.dimensions.width > 0 ? Math.max(16, Math.round(parsed.dimensions.width)) : 1920;
  const height = isFiniteNumber(parsed.dimensions?.height) && parsed.dimensions.height > 0 ? Math.max(16, Math.round(parsed.dimensions.height)) : 1080;

  const rawRange = parsed.exportRange;
  let exportRange = {
    start: isFiniteNumber(rawRange?.start) ? rawRange.start : 0,
    end: isFiniteNumber(rawRange?.end) ? rawRange.end : 0,
  };
  let exportRangeCustomized = parsed.exportRangeCustomized === true;
  if (options.range) {
    exportRange = { start: options.range.start, end: options.range.end };
    exportRangeCustomized = true;
  }
  if (!(exportRange.end > exportRange.start)) {
    throw new ProjectError(
      `Invalid exportRange: end (${exportRange.end}) must be greater than start (${exportRange.start}). ` +
      'Set exportRange in the project or pass --range <start-end>.',
      'PROJECT_INVALID_RANGE',
    );
  }

  const audioPath = resolveProjectResourcePath(projectDir, parsed.audioPath);
  if (audioPath && !isRemoteValue(audioPath) && !fs.existsSync(audioPath)) {
    throw new ProjectError(`Audio file not found: ${audioPath}`, 'PROJECT_MISSING_AUDIO');
  }

  const backgroundImage = resolveProjectResourcePath(projectDir, parsed.background?.image);
  checkLocalFile(backgroundImage, 'background image', warnings);

  const content = (Array.isArray(parsed.content) ? parsed.content : [])
    .map((item: any) => ({
      start: isFiniteNumber(item?.start) ? item.start : 0,
      end: isFiniteNumber(item?.end) ? item.end : 0,
      speaker: typeof item?.speaker === 'string' ? item.speaker : '',
      type: 'text' as const,
      text: resolveMarkdownImagePaths(projectDir, typeof item?.text === 'string' ? item.text : ''),
      visible: item?.visible !== false,
      clearBubblesBefore: item?.clearBubblesBefore === true,
    }))
    // Upstream getProjectConfig() exports content sorted by start/end.
    .sort((a: any, b: any) => a.start - b.start || a.end - b.end);

  const rawSpeakers = parsed.speakers && typeof parsed.speakers === 'object' ? parsed.speakers : {};
  const hasNonAnnotationSpeaker = Object.values(rawSpeakers).some((speaker: any) => speaker?.type !== 'annotation');
  const baseSpeakers: Record<string, any> = hasNonAnnotationSpeaker
    ? { ANNOTATION: DEFAULT_ANNOTATION_SPEAKER, ...rawSpeakers }
    : { ...rawSpeakers };
  const speakers: Record<string, SpeakerConfig> = Object.fromEntries(
    Object.entries(baseSpeakers).map(([speakerId, speaker]: [string, any]) => {
      const avatar = resolveProjectResourcePath(projectDir, speaker?.avatar);
      if (avatar && !isRemoteValue(avatar)) {
        checkLocalFile(avatar, `speaker "${speakerId}" avatar`, warnings);
      }
      return [speakerId, {
        ...speaker,
        showAvatar: speaker?.showAvatar !== false,
        avatar,
        style: {
          ...DEFAULT_BUBBLE_STYLE,
          ...(speaker?.style || {}),
        },
      }];
    }),
  );

  const slides = Array.isArray(parsed.background?.slides)
    ? parsed.background.slides.map((slide: any, index: number) => normalizeSlide(projectDir, slide, index, warnings))
    : [];

  const exportFormat: ExportFormat = parsed.exportFormat === 'mov-alpha' || parsed.exportFormat === 'webm-alpha' ? parsed.exportFormat : 'mp4';
  const exportQuality: ExportQuality = parsed.exportQuality === 'fast' || parsed.exportQuality === 'high' ? parsed.exportQuality : 'balance';
  const exportHardware: ExportHardware = parsed.exportHardware === 'gpu' || parsed.exportHardware === 'cpu' ? parsed.exportHardware : 'auto';

  const config: CliRenderConfig = {
    ...parsed,
    projectTitle: typeof parsed.projectTitle === 'string' ? parsed.projectTitle : 'PomChat Project',
    fps,
    dimensions: { width, height },
    exportRange,
    exportRangeCustomized,
    exportQuality,
    exportHardware,
    exportFormat,
    // Upstream project flag: split the export into two half segments rendered by two workers.
    exportParallelSegments: parsed.exportParallelSegments === true,
    exportConcurrency: isFiniteNumber(parsed.exportConcurrency) ? parsed.exportConcurrency : null,
    audioPath,
    background: {
      image: backgroundImage,
      blur: isFiniteNumber(parsed.background?.blur) ? parsed.background.blur : 0,
      brightness: isFiniteNumber(parsed.background?.brightness) ? parsed.background.brightness : 1,
      fit: parsed.background?.fit === 'contain' || parsed.background?.fit === 'fill' ? parsed.background.fit : 'cover',
      position: typeof parsed.background?.position === 'string' ? parsed.background.position : 'center',
      duration: isFiniteNumber(parsed.background?.duration) ? parsed.background.duration : undefined,
      slides,
    },
    chatLayout: {
      ...DEFAULT_CHAT_LAYOUT,
      ...(parsed.chatLayout || {}),
      paddingLeft: parsed.chatLayout?.paddingLeft ?? parsed.chatLayout?.paddingX ?? DEFAULT_CHAT_LAYOUT.paddingLeft,
      paddingRight: parsed.chatLayout?.paddingRight ?? parsed.chatLayout?.paddingX ?? DEFAULT_CHAT_LAYOUT.paddingRight,
    },
    speakers,
    content,
    fontPresets: normalizeFontPresets(parsed, projectDir, warnings) as any,
  };

  return { projectFilePath: absoluteProjectPath, projectDir, config, warnings };
};
