// Zero-dependency subtitle parsers for ASS/SSA, SRT and LRC.
// Produces composition content cues (seconds, cleaned text, speaker label) and structured warnings.
import fs from 'node:fs';
import path from 'node:path';
import { ProjectError } from '../core/project.js';
import { parseAssStyleDefinitions, type AssStyleDefinition } from './ass-styles.js';

export type SubtitleFormat = 'ass' | 'srt' | 'lrc';

export interface SubtitleWarning {
  code: string;
  path: string;
  message: string;
}

export interface SubtitleCue {
  start: number;
  end: number;
  /** Raw speaker label before project speaker mapping (never empty). */
  label: string;
  text: string;
  /** ASS only: the Dialogue Style column value (used by --ass-styles mapping). */
  assStyleName?: string;
}

export interface SubtitleParseOptions {
  /** Override every cue's speaker label (ASS ignores Name/Style; SRT/LRC single speaker name). */
  speaker?: string;
  /** Shift all cue times by this many seconds (may be negative; starts are clamped to 0). */
  offset?: number;
  /** LRC only: duration of the last cue in seconds (default 3). */
  tail?: number;
}

export interface ParsedSubtitle {
  format: SubtitleFormat;
  cues: SubtitleCue[];
  warnings: SubtitleWarning[];
  durationSeconds: number;
  /** ASS only: parsed [V4+ Styles]/[V4 Styles] definitions (empty when absent). */
  assStyles?: AssStyleDefinition[];
}

interface CueDraft {
  start: number;
  end: number;
  label: string;
  text: string;
  loc: string;
  assStyleName?: string;
}

const round3 = (value: number) => Math.round(value * 1000) / 1000;

const stripOverrideTags = (text: string) => text.replace(/\{[^}]*\}/g, '');

const cleanSharedText = (text: string) => stripOverrideTags(text)
  .replace(/\r\n?/g, '\n')
  .split('\n')
  .map((line) => line.replace(/\s+$/g, ''))
  .join('\n')
  .trim();

export const detectSubtitleFormat = (filePath: string): SubtitleFormat | null => {
  const extension = path.extname(filePath).toLowerCase();
  if (extension === '.ass') return 'ass';
  if (extension === '.srt') return 'srt';
  if (extension === '.lrc') return 'lrc';
  return null;
};

const parseAssTime = (input: string): number | null => {
  const match = input.trim().match(/^(\d+):(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  if (minutes >= 60 || seconds >= 60) return null;
  const fraction = match[4] ? Number(match[4].padEnd(3, '0').slice(0, 3)) / 1000 : 0;
  return round3(hours * 3600 + minutes * 60 + seconds + fraction);
};

const parseSrtTime = (input: string): number | null => {
  const match = input.trim().match(/^(\d{1,3}):(\d{1,2}):(\d{1,2})(?:[,.](\d{1,3}))?$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  if (minutes >= 60 || seconds >= 60) return null;
  const fraction = match[4] ? Number(match[4].padEnd(3, '0').slice(0, 3)) / 1000 : 0;
  return round3(hours * 3600 + minutes * 60 + seconds + fraction);
};

const chooseAssLabel = (rawName: string, rawStyle: string): string => {
  const name = rawName.trim();
  const unusableName = !name
    || /^default(?:\s+speaker)?$/i.test(name)
    || /^\d+$/.test(name);
  if (!unusableName) return name;
  const style = rawStyle.trim();
  return style || 'Speaker A';
};

const parseAss = (
  raw: string,
  filePath: string,
  warnings: SubtitleWarning[],
  options: SubtitleParseOptions,
): CueDraft[] => {
  const speakerOverride = options.speaker?.trim() || '';
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  let section = '';
  let sawEvents = false;
  let formatFields: string[] | null = null;
  const cues: CueDraft[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    const loc = `ass line ${index + 1}`;
    if (!line || line.startsWith(';')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      section = line.slice(1, -1).trim().toLowerCase();
      if (section === 'events') sawEvents = true;
      continue;
    }
    if (section !== 'events') continue;
    if (/^format\s*:/i.test(line)) {
      formatFields = line.slice(line.indexOf(':') + 1).split(',').map((part) => part.trim().toLowerCase());
      continue;
    }
    if (!/^dialogue\s*:/i.test(line)) continue;
    if (!formatFields) {
      warnings.push({
        code: 'SUBS_SKIPPED_INVALID_CUE',
        path: loc,
        message: 'Dialogue appears before an [Events] Format line; skipped.',
      });
      continue;
    }
    const startIndex = formatFields.indexOf('start');
    const endIndex = formatFields.indexOf('end');
    const textIndex = formatFields.indexOf('text');
    const styleIndex = formatFields.indexOf('style');
    const nameIndex = formatFields.indexOf('name');
    if (startIndex < 0 || endIndex < 0 || textIndex < 0) {
      throw new ProjectError(
        `Invalid ASS subtitle: [Events] Format must include Start, End and Text (${filePath}).`,
        'SUBS_INVALID_FORMAT',
      );
    }
    const payload = line.slice(line.indexOf(':') + 1);
    const values: string[] = [];
    let rest = payload;
    for (let field = 0; field < formatFields.length - 1; field += 1) {
      const comma = rest.indexOf(',');
      if (comma < 0) break;
      values.push(rest.slice(0, comma));
      rest = rest.slice(comma + 1);
    }
    values.push(rest);
    if (values.length !== formatFields.length) {
      warnings.push({
        code: 'SUBS_SKIPPED_INVALID_CUE',
        path: loc,
        message: `Dialogue has ${values.length} of ${formatFields.length} Format fields; skipped.`,
      });
      continue;
    }
    const start = parseAssTime(values[startIndex]);
    const end = parseAssTime(values[endIndex]);
    if (start === null || end === null) {
      warnings.push({
        code: 'SUBS_SKIPPED_INVALID_CUE',
        path: loc,
        message: `Invalid ASS timestamp on "${values[startIndex]}" --> "${values[endIndex]}"; skipped.`,
      });
      continue;
    }
    const rawText = values[textIndex]
      .replace(/\\N/g, '\n')
      .replace(/\\n/g, '\n')
      .replace(/\\h/g, ' ');
    const text = cleanSharedText(rawText);
    const styleName = styleIndex >= 0 ? values[styleIndex].trim() : '';
    const label = speakerOverride || chooseAssLabel(
      nameIndex >= 0 ? values[nameIndex] : '',
      styleName,
    );
    cues.push({ start, end, label, text, loc, assStyleName: styleName });
  }

  if (!sawEvents) {
    throw new ProjectError(
      `Invalid ASS subtitle: missing [Events] section (${filePath}). Expected a .ass/.ssa dialogue file.`,
      'SUBS_INVALID_FORMAT',
    );
  }
  if (!formatFields) {
    throw new ProjectError(
      `Invalid ASS subtitle: missing Format line in [Events] (${filePath}).`,
      'SUBS_INVALID_FORMAT',
    );
  }
  return cues;
};

const cleanSrtText = (text: string) => cleanSharedText(
  text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(?:i|b|u|s|font)(?:\s[^>]*)?>/gi, ''),
);

const parseSrt = (
  raw: string,
  filePath: string,
  warnings: SubtitleWarning[],
  options: SubtitleParseOptions,
): CueDraft[] => {
  const label = options.speaker?.trim() || 'Speaker A';
  const blocks = raw.replace(/\r\n?/g, '\n').split(/\n{2,}/);
  const cues: CueDraft[] = [];
  let sawArrow = false;
  let sawValidTiming = false;

  blocks.forEach((block, blockIndex) => {
    const lines = block.split('\n').map((line) => line.replace(/\s+$/g, ''));
    while (lines.length && !lines[0].trim()) lines.shift();
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    if (!lines.length) return;
    const loc = `srt block ${blockIndex + 1}`;
    const arrowIndex = lines.findIndex((line) => line.includes('-->'));
    if (arrowIndex < 0) {
      warnings.push({
        code: 'SUBS_SKIPPED_INVALID_CUE',
        path: loc,
        message: 'Block has no "-->" timing line; skipped.',
      });
      return;
    }
    sawArrow = true;
    const timing = lines[arrowIndex];
    const parts = timing.split('-->');
    if (parts.length < 2) {
      warnings.push({
        code: 'SUBS_SKIPPED_INVALID_CUE',
        path: loc,
        message: `Malformed SRT timing line "${timing.trim()}"; skipped.`,
      });
      return;
    }
    const start = parseSrtTime(parts[0]);
    const endToken = parts[1].trim().split(/\s+/)[0] || '';
    const end = parseSrtTime(endToken);
    if (start === null || end === null) {
      warnings.push({
        code: 'SUBS_SKIPPED_INVALID_CUE',
        path: loc,
        message: `Invalid SRT timestamp on "${timing.trim()}"; skipped.`,
      });
      return;
    }
    sawValidTiming = true;
    const text = cleanSrtText(lines.slice(arrowIndex + 1).join('\n'));
    cues.push({ start, end, label, text, loc });
  });

  if (!sawArrow) {
    throw new ProjectError(
      `Invalid SRT subtitle: no "--> " timing lines found (${filePath}).`,
      'SUBS_INVALID_FORMAT',
    );
  }
  if (!sawValidTiming) {
    throw new ProjectError(
      `Invalid SRT subtitle: no parseable "hh:mm:ss,mmm --> hh:mm:ss,mmm" timing lines (${filePath}).`,
      'SUBS_INVALID_FORMAT',
    );
  }
  return cues;
};

const cleanLrcText = (text: string) => cleanSharedText(
  text.replace(/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g, ''),
);

const parseLrc = (
  raw: string,
  filePath: string,
  warnings: SubtitleWarning[],
  options: SubtitleParseOptions,
): CueDraft[] => {
  const label = options.speaker?.trim() || 'Speaker A';
  const tail = options.tail ?? 3;
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  const timed: Array<{ start: number; text: string; loc: string; seq: number }> = [];
  let sawMetadata = false;
  let sawTimeTag = false;
  let sequence = 0;

  lines.forEach((rawLine, index) => {
    const line = rawLine.trim();
    const loc = `lrc line ${index + 1}`;
    if (!line) return;
    let rest = line;
    const starts: number[] = [];
    while (true) {
      const match = rest.match(/^\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]\s*/);
      if (!match) break;
      const minutes = Number(match[1]);
      const seconds = Number(match[2]);
      const fraction = match[3] ? Number(match[3].padEnd(3, '0').slice(0, 3)) / 1000 : 0;
      if (seconds >= 60) {
        warnings.push({
          code: 'SUBS_SKIPPED_INVALID_CUE',
          path: loc,
          message: `Invalid LRC time tag [${match[1]}:${match[2]}...]; tag skipped.`,
        });
      } else {
        starts.push(round3(minutes * 60 + seconds + fraction));
      }
      rest = rest.slice(match[0].length);
    }
    if (starts.length > 0) {
      sawTimeTag = true;
      const text = cleanLrcText(rest);
      for (const start of starts) {
        timed.push({ start, text, loc, seq: sequence });
        sequence += 1;
      }
      return;
    }
    if (/^(?:\[[a-zA-Z#][a-zA-Z0-9_-]*:[^\]]*\]\s*)+$/.test(line)) {
      sawMetadata = true;
      return;
    }
    warnings.push({
      code: 'SUBS_SKIPPED_INVALID_CUE',
      path: loc,
      message: 'Line has no leading [mm:ss.xx] time tag; skipped.',
    });
  });

  if (!sawTimeTag) {
    if (sawMetadata) {
      throw new ProjectError(`LRC subtitle has no timed lyric lines (${filePath}).`, 'SUBS_EMPTY');
    }
    throw new ProjectError(
      `Invalid LRC subtitle: no [mm:ss.xx] time tags found (${filePath}).`,
      'SUBS_INVALID_FORMAT',
    );
  }

  // The same start timestamp can appear on multiple lines (e.g. original + translation):
  // merge their texts with newlines and use unique start times as LRC interval boundaries.
  const sorted = [...timed].sort((a, b) => a.start - b.start || a.seq - b.seq);
  const groups = new Map<number, { texts: string[]; loc: string }>();
  for (const entry of sorted) {
    const existing = groups.get(entry.start);
    if (existing) {
      const trimmed = entry.text.trim();
      if (trimmed && !existing.texts.includes(trimmed)) existing.texts.push(trimmed);
    } else {
      groups.set(entry.start, { texts: entry.text.trim() ? [entry.text.trim()] : [], loc: entry.loc });
    }
  }
  const starts = [...groups.keys()].sort((a, b) => a - b);
  return starts.map((start, index) => {
    const group = groups.get(start)!;
    const end = index + 1 < starts.length ? starts[index + 1] : round3(start + tail);
    return {
      start,
      end,
      label,
      text: group.texts.join('\n'),
      loc: group.loc,
    };
  });
};

const finalizeCues = (
  format: SubtitleFormat,
  drafts: CueDraft[],
  options: SubtitleParseOptions,
  warnings: SubtitleWarning[],
  filePath: string,
): ParsedSubtitle => {
  const offset = options.offset ?? 0;
  const cues: SubtitleCue[] = [];
  for (const draft of drafts) {
    let start = round3(draft.start + offset);
    const end = round3(draft.end + offset);
    if (!(end > 0)) {
      warnings.push({
        code: 'SUBS_SKIPPED_INVALID_TIME',
        path: draft.loc,
        message: `Cue ends at ${end}s (<= 0) after offset; skipped.`,
      });
      continue;
    }
    if (start < 0) {
      warnings.push({
        code: 'SUBS_TIME_CLAMPED',
        path: draft.loc,
        message: `Cue start clamped from ${start}s to 0s after offset.`,
      });
      start = 0;
    }
    if (!(end > start)) {
      warnings.push({
        code: 'SUBS_SKIPPED_INVALID_TIME',
        path: draft.loc,
        message: `Cue end (${end}s) must be greater than start (${start}s); skipped.`,
      });
      continue;
    }
    const text = draft.text.trim();
    if (!text) {
      warnings.push({
        code: 'SUBS_SKIPPED_EMPTY_TEXT',
        path: draft.loc,
        message: 'Cue has no text after cleanup; skipped.',
      });
      continue;
    }
    cues.push({
      start,
      end,
      label: draft.label.trim() || 'Speaker A',
      text,
      ...(draft.assStyleName !== undefined ? { assStyleName: draft.assStyleName } : {}),
    });
  }
  if (!cues.length) {
    throw new ProjectError(`Subtitle file has no usable cues: ${filePath}`, 'SUBS_EMPTY');
  }
  cues.sort((a, b) => a.start - b.start || a.end - b.end);
  const durationSeconds = round3(cues.reduce((max, cue) => Math.max(max, cue.end), 0));
  return { format, cues, warnings, durationSeconds };
};

export const parseSubtitleFile = (subtitleFilePath: string, options: SubtitleParseOptions = {}): ParsedSubtitle => {
  const absolutePath = path.resolve(subtitleFilePath);
  const format = detectSubtitleFormat(absolutePath);
  if (!format) {
    throw new ProjectError(
      `Unsupported subtitle extension for "${absolutePath}". Expected .ass, .srt or .lrc.`,
      'SUBS_UNSUPPORTED_FORMAT',
    );
  }
  if (options.speaker !== undefined && !options.speaker.trim()) {
    throw new ProjectError('--speaker must be a non-empty string.', 'CLI_USAGE');
  }
  if (options.offset !== undefined && !Number.isFinite(options.offset)) {
    throw new ProjectError('--offset must be a finite number of seconds.', 'CLI_USAGE');
  }
  if (options.tail !== undefined && (!Number.isFinite(options.tail) || options.tail <= 0)) {
    throw new ProjectError('--tail must be a positive number of seconds.', 'CLI_USAGE');
  }
  let raw: string;
  try {
    raw = fs.readFileSync(absolutePath, 'utf8');
  } catch (error: any) {
    throw new ProjectError(
      `Cannot read subtitle file: ${absolutePath} (${error?.code || error?.message || 'read error'})`,
      'SUBS_NOT_FOUND',
    );
  }
  raw = raw.replace(/^\uFEFF/, '');
  if (!raw.trim()) {
    throw new ProjectError(`Subtitle file is empty: ${absolutePath}`, 'SUBS_EMPTY');
  }
  const warnings: SubtitleWarning[] = [];
  const drafts = format === 'ass'
    ? parseAss(raw, absolutePath, warnings, options)
    : format === 'srt'
      ? parseSrt(raw, absolutePath, warnings, options)
      : parseLrc(raw, absolutePath, warnings, options);
  const parsed = finalizeCues(format, drafts, options, warnings, absolutePath);
  if (format === 'ass') {
    parsed.assStyles = parseAssStyleDefinitions(raw);
  }
  return parsed;
};
