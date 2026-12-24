// Static validation of `.pomchat` projects.
// Never starts a browser, bundles Remotion, renders or touches the network: it only reads the
// JSON file and checks the local filesystem for referenced resources. All problems are collected
// in one pass (no early throw after a parseable JSON object is available).
import fs from 'node:fs';
import path from 'node:path';
import { computeDurationInFrames, ProjectError, resolveProjectResourcePath } from './project.js';
import {
  DIMENSION_MIN,
  EXPORT_FORMATS,
  EXPORT_HARDWARE_VALUES,
  EXPORT_QUALITIES,
  isColorString,
  isOneOf,
  isPlainObject,
} from '../schema/constants.js';
import {
  STYLE_FIELDS_BY_DOMAIN,
  deriveFontPresetFamily,
  nearestFieldKey,
  type StyleDomain,
  type StyleField,
} from '../schema/style-catalog.js';
import { BUILTIN_PRESET_NAMES } from '../schema/style-presets.js';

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
  // JSON.parse rejects a leading UTF-8 BOM; tolerate BOM-prefixed project files on every
  // read path (validate/info/style/still/render). style writes preserve the original BOM.
  const text = raw.replace(/^\uFEFF/, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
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

  // ---- catalog-driven style validation helpers ----
  const domainKeys = (domain: StyleDomain): Set<string> =>
    new Set(STYLE_FIELDS_BY_DOMAIN[domain].map((entry) => entry.key));

  const warnUnknownFields = (
    obj: Record<string, any>,
    domain: StyleDomain,
    base: string,
    allowed: readonly string[] = [],
  ) => {
    const known = domainKeys(domain);
    const extra = new Set(allowed);
    for (const key of Object.keys(obj)) {
      if (known.has(key) || extra.has(key)) continue;
      const suggestion = nearestFieldKey(domain, key);
      const issuePath = child(base, key);
      warn(
        'PROJECT_UNKNOWN_STYLE_FIELD',
        issuePath,
        `Unknown field "${key}"${base ? ` in ${base}` : ''}.${suggestion ? ` Did you mean "${suggestion}"?` : ''} This field is ignored by the renderer.`,
      );
    }
  };

  const validateCatalogValue = (entry: StyleField, value: unknown, issuePath: string) => {
    switch (entry.type) {
      case 'string':
        checkString(value, issuePath);
        return;
      case 'number':
      case 'integer':
        checkNumber(value, issuePath, {
          min: entry.min,
          max: entry.max,
          exclusiveMin: entry.exclusiveMin,
          integer: entry.type === 'integer',
        });
        return;
      case 'boolean':
        checkBoolean(value, issuePath);
        return;
      case 'color':
        checkColor(value, issuePath);
        return;
      case 'enum':
        checkEnum(value, issuePath, (entry.enum || []) as readonly string[]);
        return;
      case 'colorArray': {
        if (!Array.isArray(value)) {
          err('PROJECT_INVALID_TYPE', issuePath, `Expected an array of colors, got ${jsonType(value)}.`);
          return;
        }
        const minItems = entry.minItems ?? 0;
        const maxItems = entry.maxItems ?? Number.MAX_SAFE_INTEGER;
        if (value.length < minItems || value.length > maxItems) {
          err(
            'PROJECT_INVALID_VALUE',
            issuePath,
            `Expected ${minItems}-${maxItems} colors, got ${value.length}.`,
          );
        }
        value.forEach((colorValue, colorIndex) => checkColor(colorValue, itemPath(issuePath, colorIndex)));
        return;
      }
    }
  };

  const validateStyleFields = (
    obj: Record<string, any>,
    domain: StyleDomain,
    base: string,
    options: { skip?: ReadonlySet<string> } = {},
  ) => {
    for (const entry of STYLE_FIELDS_BY_DOMAIN[domain]) {
      if (options.skip?.has(entry.key)) continue;
      if (!has(obj, entry.key)) continue;
      validateCatalogValue(entry, obj[entry.key], child(base, entry.key));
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
    const typeEntry = STYLE_FIELDS_BY_DOMAIN.slide.find((entry) => entry.key === 'type')!;
    let type = 'image';
    if (has(slide, 'type')) {
      const checked = checkEnum(slide.type, child(p, 'type'), (typeEntry.enum || []) as readonly string[]);
      if (checked) type = checked;
    }
    const start = requiredNumber(slide, 'start', p, { min: 0 });
    const end = requiredNumber(slide, 'end', p, {});
    if (start !== undefined && end !== undefined && !(end > start)) {
      err('PROJECT_INVALID_RANGE', child(p, 'end'), `${child(p, 'end')} (${end}) must be greater than start (${start}).`);
    }

    validateStyleFields(slide, 'slide', p, { skip: new Set(['type', 'start', 'end']) });
    warnUnknownFields(slide, 'slide', p);

    // No-op / limited-scope warnings. fit/position are only reported for background-layer
    // image/default layers so existing upstream-style text/audio-viz/overlay examples keep
    // zero noise (style set still warns for every layer type).
    if ((type === 'image' || !has(slide, 'type')) && slide.layer !== 'overlay') {
      if (has(slide, 'fit')) {
        warn(
          'PROJECT_STYLE_FIELD_NO_EFFECT',
          child(p, 'fit'),
          'slides[].fit is not read by the renderer (desktop render does not use it either; only the preview selection box estimates it). Use intrinsicWidth/intrinsicHeight/scale instead.',
        );
      }
      if (has(slide, 'position')) {
        warn(
          'PROJECT_STYLE_FIELD_NO_EFFECT',
          child(p, 'position'),
          'slides[].position is not read by the renderer or desktop render; setting it has no effect.',
        );
      }
    }
    if (typeof slide.audioVizSmoothing === 'number' && Number.isInteger(slide.audioVizSmoothing) && slide.audioVizSmoothing > 0) {
      warn(
        'PROJECT_AUDIO_VIZ_SMOOTHING_SUSPECTED_MS',
        child(p, 'audioVizSmoothing'),
        'audioVizSmoothing is in seconds (range 0-0.18, default 0.04); desktop UI displays milliseconds (0-180ms). An integer > 0 looks like a millisecond value.',
      );
    }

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
      validateStyleFields(background, 'background', 'background');
      warnUnknownFields(background, 'background', 'background', ['slides']);
      checkLocalAsset(background.image, 'background.image', 'background image', 'warning', 'PROJECT_MISSING_ASSET');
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
      validateStyleFields(layout, 'layout', 'chatLayout');
      warnUnknownFields(layout, 'layout', 'chatLayout');
      if (layout.showMeta === false && layout.showSpeakerName !== false && layout.showTimestamp !== false) {
        warn(
          'PROJECT_STYLE_FIELD_NO_EFFECT',
          'chatLayout.showMeta',
          'showMeta is only a fallback when showSpeakerName/showTimestamp are missing; both default to true, so setting showMeta:false alone has no effect. Set showSpeakerName:false and/or showTimestamp:false instead.',
        );
      }
    }
  }

  // ---- speakers ----
  const knownPresetNames = new Set<string>([...BUILTIN_PRESET_NAMES]);
  if (isPlainObject(parsed.ui)) {
    for (const mapKey of ['presets', 'annotationPresets']) {
      if (isPlainObject(parsed.ui[mapKey])) {
        for (const name of Object.keys(parsed.ui[mapKey])) knownPresetNames.add(name);
      }
    }
  }
  const annotationOnlyStyleKeys = [
    'annotationBorderRadius', 'maxWidth', 'annotationPosition', 'annotationAlign',
    'annotationTextAlign', 'annotationMarginX', 'annotationFollowGlobalPadding', 'animationStyle',
  ] as const;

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
        validateStyleFields(speakerValue, 'speaker', p, { skip: new Set(['style']) });
        warnUnknownFields(speakerValue, 'speaker', p, ['style']);
        checkLocalAsset(speakerValue.avatar, child(p, 'avatar'), `speaker "${speakerId}" avatar`, 'warning', 'PROJECT_MISSING_ASSET');

        const isAnnotation = speakerValue.type === 'annotation';
        const presetName = typeof speakerValue.preset === 'string' ? speakerValue.preset.trim() : '';
        const presetKnown = Boolean(presetName && knownPresetNames.has(presetName));
        if (has(speakerValue, 'theme')) {
          warn(
            'PROJECT_STYLE_FIELD_NO_EFFECT',
            child(p, 'theme'),
            'speakers.<id>.theme is a legacy fallback field shadowed by DEFAULT_BUBBLE_STYLE; it has no rendering effect.',
          );
        }
        if (presetName && !presetKnown) {
          warn(
            'PROJECT_STYLE_FIELD_NO_EFFECT',
            child(p, 'preset'),
            `Preset "${presetName}" is not a built-in preset and not defined in ui.presets/ui.annotationPresets; rendering uses the concrete speaker style only. Apply a preset with "pomchat style preset apply".`,
          );
        }
        if (speakerValue.lockPreset === true && !presetKnown) {
          warn(
            'PROJECT_STYLE_FIELD_NO_EFFECT',
            child(p, 'lockPreset'),
            'lockPreset only locks desktop UI editing and does not affect rendering; no resolvable preset is referenced.',
          );
        }

        if (has(speakerValue, 'style')) {
          const style = speakerValue.style;
          const sp = child(p, 'style');
          if (!isPlainObject(style)) {
            err('PROJECT_INVALID_TYPE', sp, `Expected an object, got ${jsonType(style)}.`);
          } else {
            validateStyleFields(style, 'style', sp);
            warnUnknownFields(style, 'style', sp);
            if (has(style, 'scale')) {
              warn(
                'PROJECT_STYLE_FIELD_NO_EFFECT',
                child(sp, 'scale'),
                'speaker.style.scale is a reserved field that neither the renderer nor the desktop UI reads; setting it has no effect.',
              );
            }
            if (!isAnnotation) {
              for (const key of annotationOnlyStyleKeys) {
                if (!has(style, key)) continue;
                warn(
                  'PROJECT_STYLE_FIELD_LIMITED_SCOPE',
                  child(sp, key),
                  `speaker.style.${key} only affects annotation speakers (type="annotation"); normal speakers ignore it. Use chatLayout fields for normal bubbles (e.g. bubbleMaxWidthPercent / animationStyle / compactSpacing).`,
                );
              }
            } else if (speakerId !== 'ANNOTATION' && has(style, 'annotationFollowGlobalPadding')) {
              warn(
                'PROJECT_STYLE_FIELD_LIMITED_SCOPE',
                child(sp, 'annotationFollowGlobalPadding'),
                'annotationFollowGlobalPadding is only read from speakers.ANNOTATION; custom annotation speaker ids ignore it.',
              );
            }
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
      validateStyleFields(preset, 'font', p, { skip: new Set(['filePath']) });
      warnUnknownFields(preset, 'font', p);
      const filePath = requiredString(preset, 'filePath', p, { allowEmpty: false });
      if (filePath !== undefined) {
        checkLocalAsset(filePath, child(p, 'filePath'), `font preset "${key}" file`, 'warning', 'PROJECT_MISSING_ASSET');
      }
      const family = preset.family;
      if (family === undefined || (typeof family === 'string' && !family.trim())) {
        // Avoid stacking this on top of PROJECT_MISSING_ASSET for a missing local file:
        // only warn when the referenced font exists (or is remote) and family is actually missing.
        let fontAvailable = false;
        if (typeof preset.filePath === 'string' && preset.filePath.trim()) {
          const trimmed = preset.filePath.trim();
          if (isRemotePath(trimmed) || /^www\./i.test(trimmed)) {
            fontAvailable = true;
          } else {
            const resolved = resolveProjectResourcePath(projectDir, trimmed);
            fontAvailable = Boolean(resolved && fs.existsSync(resolved));
          }
        }
        if (fontAvailable) {
          const derived = deriveFontPresetFamily(key);
          warn(
            'PROJECT_FONT_FAMILY_MISSING',
            child(p, 'family'),
            `Font preset "${key}" is missing "family"; it will be loaded as "${derived}". Reference it from style.fontFamily as "${derived}", sans-serif.`,
          );
        }
      }
    }
  };

  const validatePresetCollection = (map: unknown, base: string) => {
    if (!isPlainObject(map)) {
      err('PROJECT_INVALID_TYPE', base, `Expected an object mapping preset names to preset payloads, got ${jsonType(map)}.`);
      return;
    }
    for (const [key, preset] of Object.entries(map)) {
      const p = `${base}.${key}`;
      if (!isPlainObject(preset)) {
        err('PROJECT_INVALID_TYPE', p, `Expected an object, got ${jsonType(preset)}.`);
        continue;
      }
      if (has(preset, 'style')) {
        if (!isPlainObject(preset.style)) {
          err('PROJECT_INVALID_TYPE', child(p, 'style'), `Expected an object, got ${jsonType(preset.style)}.`);
        } else {
          validateStyleFields(preset.style, 'style', child(p, 'style'));
          warnUnknownFields(preset.style, 'style', child(p, 'style'));
        }
        optional(preset, 'avatar', p, (value, q) => checkString(value, q));
        optional(preset, 'side', p, (value, q) => checkEnum(value, q, ['left', 'right', 'center'] as const));
        optional(preset, 'name', p, (value, q) => checkString(value, q));
      } else {
        // Desktop normalizePresetPayload accepts a bare style object.
        validateStyleFields(preset, 'style', p);
        warnUnknownFields(preset, 'style', p);
      }
    }
  };

  const UI_ONLY_KEYS = [
    'isDarkMode', 'themeColor', 'secondaryThemeColor', 'autoSaveProject', 'projectAssetsCacheEnabled',
    'proxy', 'settingsPosition', 'uiFontScale', 'audioVolume', 'waveformZoomLevel',
    'exportFilenameEditorMode', 'exportPreferences', 'subtitlePanelCompactMode', 'recentProject', 'recentProjects',
    'playbackPositions',
  ];

  optional(parsed, 'fontPresets', '', (value, p) => validateFontPresetMap(value, p));
  if (has(parsed, 'ui')) {
    if (!isPlainObject(parsed.ui)) {
      err('PROJECT_INVALID_TYPE', 'ui', `Expected an object, got ${jsonType(parsed.ui)}.`);
    } else {
      if (has(parsed.ui, 'fontPresets')) {
        validateFontPresetMap(parsed.ui.fontPresets, 'ui.fontPresets');
      }
      if (has(parsed.ui, 'presets')) {
        validatePresetCollection(parsed.ui.presets, 'ui.presets');
      }
      if (has(parsed.ui, 'annotationPresets')) {
        validatePresetCollection(parsed.ui.annotationPresets, 'ui.annotationPresets');
      }
      // ui.bubbleSnapshot* — headless bubble snapshot (long image) style fields.
      validateStyleFields(parsed.ui, 'snapshot', 'ui');
      const snapshotKeys = domainKeys('snapshot');
      for (const key of Object.keys(parsed.ui)) {
        if (!key.startsWith('bubbleSnapshot') || snapshotKeys.has(key)) continue;
        const suggestion = nearestFieldKey('snapshot', key);
        warn(
          'PROJECT_UNKNOWN_STYLE_FIELD',
          `ui.${key}`,
          `Unknown field "${key}" in ui.${suggestion ? ` Did you mean "${suggestion}"?` : ''} This field is ignored by the bubble snapshot renderer.`,
        );
      }
      if (has(parsed.ui, 'bubbleSnapshotCustomBackgroundImage')) {
        checkLocalAsset(parsed.ui.bubbleSnapshotCustomBackgroundImage, 'ui.bubbleSnapshotCustomBackgroundImage', 'bubble snapshot custom background image', 'warning', 'PROJECT_MISSING_ASSET');
      }
      for (const key of UI_ONLY_KEYS) {
        if (!has(parsed.ui, key)) continue;
        warn(
          'PROJECT_UI_ONLY_FIELD',
          `ui.${key}`,
          `ui.${key} is a desktop UI-only / local preference field and does not affect video rendering (and is normally stripped when the desktop saves a .pomchat).`,
        );
      }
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
