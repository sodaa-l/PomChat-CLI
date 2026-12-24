// Static validation of `.pomchat` projects.
// Never starts a browser, bundles Remotion, renders or touches the network: it only reads the
// JSON file and checks the local filesystem for referenced resources. All problems are collected
// in one pass (no early throw after a parseable JSON object is available).
import fs from 'node:fs';
import path from 'node:path';
import { computeDurationInFrames, ProjectError, resolveProjectResourcePath } from './project.js';
import {
  ANIMATION_STYLES,
  AUDIO_VIZ_LIMITS,
  BUBBLE_MAX_WIDTH_PERCENT,
  DIMENSION_MIN,
  EXPORT_FORMATS,
  EXPORT_HARDWARE_VALUES,
  EXPORT_QUALITIES,
  FIT_VALUES,
  FONT_STYLES,
  isColorString,
  isOneOf,
  isPlainObject,
  POSITION_VALUES,
  SIDE_VALUES,
  SLIDE_LAYERS,
  SLIDE_TYPES,
  SPEAKER_THEMES,
  SPEAKER_TYPES,
  TEXT_ALIGNS,
} from '../schema/constants.js';

export interface ValidationIssue {
  code: string;
  path: string;
  message: string;
}

export interface ValidationSummary {
  errorCount: number;
  warningCount: number;
  contentCount: number;
  speakerCount: number;
  slideCount: number;
  layers: { total: number; image: number; text: number; audioViz: number };
  durationInFrames: number;
  durationSeconds: number;
}

export interface ValidationResult {
  ok: boolean;
  command: 'validate';
  project: string;
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  summary: ValidationSummary;
}

export interface RawProjectDocument {
  projectFilePath: string;
  projectDir: string;
  parsed: Record<string, any>;
}

const jsonType = (value: unknown): string => {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
};

const isRemotePath = (value: string) => /^(https?:\/\/|data:|blob:)/i.test(value);

const roundSeconds = (value: number) => Math.round(value * 1e6) / 1e6;

const SUBTITLE_FILE_EXTENSIONS = ['.ass', '.srt', '.lrc'] as const;

const findSubtitleFilesInDir = (dir: string): string[] => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && SUBTITLE_FILE_EXTENSIONS.some((extension) => entry.name.toLowerCase().endsWith(extension)))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
};

const MARKDOWN_ESCAPABLE_CHARS = new Set(['\\', '[', ']', '(', ')', '<', '>', '!', '*', '_', '`', '#', '+', '-', '.', '|', '{', '}']);

/**
 * Extract markdown image sources using the same bracket/angle-bracket/escape rules as
 * resolveMarkdownImagePaths in project.ts (kept local so this validator stays standalone).
 */
const extractMarkdownImageSources = (input: string): string[] => {
  if (!input || !input.includes('![')) return [];
  const sources: string[] = [];
  let cursor = 0;
  while (cursor < input.length) {
    const start = input.indexOf('![', cursor);
    if (start < 0) break;
    let i = start + 2;
    while (i < input.length) {
      const char = input[i];
      if (char === ']' && input[i - 1] !== '\\') break;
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
    const trimmed = src.trim();
    if (trimmed) sources.push(trimmed);
    cursor = i + 1;
  }
  return sources;
};

/** Read and parse a .pomchat file; throws ProjectError with the existing project error codes. */
export const readProjectDocument = (projectFilePath: string): RawProjectDocument => {
  const absoluteProjectPath = path.resolve(projectFilePath);
  let raw: string;
  try {
    raw = fs.readFileSync(absoluteProjectPath, 'utf8');
  } catch (error: any) {
    throw new ProjectError(`Cannot read project file: ${absoluteProjectPath} (${error?.code || error?.message || 'read error'})`, 'PROJECT_NOT_FOUND');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error: any) {
    throw new ProjectError(`Project file is not valid JSON: ${absoluteProjectPath} (${error?.message || 'parse error'})`, 'PROJECT_INVALID_JSON');
  }
  if (!isPlainObject(parsed)) {
    throw new ProjectError('Project file must contain a JSON object (PomChat .pomchat project).', 'PROJECT_INVALID_SHAPE');
  }
  return { projectFilePath: absoluteProjectPath, projectDir: path.dirname(absoluteProjectPath), parsed };
};

export interface DocumentValidation {
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  summary: ValidationSummary;
}

export const validateProjectDocument = (parsed: Record<string, any>, projectDir: string): DocumentValidation => {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const err = (code: string, issuePath: string, message: string) => {
    errors.push({ code, path: issuePath, message });
  };
  const warn = (code: string, issuePath: string, message: string) => {
    warnings.push({ code, path: issuePath, message });
  };

  const child = (base: string, key: string) => (base ? `${base}.${key}` : key);
  const itemPath = (base: string, index: number) => `${base}[${index}]`;
  const has = (obj: Record<string, any>, key: string) => Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined;

  const describeConstraints = (constraints: { min?: number; max?: number; exclusiveMin?: number; exclusiveMax?: number; integer?: boolean }) => {
    const parts: string[] = [];
    if (constraints.integer) parts.push('an integer');
    else parts.push('a number');
    if (constraints.min !== undefined) parts.push(`>= ${constraints.min}`);
    if (constraints.exclusiveMin !== undefined) parts.push(`> ${constraints.exclusiveMin}`);
    if (constraints.max !== undefined) parts.push(`<= ${constraints.max}`);
    if (constraints.exclusiveMax !== undefined) parts.push(`< ${constraints.exclusiveMax}`);
    return parts.join(' ');
  };

  const checkNumber = (
    value: unknown,
    issuePath: string,
    constraints: { min?: number; max?: number; exclusiveMin?: number; exclusiveMax?: number; integer?: boolean } = {},
  ): number | undefined => {
    if (typeof value !== 'number') {
      err('PROJECT_INVALID_TYPE', issuePath, `Expected a number, got ${jsonType(value)}.`);
      return undefined;
    }
    if (!Number.isFinite(value)) {
      err('PROJECT_INVALID_VALUE', issuePath, 'Must be a finite number.');
      return undefined;
    }
    const violates = (constraints.integer && !Number.isInteger(value))
      || (constraints.min !== undefined && value < constraints.min)
      || (constraints.max !== undefined && value > constraints.max)
      || (constraints.exclusiveMin !== undefined && !(value > constraints.exclusiveMin))
      || (constraints.exclusiveMax !== undefined && !(value < constraints.exclusiveMax));
    if (violates) {
      err('PROJECT_INVALID_VALUE', issuePath, `Must be ${describeConstraints(constraints)}; got ${value}.`);
      return undefined;
    }
    return value;
  };

  const checkBoolean = (value: unknown, issuePath: string): boolean | undefined => {
    if (typeof value !== 'boolean') {
      err('PROJECT_INVALID_TYPE', issuePath, `Expected a boolean, got ${jsonType(value)}.`);
      return undefined;
    }
    return value;
  };

  const checkString = (value: unknown, issuePath: string, options: { allowEmpty?: boolean } = {}): string | undefined => {
    if (typeof value !== 'string') {
      err('PROJECT_INVALID_TYPE', issuePath, `Expected a string, got ${jsonType(value)}.`);
      return undefined;
    }
    if (options.allowEmpty === false && value.trim().length === 0) {
      err('PROJECT_INVALID_VALUE', issuePath, 'Must be a non-empty string.');
      return undefined;
    }
    return value;
  };

  const checkColor = (value: unknown, issuePath: string): string | undefined => {
    if (typeof value !== 'string') {
      err('PROJECT_INVALID_TYPE', issuePath, `Expected a color string, got ${jsonType(value)}.`);
      return undefined;
    }
    if (!isColorString(value)) {
      err(
        'PROJECT_INVALID_VALUE',
        issuePath,
        `Invalid color "${value}". Expected #RGB/#RGBA/#RRGGBB/#RRGGBBAA, rgb()/rgba()/hsl()/hsla() with numeric arguments, or a lowercase common CSS named color (e.g. white, black, red, transparent).`,
      );
      return undefined;
    }
    return value;
  };

  const checkEnum = <T extends readonly string[]>(value: unknown, issuePath: string, allowed: T): T[number] | undefined => {
    if (typeof value !== 'string') {
      err('PROJECT_INVALID_TYPE', issuePath, `Expected a string, got ${jsonType(value)}.`);
      return undefined;
    }
    if (!isOneOf(allowed, value)) {
      err('PROJECT_INVALID_VALUE', issuePath, `Invalid value "${value}". Expected one of: ${allowed.join(', ')}.`);
      return undefined;
    }
    return value;
  };

  const optional = (obj: Record<string, any>, key: string, base: string, fn: (value: unknown, issuePath: string) => void) => {
    if (!has(obj, key)) return;
    fn(obj[key], child(base, key));
  };

  const required = (obj: Record<string, any>, key: string, base: string): unknown => {
    const issuePath = child(base, key);
    if (!has(obj, key)) {
      err('PROJECT_MISSING_FIELD', issuePath, `Missing required field "${issuePath}".`);
      return undefined;
    }
    return obj[key];
  };

  const requiredNumber = (
    obj: Record<string, any>,
    key: string,
    base: string,
    constraints: { min?: number; max?: number; exclusiveMin?: number; integer?: boolean } = {},
  ): number | undefined => {
    const value = required(obj, key, base);
    if (value === undefined) return undefined;
    return checkNumber(value, child(base, key), constraints);
  };

  const requiredString = (obj: Record<string, any>, key: string, base: string, options: { allowEmpty?: boolean } = {}): string | undefined => {
    const value = required(obj, key, base);
    if (value === undefined) return undefined;
    return checkString(value, child(base, key), options);
  };

  const checkLocalAsset = (rawValue: unknown, issuePath: string, label: string, level: 'error' | 'warning', code: string) => {
    if (typeof rawValue !== 'string' || !rawValue.trim()) return;
    const resolved = resolveProjectResourcePath(projectDir, rawValue);
    if (!resolved || isRemotePath(resolved)) return;
    if (!fs.existsSync(resolved)) {
      const message = `${label} not found: ${resolved}`;
      if (level === 'error') err(code, issuePath, message);
      else warn(code, issuePath, message);
    }
  };

  // ---- top-level scalar / export fields ----
  optional(parsed, 'projectId', '', (value, p) => checkString(value, p));
  optional(parsed, 'projectTitle', '', (value, p) => checkString(value, p));

  const fpsValue = requiredNumber(parsed, 'fps', '', { exclusiveMin: 0 });

  let rangeStart: number | undefined;
  let rangeEnd: number | undefined;

  optional(parsed, 'exportFormat', '', (value, p) => checkEnum(value, p, EXPORT_FORMATS));
  optional(parsed, 'exportQuality', '', (value, p) => checkEnum(value, p, EXPORT_QUALITIES));
  optional(parsed, 'exportHardware', '', (value, p) => checkEnum(value, p, EXPORT_HARDWARE_VALUES));
  optional(parsed, 'exportRangeCustomized', '', (value, p) => checkBoolean(value, p));
  optional(parsed, 'exportParallelSegments', '', (value, p) => checkBoolean(value, p));
  optional(parsed, 'exportConcurrency', '', (value, p) => {
    if (value === null) return;
    checkNumber(value, p, { integer: true, min: 1 });
  });
  optional(parsed, 'exportLogEnabled', '', (value, p) => checkBoolean(value, p));
  optional(parsed, 'filenameTemplate', '', (value, p) => checkString(value, p));
  optional(parsed, 'customFilename', '', (value, p) => checkString(value, p));
  optional(parsed, 'subtitleFormat', '', (value, p) => checkString(value, p));
  optional(parsed, 'assPath', '', (value, p) => checkString(value, p));
  optional(parsed, 'transparentBackground', '', (value, p) => checkBoolean(value, p));

  // dimensions
  const dimensionsValue = required(parsed, 'dimensions', '');
  if (dimensionsValue !== undefined) {
    if (!isPlainObject(dimensionsValue)) {
      err('PROJECT_INVALID_TYPE', 'dimensions', `Expected an object with width/height, got ${jsonType(dimensionsValue)}.`);
    } else {
      requiredNumber(dimensionsValue, 'width', 'dimensions', { integer: true, min: DIMENSION_MIN });
      requiredNumber(dimensionsValue, 'height', 'dimensions', { integer: true, min: DIMENSION_MIN });
    }
  }

  // exportRange
  const exportRangeValue = required(parsed, 'exportRange', '');
  if (exportRangeValue !== undefined) {
    if (!isPlainObject(exportRangeValue)) {
      err('PROJECT_INVALID_TYPE', 'exportRange', `Expected an object with start/end, got ${jsonType(exportRangeValue)}.`);
    } else {
      rangeStart = requiredNumber(exportRangeValue, 'start', 'exportRange', { min: 0 });
      rangeEnd = requiredNumber(exportRangeValue, 'end', 'exportRange', {});
      if (rangeStart !== undefined && rangeEnd !== undefined && !(rangeEnd > rangeStart)) {
        err('PROJECT_INVALID_RANGE', 'exportRange', `exportRange.end (${rangeEnd}) must be greater than exportRange.start (${rangeStart}).`);
      }
    }
  }

  // audioPath (missing local audio is an error, matching loadProject)
  const audioPathValue = parsed.audioPath;
  if (has(parsed, 'audioPath')) {
    if (typeof audioPathValue !== 'string') {
      err('PROJECT_INVALID_TYPE', 'audioPath', `Expected a string, got ${jsonType(audioPathValue)}.`);
    } else {
      checkLocalAsset(audioPathValue, 'audioPath', 'Audio file', 'error', 'PROJECT_MISSING_AUDIO');
    }
  }

  // ---- background & slides ----
  const audioVizSlideIndexes: number[] = [];

  const validateSlide = (slide: unknown, index: number): string => {
    const p = itemPath('background.slides', index);
    if (!isPlainObject(slide)) {
      err('PROJECT_INVALID_TYPE', p, `Expected an object, got ${jsonType(slide)}.`);
      return 'image';
    }
    const type = has(slide, 'type') ? checkEnum(slide.type, child(p, 'type'), SLIDE_TYPES) ?? 'image' : 'image';
    optional(slide, 'id', p, (value, q) => checkString(value, q));
    optional(slide, 'name', p, (value, q) => checkString(value, q));
    optional(slide, 'visible', p, (value, q) => checkBoolean(value, q));
    optional(slide, 'isTemplate', p, (value, q) => checkBoolean(value, q));
    optional(slide, 'image', p, (value, q) => checkString(value, q));
    optional(slide, 'text', p, (value, q) => checkString(value, q));
    optional(slide, 'intrinsicWidth', p, (value, q) => checkNumber(value, q, { exclusiveMin: 0 }));
    optional(slide, 'intrinsicHeight', p, (value, q) => checkNumber(value, q, { exclusiveMin: 0 }));

    const start = requiredNumber(slide, 'start', p, { min: 0 });
    const end = requiredNumber(slide, 'end', p, {});
    if (start !== undefined && end !== undefined && !(end > start)) {
      err('PROJECT_INVALID_RANGE', child(p, 'end'), `${child(p, 'end')} (${end}) must be greater than start (${start}).`);
    }

    optional(slide, 'fit', p, (value, q) => checkEnum(value, q, FIT_VALUES));
    optional(slide, 'position', p, (value, q) => checkEnum(value, q, POSITION_VALUES));
    optional(slide, 'scale', p, (value, q) => checkNumber(value, q));
    optional(slide, 'offsetX', p, (value, q) => checkNumber(value, q));
    optional(slide, 'offsetY', p, (value, q) => checkNumber(value, q));
    optional(slide, 'rotation', p, (value, q) => checkNumber(value, q));
    optional(slide, 'backgroundOrder', p, (value, q) => checkNumber(value, q));
    optional(slide, 'overlayOrder', p, (value, q) => checkNumber(value, q));
    optional(slide, 'layer', p, (value, q) => checkEnum(value, q, SLIDE_LAYERS));
    optional(slide, 'inheritBackgroundFilters', p, (value, q) => checkBoolean(value, q));
    optional(slide, 'animationStyle', p, (value, q) => checkEnum(value, q, ANIMATION_STYLES));
    optional(slide, 'animationDuration', p, (value, q) => checkNumber(value, q, { min: 0 }));
    optional(slide, 'opacity', p, (value, q) => checkNumber(value, q, { min: 0, max: 1 }));

    for (const key of ['imageBorderColor', 'imageShadowColor', 'textColor', 'textStrokeColor', 'textShadowColor', 'audioVizColor']) {
      optional(slide, key, p, (value, q) => checkColor(value, q));
    }
    for (const key of ['imageBorderWidth', 'imageShadowSize', 'textStrokeWidth', 'textShadowSize']) {
      optional(slide, key, p, (value, q) => checkNumber(value, q, { min: 0 }));
    }
    optional(slide, 'fontFamily', p, (value, q) => checkString(value, q));
    optional(slide, 'fontSize', p, (value, q) => checkNumber(value, q, { exclusiveMin: 0 }));
    optional(slide, 'fontWeight', p, (value, q) => checkString(value, q));
    optional(slide, 'textAlign', p, (value, q) => checkEnum(value, q, TEXT_ALIGNS));

    optional(slide, 'audioVizMode', p, (value, q) => checkEnum(value, q, ['energy', 'spectrum'] as const));
    optional(slide, 'audioVizColorMode', p, (value, q) => checkEnum(value, q, ['solid', 'gradient'] as const));
    optional(slide, 'audioVizCornerStyle', p, (value, q) => checkEnum(value, q, ['rounded', 'square'] as const));
    optional(slide, 'audioVizAlignment', p, (value, q) => checkEnum(value, q, ['center', 'bottom'] as const));
    optional(slide, 'audioVizBars', p, (value, q) => checkNumber(value, q, { min: AUDIO_VIZ_LIMITS.bars.min, max: AUDIO_VIZ_LIMITS.bars.max }));
    optional(slide, 'audioVizGain', p, (value, q) => checkNumber(value, q, { min: AUDIO_VIZ_LIMITS.gain.min, max: AUDIO_VIZ_LIMITS.gain.max }));
    optional(slide, 'audioVizSmoothing', p, (value, q) => checkNumber(value, q, { min: AUDIO_VIZ_LIMITS.smoothing.min, max: AUDIO_VIZ_LIMITS.smoothing.max }));
    optional(slide, 'audioVizWidth', p, (value, q) => checkNumber(value, q, { exclusiveMin: 0 }));
    optional(slide, 'audioVizHeight', p, (value, q) => checkNumber(value, q, { exclusiveMin: 0 }));
    optional(slide, 'audioVizColors', p, (value, q) => {
      if (!Array.isArray(value)) {
        err('PROJECT_INVALID_TYPE', q, `Expected an array of colors, got ${jsonType(value)}.`);
        return;
      }
      if (value.length < AUDIO_VIZ_LIMITS.colors.min || value.length > AUDIO_VIZ_LIMITS.colors.max) {
        err(
          'PROJECT_INVALID_VALUE',
          q,
          `Expected ${AUDIO_VIZ_LIMITS.colors.min}-${AUDIO_VIZ_LIMITS.colors.max} colors, got ${value.length}.`,
        );
      }
      value.forEach((colorValue, colorIndex) => checkColor(colorValue, itemPath(q, colorIndex)));
    });

    if (type === 'image') {
      checkLocalAsset(slide.image, child(p, 'image'), `background slide #${index + 1} image`, 'warning', 'PROJECT_MISSING_ASSET');
    }
    return type;
  };

  if (has(parsed, 'background')) {
    const background = parsed.background;
    if (!isPlainObject(background)) {
      err('PROJECT_INVALID_TYPE', 'background', `Expected an object, got ${jsonType(background)}.`);
    } else {
      optional(background, 'image', 'background', (value, q) => checkString(value, q));
      checkLocalAsset(background.image, 'background.image', 'background image', 'warning', 'PROJECT_MISSING_ASSET');
      optional(background, 'blur', 'background', (value, q) => checkNumber(value, q, { min: 0 }));
      optional(background, 'brightness', 'background', (value, q) => checkNumber(value, q, { min: 0 }));
      optional(background, 'fit', 'background', (value, q) => checkEnum(value, q, FIT_VALUES));
      optional(background, 'position', 'background', (value, q) => checkEnum(value, q, POSITION_VALUES));
      optional(background, 'duration', 'background', (value, q) => checkNumber(value, q, { exclusiveMin: 0 }));
      optional(background, 'renderStartsAtZero', 'background', (value, q) => checkBoolean(value, q));
      if (has(background, 'slides')) {
        if (!Array.isArray(background.slides)) {
          err('PROJECT_INVALID_TYPE', 'background.slides', `Expected an array, got ${jsonType(background.slides)}.`);
        } else {
          background.slides.forEach((slide: unknown, index: number) => {
            const type = validateSlide(slide, index);
            if (type === 'audio-viz') audioVizSlideIndexes.push(index);
          });
        }
      }
    }
  }

  if (audioVizSlideIndexes.length > 0 && !(typeof parsed.audioPath === 'string' && parsed.audioPath.trim())) {
    for (const index of audioVizSlideIndexes) {
      warn(
        'PROJECT_AUDIO_VIZ_NO_AUDIO',
        itemPath('background.slides', index),
        `Audio-viz layer at background.slides[${index}] has no audioPath; it will render at its silent baseline.`,
      );
    }
  }

  // ---- chatLayout ----
  if (has(parsed, 'chatLayout')) {
    const layout = parsed.chatLayout;
    if (!isPlainObject(layout)) {
      err('PROJECT_INVALID_TYPE', 'chatLayout', `Expected an object, got ${jsonType(layout)}.`);
    } else {
      for (const key of ['paddingTop', 'paddingBottom', 'paddingX', 'paddingLeft', 'paddingRight', 'animationDuration', 'compactSpacing', 'topFadeHeight']) {
        optional(layout, key, 'chatLayout', (value, q) => checkNumber(value, q, { min: 0 }));
      }
      for (const key of ['bubbleScale', 'bubbleLineHeight', 'avatarSize', 'speakerNameSize', 'timestampSize']) {
        optional(layout, key, 'chatLayout', (value, q) => checkNumber(value, q, { exclusiveMin: 0 }));
      }
      optional(layout, 'bubbleMaxWidthPercent', 'chatLayout', (value, q) =>
        checkNumber(value, q, { min: BUBBLE_MAX_WIDTH_PERCENT.min, max: BUBBLE_MAX_WIDTH_PERCENT.max }));
      optional(layout, 'maxVisibleBubbles', 'chatLayout', (value, q) => checkNumber(value, q, { integer: true, min: 1 }));
      optional(layout, 'trackCount', 'chatLayout', (value, q) => checkNumber(value, q, { integer: true, min: 1 }));
      optional(layout, 'timestampFontFamily', 'chatLayout', (value, q) => checkString(value, q));
      optional(layout, 'timestampColor', 'chatLayout', (value, q) => checkColor(value, q));
      optional(layout, 'animationStyle', 'chatLayout', (value, q) => checkEnum(value, q, ANIMATION_STYLES));
      for (const key of [
        'topFadeEnabled', 'showAvatar', 'showSpeakerName', 'showTimestamp', 'interruptionEnabled',
        'showMeta', 'compactMode', 'independentTracksEnabled',
      ]) {
        optional(layout, key, 'chatLayout', (value, q) => checkBoolean(value, q));
      }
    }
  }

  // ---- speakers ----
  const speakerKeys = new Set<string>();
  const speakersValue = required(parsed, 'speakers', '');
  if (speakersValue !== undefined) {
    if (!isPlainObject(speakersValue)) {
      err('PROJECT_INVALID_TYPE', 'speakers', `Expected an object mapping speaker ids to speaker configs, got ${jsonType(speakersValue)}.`);
    } else {
      for (const speakerId of Object.keys(speakersValue)) speakerKeys.add(speakerId);
      const hasNonAnnotationSpeaker = Object.values(speakersValue).some((speaker: any) => speaker?.type !== 'annotation');
      if (hasNonAnnotationSpeaker) speakerKeys.add('ANNOTATION');

      for (const [speakerId, speakerValue] of Object.entries(speakersValue)) {
        const p = `speakers.${speakerId}`;
        if (!isPlainObject(speakerValue)) {
          err('PROJECT_INVALID_TYPE', p, `Expected an object, got ${jsonType(speakerValue)}.`);
          continue;
        }
        optional(speakerValue, 'name', p, (value, q) => checkString(value, q));
        optional(speakerValue, 'avatar', p, (value, q) => checkString(value, q));
        checkLocalAsset(speakerValue.avatar, child(p, 'avatar'), `speaker "${speakerId}" avatar`, 'warning', 'PROJECT_MISSING_ASSET');
        optional(speakerValue, 'showAvatar', p, (value, q) => checkBoolean(value, q));
        optional(speakerValue, 'side', p, (value, q) => checkEnum(value, q, SIDE_VALUES));
        optional(speakerValue, 'type', p, (value, q) => checkEnum(value, q, SPEAKER_TYPES));
        optional(speakerValue, 'theme', p, (value, q) => checkEnum(value, q, SPEAKER_THEMES));
        optional(speakerValue, 'preset', p, (value, q) => checkString(value, q));
        optional(speakerValue, 'lockPreset', p, (value, q) => checkBoolean(value, q));
        if (has(speakerValue, 'style')) {
          const style = speakerValue.style;
          const sp = child(p, 'style');
          if (!isPlainObject(style)) {
            err('PROJECT_INVALID_TYPE', sp, `Expected an object, got ${jsonType(style)}.`);
          } else {
            for (const key of ['bgColor', 'textColor', 'nameColor', 'nameStrokeColor', 'borderColor', 'avatarBorderColor']) {
              optional(style, key, sp, (value, q) => checkColor(value, q));
            }
            const styleNumbers: Array<[string, { min?: number; max?: number; exclusiveMin?: number; integer?: boolean }]> = [
              ['nameStrokeWidth', { min: 0 }],
              ['borderRadius', { min: 0 }],
              ['opacity', { min: 0, max: 1 }],
              ['borderWidth', { min: 0 }],
              ['avatarBorderWidth', { min: 0 }],
              ['borderOpacity', { min: 0, max: 1 }],
              ['margin', { min: 0 }],
              ['paddingX', { min: 0 }],
              ['paddingY', { min: 0 }],
              ['annotationBorderRadius', { min: 0 }],
              ['shadowSize', { min: 0 }],
              ['fontSize', { exclusiveMin: 0 }],
              ['scale', { exclusiveMin: 0 }],
              ['maxWidth', { exclusiveMin: 0 }],
              ['trackIndex', { integer: true, min: 1 }],
              ['trackPaddingLeft', { min: 0 }],
              ['trackPaddingRight', { min: 0 }],
              ['annotationMarginX', {}],
            ];
            for (const [key, constraints] of styleNumbers) {
              optional(style, key, sp, (value, q) => checkNumber(value, q, constraints));
            }
            for (const key of ['fontFamily', 'fontWeight', 'nameFontFamily', 'nameFontWeight']) {
              optional(style, key, sp, (value, q) => checkString(value, q));
            }
            for (const key of ['annotationFollowGlobalPadding', 'bubbleShadow', 'textShadow']) {
              optional(style, key, sp, (value, q) => checkBoolean(value, q));
            }
            optional(style, 'annotationPosition', sp, (value, q) => checkEnum(value, q, ['top', 'bottom'] as const));
            optional(style, 'annotationAlign', sp, (value, q) => checkEnum(value, q, TEXT_ALIGNS));
            optional(style, 'annotationTextAlign', sp, (value, q) => checkEnum(value, q, TEXT_ALIGNS));
            optional(style, 'animationStyle', sp, (value, q) => checkEnum(value, q, ANIMATION_STYLES));
          }
        }
      }
    }
  }

  // ---- content ----
  const rawAssPath = typeof parsed.assPath === 'string' ? parsed.assPath.trim() : '';
  const contentIsMissing = !has(parsed, 'content');
  const contentIsEmptyArray = !contentIsMissing && Array.isArray(parsed.content) && parsed.content.length === 0;
  let cachedSubtitleFiles: string[] | null = null;
  const subtitleFilesInProjectDir = () => {
    if (cachedSubtitleFiles === null) cachedSubtitleFiles = findSubtitleFilesInDir(projectDir);
    return cachedSubtitleFiles;
  };
  const emptyContentSubtitleHint = (): { code: string; error: boolean; message: string } | null => {
    if (rawAssPath) {
      return {
        code: 'PROJECT_SUBTITLES_NOT_IMPORTED',
        error: true,
        message:
          `content[] is empty while assPath is set ("${rawAssPath}"). Import the subtitle with ` +
          '"pomchat import-subs <project.pomchat> <subtitle>", or create a project with "pomchat from-subs <subtitle>".',
      };
    }
    const files = subtitleFilesInProjectDir();
    if (files.length) {
      const listed = files.slice(0, 3).join(', ') + (files.length > 3 ? ', ...' : '');
      return {
        code: 'PROJECT_SUBTITLE_FILE_PRESENT',
        error: false,
        message:
          `content[] is empty; found subtitle file(s) in the project directory (${listed}). ` +
          'Import them with "pomchat import-subs <project.pomchat> <subtitle>" or use "pomchat from-subs <subtitle>".',
      };
    }
    return null;
  };
  const contentHint = contentIsMissing || contentIsEmptyArray ? emptyContentSubtitleHint() : null;

  let contentValue: unknown;
  if (contentIsMissing) {
    const base = 'Missing required field "content".';
    err('PROJECT_MISSING_FIELD', 'content', contentHint ? `${base} ${contentHint.message}` : base);
  } else {
    contentValue = parsed.content;
  }

  if (contentValue !== undefined) {
    if (!Array.isArray(contentValue)) {
      err('PROJECT_INVALID_TYPE', 'content', `Expected an array, got ${jsonType(contentValue)}.`);
    } else {
      if (contentValue.length === 0 && contentHint) {
        if (contentHint.error) err(contentHint.code, 'content', contentHint.message);
        else warn(contentHint.code, 'content', contentHint.message);
      }
      contentValue.forEach((item: unknown, index: number) => {
        const p = itemPath('content', index);
        if (!isPlainObject(item)) {
          err('PROJECT_INVALID_TYPE', p, `Expected an object, got ${jsonType(item)}.`);
          return;
        }
        const start = requiredNumber(item, 'start', p, { min: 0 });
        const end = requiredNumber(item, 'end', p, {});
        if (start !== undefined && end !== undefined && !(end > start)) {
          err('PROJECT_INVALID_RANGE', child(p, 'end'), `${child(p, 'end')} (${end}) must be greater than start (${start}).`);
        }
        const speaker = requiredString(item, 'speaker', p, { allowEmpty: false });
        if (speaker !== undefined && isPlainObject(speakersValue) && !speakerKeys.has(speaker)) {
          err('PROJECT_UNKNOWN_SPEAKER', child(p, 'speaker'), `Unknown speaker "${speaker}". Define it under "speakers" or use an existing speaker id.`);
        }
        const text = requiredString(item, 'text', p);
        if (text !== undefined) {
          const seenMarkdownImages = new Set<string>();
          for (const imageSource of extractMarkdownImageSources(text)) {
            if (seenMarkdownImages.has(imageSource)) continue;
            seenMarkdownImages.add(imageSource);
            checkLocalAsset(
              imageSource,
              child(p, 'text'),
              `content[${index}] markdown image`,
              'warning',
              'PROJECT_MISSING_ASSET',
            );
          }
        }
        optional(item, 'type', p, (value, q) => {
          if (typeof value !== 'string') {
            err('PROJECT_INVALID_TYPE', q, `Expected the string "text", got ${jsonType(value)}.`);
          } else if (value !== 'text') {
            err('PROJECT_INVALID_VALUE', q, `Invalid content type "${value}". Only "text" is supported.`);
          }
        });
        optional(item, 'visible', p, (value, q) => checkBoolean(value, q));
        optional(item, 'clearBubblesBefore', p, (value, q) => checkBoolean(value, q));
      });
    }
  }

  // ---- font presets (top-level + legacy ui.fontPresets) ----
  const validateFontPresetMap = (map: unknown, base: string) => {
    if (!isPlainObject(map)) {
      err('PROJECT_INVALID_TYPE', base, `Expected an object mapping preset ids to font presets, got ${jsonType(map)}.`);
      return;
    }
    for (const [key, preset] of Object.entries(map)) {
      const p = `${base}.${key}`;
      if (!isPlainObject(preset)) {
        err('PROJECT_INVALID_TYPE', p, `Expected an object, got ${jsonType(preset)}.`);
        continue;
      }
      optional(preset, 'id', p, (value, q) => checkString(value, q));
      optional(preset, 'name', p, (value, q) => checkString(value, q));
      optional(preset, 'family', p, (value, q) => checkString(value, q));
      optional(preset, 'weight', p, (value, q) => checkString(value, q));
      optional(preset, 'style', p, (value, q) => checkEnum(value, q, FONT_STYLES));
      const filePath = requiredString(preset, 'filePath', p, { allowEmpty: false });
      if (filePath !== undefined) {
        checkLocalAsset(filePath, child(p, 'filePath'), `font preset "${key}" file`, 'warning', 'PROJECT_MISSING_ASSET');
      }
    }
  };
  optional(parsed, 'fontPresets', '', (value, p) => validateFontPresetMap(value, p));
  if (has(parsed, 'ui')) {
    if (!isPlainObject(parsed.ui)) {
      err('PROJECT_INVALID_TYPE', 'ui', `Expected an object, got ${jsonType(parsed.ui)}.`);
    } else if (has(parsed.ui, 'fontPresets')) {
      validateFontPresetMap(parsed.ui.fontPresets, 'ui.fontPresets');
    }
  }

  // ---- summary ----
  const normalizedFps = typeof fpsValue === 'number' ? Math.max(1, Math.round(fpsValue)) : 60;
  let durationInFrames = 0;
  let durationSeconds = 0;
  if (rangeStart !== undefined && rangeEnd !== undefined && rangeEnd > rangeStart) {
    durationInFrames = computeDurationInFrames(rangeStart, rangeEnd, normalizedFps);
    durationSeconds = roundSeconds(durationInFrames / normalizedFps);
  }

  const rawSlides = isPlainObject(parsed.background) && Array.isArray(parsed.background.slides)
    ? parsed.background.slides
    : [];
  const layers = { total: rawSlides.length, image: 0, text: 0, audioViz: 0 };
  for (const slide of rawSlides) {
    const type = isPlainObject(slide) && slide.type === 'text' ? 'text' : isPlainObject(slide) && slide.type === 'audio-viz' ? 'audio-viz' : 'image';
    if (type === 'text') layers.text += 1;
    else if (type === 'audio-viz') layers.audioViz += 1;
    else layers.image += 1;
  }

  const summary: ValidationSummary = {
    errorCount: errors.length,
    warningCount: warnings.length,
    contentCount: Array.isArray(parsed.content) ? parsed.content.length : 0,
    speakerCount: isPlainObject(parsed.speakers) ? Object.keys(parsed.speakers).length : 0,
    slideCount: rawSlides.length,
    layers,
    durationInFrames,
    durationSeconds,
  };

  return { errors, warnings, summary };
};

const emptySummary = (errors: ValidationIssue[], warnings: ValidationIssue[]): ValidationSummary => ({
  errorCount: errors.length,
  warningCount: warnings.length,
  contentCount: 0,
  speakerCount: 0,
  slideCount: 0,
  layers: { total: 0, image: 0, text: 0, audioViz: 0 },
  durationInFrames: 0,
  durationSeconds: 0,
});

export const validateProjectFile = (projectFilePath: string): ValidationResult => {
  const absoluteProjectPath = path.resolve(projectFilePath);
  let document: RawProjectDocument;
  try {
    document = readProjectDocument(projectFilePath);
  } catch (error: any) {
    const code = typeof error?.code === 'string' ? error.code : 'PROJECT_ERROR';
    const errors: ValidationIssue[] = [{ code, path: '', message: error instanceof Error ? error.message : String(error) }];
    return {
      ok: false,
      command: 'validate',
      project: absoluteProjectPath,
      valid: false,
      errors,
      warnings: [],
      summary: emptySummary(errors, []),
    };
  }
  const { errors, warnings, summary } = validateProjectDocument(document.parsed, document.projectDir);
  const valid = errors.length === 0;
  return {
    ok: valid,
    command: 'validate',
    project: document.projectFilePath,
    valid,
    errors,
    warnings,
    summary,
  };
};
