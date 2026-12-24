// Headless bubble snapshot (long image) API.
//
// Mirrors desktop PomChat's BubbleSnapshotModal rules (src/components/BubbleSnapshotModal.tsx):
// selected subtitles (<=100) are laid out vertically as chat bubbles (avatars / names /
// timestamps / annotations / markdown), with background modes project|transparent|solid|
// custom-image, fit-width|tile sizing, blur/brightness, side padding, bubble width percent
// and export scale read from ui.bubbleSnapshot* (or per-call overrides).
//
// Rendering runs in the existing export worker (fork dist/worker.js) reusing its Remotion
// bundle cache, managed Chrome Headless Shell and renderStill; the worker measures the
// natural layout height with a tiny pass and renders the final PNG at exportSize.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isColorString, isPlainObject } from '../schema/constants';
import { getStyleField, type StyleField } from '../schema/style-catalog';
import {
  SNAPSHOT_MAX_OUTPUT_PIXELS,
  SNAPSHOT_MAX_OUTPUT_SIDE,
  SNAPSHOT_MAX_SUBTITLES,
  SNAPSHOT_STYLE_DEFAULTS,
  SNAPSHOT_VIDEO_EXT_RE,
  type SnapshotBackgroundMode,
  type SnapshotBackgroundSizing,
  type SnapshotStyle,
  type SnapshotTileAlign,
} from '../snapshot/types';
import { ExportCancelledError, runWorkerExport, type ProgressPayload } from './export.js';
import { getWorkerPath, replaceExportOutput } from './paths.js';
import { ProjectError, resolveProjectResourcePath, type LoadedProject } from './project.js';
import { prepareExportAvatars } from './remote-assets.js';

export interface SnapshotRange {
  start: number;
  end: number;
}

export interface SnapshotSelectOptions {
  /** Select subtitles overlapping this composition-time range [start, end). */
  range?: SnapshotRange | null;
  /** Maximum selected subtitles (default 100, max 100). */
  limit?: number;
  /** Skip subtitles whose speaker has type === "annotation". */
  excludeAnnotations?: boolean;
  onWarning?: (message: string) => void;
}

export interface SelectedSnapshotSubtitle {
  /** Index in the normalized content[] array. */
  index: number;
  start: number;
  end: number;
  speaker: string;
  isAnnotation: boolean;
  text: string;
}

export interface SnapshotRenderOptions extends SnapshotSelectOptions {
  outputPath: string;
  /** Override individual ui.bubbleSnapshot* style fields for this render (does not write the project). */
  style?: Partial<SnapshotStyle>;
  signal?: AbortSignal;
  onProgress?: (payload: ProgressPayload) => void;
}

export interface SnapshotRenderResult {
  success: true;
  outputPath: string;
  width: number;
  height: number;
  snapshotWidth: number;
  snapshotHeight: number;
  exportScale: number;
  contentWidth: number;
  canvasWidth: number;
  subtitleCount: number;
  subtitles: Array<{ index: number; start: number; end: number; speaker: string; isAnnotation: boolean }>;
  range: SnapshotRange | null;
  limit: number;
  style: SnapshotStyle;
  backgroundImageSrc: string;
  elapsedMs: number;
  workerElapsedMs: number;
  browserGl: string | null;
  message: string;
  warnings: string[];
}

const SNAPSHOT_FIELD_MAP: ReadonlyArray<{ key: keyof SnapshotStyle; catalogKey: string }> = [
  { key: 'backgroundMode', catalogKey: 'bubbleSnapshotBackgroundMode' },
  { key: 'backgroundColor', catalogKey: 'bubbleSnapshotBackgroundColor' },
  { key: 'customBackgroundImage', catalogKey: 'bubbleSnapshotCustomBackgroundImage' },
  { key: 'backgroundImageSizing', catalogKey: 'bubbleSnapshotBackgroundImageSizing' },
  { key: 'tileAlign', catalogKey: 'bubbleSnapshotTileAlign' },
  { key: 'backgroundBlur', catalogKey: 'bubbleSnapshotBackgroundBlur' },
  { key: 'backgroundBrightness', catalogKey: 'bubbleSnapshotBackgroundBrightness' },
  { key: 'sidePadding', catalogKey: 'bubbleSnapshotSidePadding' },
  { key: 'bubbleWidthPercent', catalogKey: 'bubbleSnapshotBubbleWidthPercent' },
  { key: 'exportScale', catalogKey: 'bubbleSnapshotExportScale' },
];

const snapshotStyleError = (catalogKey: string, message: string, value?: unknown): ProjectError => {
  const error = new ProjectError(`Invalid ui.${catalogKey}: ${message}`, 'SNAPSHOT_INVALID_STYLE') as ProjectError & {
    path?: string;
    value?: unknown;
  };
  error.path = `ui.${catalogKey}`;
  if (value !== undefined) error.value = value;
  return error;
};

const validateSnapshotFieldValue = (field: StyleField, value: unknown): void => {
  const catalogKey = field.key;
  switch (field.type) {
    case 'enum':
      if (typeof value !== 'string' || !(field.enum || []).includes(value)) {
        throw snapshotStyleError(catalogKey, `expected one of ${(field.enum || []).join(', ')}, got ${JSON.stringify(value)}.`, value);
      }
      return;
    case 'color':
      if (!isColorString(value)) {
        throw snapshotStyleError(catalogKey, `expected a CSS color string, got ${JSON.stringify(value)}.`, value);
      }
      return;
    case 'string':
      if (typeof value !== 'string') {
        throw snapshotStyleError(catalogKey, `expected a string, got ${JSON.stringify(value)}.`, value);
      }
      return;
    case 'number':
    case 'integer': {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw snapshotStyleError(catalogKey, `expected a finite number, got ${JSON.stringify(value)}.`, value);
      }
      if (field.min !== undefined && value < field.min) {
        throw snapshotStyleError(catalogKey, `must be >= ${field.min}, got ${value}.`, value);
      }
      if (field.max !== undefined && value > field.max) {
        throw snapshotStyleError(catalogKey, `must be <= ${field.max}, got ${value}.`, value);
      }
      if (field.type === 'integer' && !Number.isInteger(value)) {
        throw snapshotStyleError(catalogKey, `expected an integer, got ${value}.`, value);
      }
      return;
    }
    default:
      return;
  }
};

/**
 * Resolve snapshot style: defaults <- project ui.bubbleSnapshot* <- per-call overrides.
 * Invalid values raise SNAPSHOT_INVALID_STYLE with the exact ui.<field> path.
 */
export const resolveSnapshotStyle = (project: LoadedProject, overrides: Partial<SnapshotStyle> = {}): SnapshotStyle => {
  const rawUi = isPlainObject(project.config.ui) ? project.config.ui : {};
  const resolved: Record<string, unknown> = {};
  for (const { key, catalogKey } of SNAPSHOT_FIELD_MAP) {
    const field = getStyleField('snapshot', catalogKey);
    if (!field) {
      throw new Error(`Snapshot style catalog field missing: ${catalogKey}`);
    }
    const hasOverride = Object.prototype.hasOwnProperty.call(overrides, key) && (overrides as any)[key] !== undefined;
    let value: unknown;
    if (hasOverride) {
      value = (overrides as any)[key];
    } else if (Object.prototype.hasOwnProperty.call(rawUi, catalogKey) && rawUi[catalogKey] !== undefined) {
      value = rawUi[catalogKey];
    } else {
      value = SNAPSHOT_STYLE_DEFAULTS[key];
    }
    validateSnapshotFieldValue(field, value);
    resolved[key] = value;
  }
  return resolved as unknown as SnapshotStyle;
};

const normalizeLimit = (limit: number | undefined): number => {
  if (limit === undefined) return SNAPSHOT_MAX_SUBTITLES;
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > SNAPSHOT_MAX_SUBTITLES) {
    throw new ProjectError(
      `Invalid snapshot limit ${JSON.stringify(limit)}: expected an integer between 1 and ${SNAPSHOT_MAX_SUBTITLES}.`,
      'SNAPSHOT_INVALID_LIMIT',
    );
  }
  return limit;
};

const validateRange = (range: SnapshotRange | null | undefined): SnapshotRange | null => {
  if (range === null || range === undefined) return null;
  const { start, end } = range;
  if (typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || !(end > start)) {
    throw new ProjectError(
      `Invalid snapshot range: expected start >= 0 and end > start, got ${JSON.stringify(range)}.`,
      'SNAPSHOT_INVALID_RANGE',
    );
  }
  return { start, end };
};

/**
 * Select subtitles for a bubble snapshot: visible items with an existing speaker, optional
 * composition-time range overlap filter, optional annotation exclusion, capped by limit.
 */
export const selectSnapshotSubtitles = (project: LoadedProject, options: SnapshotSelectOptions = {}): SelectedSnapshotSubtitle[] => {
  const range = validateRange(options.range);
  const limit = normalizeLimit(options.limit);
  const speakers = isPlainObject(project.config.speakers) ? project.config.speakers : {};
  const content = Array.isArray(project.config.content) ? project.config.content : [];
  const selected: SelectedSnapshotSubtitle[] = [];

  content.forEach((item: any, index: number) => {
    if (!item || item.visible === false) return;
    const speakerId = typeof item.speaker === 'string' ? item.speaker : '';
    const speaker = speakerId ? (speakers as any)[speakerId] : undefined;
    if (!speaker) {
      options.onWarning?.(`subtitle #${index} skipped: unknown speaker "${speakerId}"`);
      return;
    }
    const isAnnotation = speaker.type === 'annotation';
    if (options.excludeAnnotations === true && isAnnotation) return;
    const start = Number(item.start);
    const end = Number(item.end);
    const safeStart = Number.isFinite(start) ? start : 0;
    const safeEnd = Number.isFinite(end) ? end : 0;
    if (range) {
      // Composition-time overlap: include subtitles that intersect [range.start, range.end).
      if (!(safeEnd > range.start && safeStart < range.end)) return;
    }
    selected.push({
      index,
      start: safeStart,
      end: safeEnd,
      speaker: speakerId,
      isAnnotation,
      text: typeof item.text === 'string' ? item.text : '',
    });
  });

  if (selected.length === 0) {
    const hint = range
      ? ` No visible subtitles overlap the range ${range.start}-${range.end}s.`
      : (content.length === 0 ? ' Project content[] is empty.' : ' No visible subtitles with a known speaker are available.');
    throw new ProjectError(`Nothing to render for bubble snapshot.${hint}`, 'SNAPSHOT_EMPTY');
  }
  if (selected.length > limit) {
    const message = limit === SNAPSHOT_MAX_SUBTITLES
      ? `Selected ${selected.length} subtitles exceeds the maximum of ${SNAPSHOT_MAX_SUBTITLES} for a bubble snapshot. Narrow the selection with --range.`
      : `Selected ${selected.length} subtitles exceeds --limit ${limit} (max ${SNAPSHOT_MAX_SUBTITLES}). Narrow the selection with --range or raise --limit.`;
    const error = new ProjectError(message, 'SNAPSHOT_TOO_MANY_SUBTITLES') as ProjectError & {
      selectedCount?: number;
      limit?: number;
      maxLimit?: number;
    };
    error.selectedCount = selected.length;
    error.limit = limit;
    error.maxLimit = SNAPSHOT_MAX_SUBTITLES;
    throw error;
  }
  return selected;
};

const isRemoteValue = (value: string) => /^(https?:\/\/|data:|blob:)/i.test(value);

const ensureOutputDirectory = (outputPath: string) => {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
};

const makeTempPng = (outputPath: string, marker: string) => {
  const baseName = path.basename(outputPath, path.extname(outputPath));
  return path.join(path.dirname(outputPath), `.${baseName}.${process.pid}.${Date.now()}.${marker}.png`);
};

const throwIfAborted = (signal?: AbortSignal) => {
  if (signal?.aborted) throw new ExportCancelledError();
};

/**
 * Render a bubble snapshot PNG.
 * Selection is by sub-project range/limit over normalized content[] (desktop selects rows
 * manually); annotations are included by default so the long image matches the video content
 * (pass excludeAnnotations: true to mirror desktop's non-annotation-only selector).
 */
export const renderSnapshot = async (project: LoadedProject, options: SnapshotRenderOptions): Promise<SnapshotRenderResult> => {
  const startedAt = Date.now();
  const signal = options.signal;
  if (!options.outputPath) {
    throw new ProjectError('Missing output path (-o <file.png>).', 'SNAPSHOT_INVALID_OUTPUT');
  }
  const outputPath = path.resolve(options.outputPath);
  if (path.extname(outputPath).toLowerCase() !== '.png') {
    throw new ProjectError(`Bubble snapshot output must be a .png file: ${options.outputPath}`, 'SNAPSHOT_INVALID_OUTPUT');
  }
  throwIfAborted(signal);

  const style = resolveSnapshotStyle(project, options.style || {});
  const limit = normalizeLimit(options.limit);
  const warnings = [...project.warnings];
  const warn = (message: string) => {
    warnings.push(message);
    options.onWarning?.(message);
  };
  const range = validateRange(options.range);
  const selected = selectSnapshotSubtitles(project, {
    range,
    limit,
    excludeAnnotations: options.excludeAnnotations,
    onWarning: warn,
  });

  // Chosen background image (desktop rules: video backgrounds are ignored; custom-image
  // uses ui.bubbleSnapshotCustomBackgroundImage resolved against the project directory).
  let backgroundImageSrc = '';
  if (style.backgroundMode === 'custom-image') {
    const customRaw = style.customBackgroundImage.trim();
    if (customRaw) {
      const resolved = resolveProjectResourcePath(project.projectDir, customRaw);
      if (!isRemoteValue(resolved) && !fs.existsSync(resolved)) {
        warn(`bubble snapshot custom background image not found: ${resolved}`);
      }
      backgroundImageSrc = resolved;
    }
  } else if (style.backgroundMode === 'project') {
    const projectImage = String(project.config.background?.image || '');
    if (projectImage && !SNAPSHOT_VIDEO_EXT_RE.test(projectImage)) {
      backgroundImageSrc = projectImage;
    }
  }

  // Dimensions (desktop BubbleSnapshotModal):
  //   contentWidth = max(240, canvasWidth - paddingLeft - paddingRight)
  //   snapshotWidth = contentWidth + sidePadding * 2 ; padding top/bottom 28px
  const canvasWidth = Number(project.config.dimensions?.width) > 0 ? Number(project.config.dimensions?.width) : 1920;
  const chatLayout: any = project.config.chatLayout || {};
  const paddingLeft = typeof chatLayout.paddingLeft === 'number' ? chatLayout.paddingLeft : (typeof chatLayout.paddingX === 'number' ? chatLayout.paddingX : 48);
  const paddingRight = typeof chatLayout.paddingRight === 'number' ? chatLayout.paddingRight : (typeof chatLayout.paddingX === 'number' ? chatLayout.paddingX : 48);
  const contentWidth = Math.max(240, canvasWidth - paddingLeft - paddingRight);
  const snapshotWidth = contentWidth + style.sidePadding * 2;
  const measureWidth = Math.max(1, Math.round(snapshotWidth));
  const predictedWidth = Math.max(1, Math.round(snapshotWidth * style.exportScale));
  if (measureWidth > SNAPSHOT_MAX_OUTPUT_SIDE || predictedWidth > SNAPSHOT_MAX_OUTPUT_SIDE) {
    throw new ProjectError(
      `Bubble snapshot width ${predictedWidth}px exceeds the maximum side length of ${SNAPSHOT_MAX_OUTPUT_SIDE}px. Reduce --scale, --side-padding or the project dimensions.`,
      'SNAPSHOT_TOO_LARGE',
    );
  }

  // Remote avatars are cached once (fallback: placeholder) just like video renders.
  const speakers = JSON.parse(JSON.stringify(project.config.speakers || {}));
  const controller = new AbortController();
  const relayAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', relayAbort, { once: true });
  }
  try {
    await prepareExportAvatars(speakers, controller.signal, warn);
  } finally {
    signal?.removeEventListener('abort', relayAbort);
  }
  throwIfAborted(signal);

  ensureOutputDirectory(outputPath);
  const temporaryOutputPath = makeTempPng(outputPath, `part-${Date.now()}`);
  const measureOutputPath = path.join(os.tmpdir(), `pomchat-snapshot-measure-${process.pid}-${Date.now()}.png`);
  const fallbackBackgroundColor = project.config.ui && (project.config.ui as any).isDarkMode === false ? '#f8fafc' : '#0f172a';

  const payload = {
    outputPath: temporaryOutputPath,
    measureOutputPath,
    snapshotWidth,
    exportScale: style.exportScale,
    contentWidth,
    subtitles: selected.map((item) => ({
      key: `sub-${item.index}`,
      start: item.start,
      end: item.end,
      speakerId: item.speaker,
      text: item.text,
    })),
    speakers,
    chatLayout,
    fontPresets: project.config.fontPresets || {},
    backgroundImageSrc,
    backgroundMode: style.backgroundMode as SnapshotBackgroundMode,
    backgroundColor: style.backgroundColor,
    backgroundImageSizing: style.backgroundImageSizing as SnapshotBackgroundSizing,
    tileAlign: style.tileAlign as SnapshotTileAlign,
    backgroundBlur: style.backgroundBlur,
    backgroundBrightness: style.backgroundBrightness,
    sidePadding: style.sidePadding,
    bubbleWidthPercent: style.bubbleWidthPercent,
    fallbackBackgroundColor,
  };

  try {
    throwIfAborted(signal);
    const workerPath = getWorkerPath();
    const result = await runWorkerExport(
      workerPath,
      { type: 'snapshot', payload },
      options.onProgress,
      { signal },
    );
    throwIfAborted(signal);
    replaceExportOutput(temporaryOutputPath, outputPath);
    return {
      success: true,
      outputPath,
      width: result.width as number,
      height: result.height as number,
      snapshotWidth: result.snapshotWidth as number,
      snapshotHeight: result.snapshotHeight as number,
      exportScale: style.exportScale,
      contentWidth: result.contentWidth as number,
      canvasWidth,
      subtitleCount: selected.length,
      subtitles: selected.map((item) => ({
        index: item.index,
        start: item.start,
        end: item.end,
        speaker: item.speaker,
        isAnnotation: item.isAnnotation,
      })),
      range,
      limit,
      style,
      backgroundImageSrc,
      elapsedMs: Date.now() - startedAt,
      workerElapsedMs: (result.elapsedMs as number) || 0,
      browserGl: (result.browserGl as string) || null,
      message: result.message as string,
      warnings,
    };
  } catch (error: any) {
    try { fs.rmSync(temporaryOutputPath, { force: true }); } catch { /* ignore */ }
    if (error?.code === 'EXPORT_CANCELLED' || error?.cancelled === true || signal?.aborted) {
      throw error instanceof ExportCancelledError ? error : new ExportCancelledError();
    }
    if (typeof error?.code === 'string' && error.code.startsWith('SNAPSHOT_')) {
      throw new ProjectError(error.message || 'Bubble snapshot render failed.', error.code);
    }
    throw error;
  } finally {
    try { fs.rmSync(measureOutputPath, { force: true }); } catch { /* ignore */ }
  }
};

export { SNAPSHOT_MAX_SUBTITLES, SNAPSHOT_MAX_OUTPUT_SIDE, SNAPSHOT_MAX_OUTPUT_PIXELS, SNAPSHOT_STYLE_DEFAULTS };
export type { SnapshotStyle, SnapshotBackgroundMode, SnapshotBackgroundSizing, SnapshotTileAlign };
