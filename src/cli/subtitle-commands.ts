// `pomchat import-subs` and `pomchat from-subs`: turn ASS/SRT/LRC subtitle files into
// composition content[] and (for from-subs) a complete, validated project.
import fs from 'node:fs';
import path from 'node:path';
import { getFfmpegProbeJson, resolveFfprobeBinary } from '../core/binaries.js';
import {
  assertProjectFileWritable,
  buildProjectTemplate,
  installAudioAsset,
  resolveInitTarget,
} from '../core/init.js';
import { ProjectError } from '../core/project.js';
import {
  readProjectDocument,
  validateProjectFile,
  type ValidationIssue,
  type ValidationSummary,
} from '../core/validate.js';
import { isPlainObject } from '../schema/constants.js';
import {
  findAssStyle,
  mapAssStyleToSpeakerStyle,
  requireAssStyles,
  type AssStyleDefinition,
} from './ass-styles.js';
import {
  parseSubtitleFile,
  type ParsedSubtitle,
  type SubtitleCue,
  type SubtitleFormat,
} from './subtitles.js';

export interface StyleMappingSummary {
  speakerId: string;
  speakerName: string;
  styleName: string;
  annotation: boolean;
  fields: string[];
}

export interface ImportSubsOptions {
  projectPath: string;
  subtitlePath: string;
  replace?: boolean;
  speaker?: string;
  offset?: number;
  tail?: number;
  assStyles?: boolean;
}

export interface ImportSubsResult {
  ok: true;
  command: 'import-subs';
  project: string;
  subtitle: string;
  format: SubtitleFormat;
  imported: number;
  speakers: string[];
  speakersAdded: string[];
  durationSeconds: number;
  replaced: boolean;
  exportRange: { start: number; end: number } | null;
  warnings: ValidationIssue[];
  valid: boolean;
  errors: ValidationIssue[];
  summary: ValidationSummary;
  /** Present only when --ass-styles was used. */
  stylesMapped?: number;
  styleMappings?: StyleMappingSummary[];
  assStylesParsed?: number;
}

export interface FromSubsOptions {
  subtitlePath: string;
  target?: string;
  audio?: string;
  title?: string;
  force?: boolean;
  speaker?: string;
  offset?: number;
  tail?: number;
  assStyles?: boolean;
}

export interface FromSubsResult {
  ok: true;
  command: 'from-subs';
  project: string;
  projectPath: string;
  title: string;
  subtitle: string;
  format: SubtitleFormat;
  audio: { path: string; source: string; copied: boolean } | null;
  created: string[];
  imported: number;
  speakers: string[];
  speakersAdded: string[];
  durationSeconds: number;
  exportRange: { start: number; end: number };
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  summary: ValidationSummary;
  nextSteps: string[];
  /** Present only when --ass-styles was used. */
  stylesMapped?: number;
  styleMappings?: StyleMappingSummary[];
  assStylesParsed?: number;
}

interface SpeakerAssignment {
  speakers: Record<string, any>;
  content: Array<{
    start: number;
    end: number;
    speaker: string;
    type: 'text';
    text: string;
    visible: true;
    clearBubblesBefore: false;
  }>;
  used: string[];
  added: string[];
  styleMappings: StyleMappingSummary[];
  warnings: ValidationIssue[];
}

const preferredStyleFromCounts = (counts: Map<string, number> | undefined): string | null => {
  if (!counts || counts.size === 0) return null;
  let bestName = '';
  let bestCount = -1;
  for (const [styleName, count] of counts.entries()) {
    if (count > bestCount) {
      bestName = styleName;
      bestCount = count;
    }
  }
  return bestName || null;
};

const allocateAnnotationId = (usedIds: Set<string>): string => {
  if (!usedIds.has('ANNOTATION')) return 'ANNOTATION';
  let index = 2;
  while (usedIds.has(`ANNOTATION_${index}`)) index += 1;
  return `ANNOTATION_${index}`;
};

const round3 = (value: number) => Math.round(value * 1000) / 1000;

/** Round up to millisecond precision without float noise (e.g. 2.4 + 0.2 -> 2.6). */
const ceilMs = (value: number) => Math.ceil(value * 1000 - 1e-6) / 1000;

const buildSpeakerAssignment = (
  cues: SubtitleCue[],
  existingSpeakers: Record<string, any>,
  options: { assStyles?: boolean; assStylesList?: AssStyleDefinition[] } = {},
): SpeakerAssignment => {
  const assStyles = options.assStyles === true;
  const assStylesList = options.assStylesList ?? [];
  const speakers: Record<string, any> = { ...existingSpeakers };
  const existingEntries = Object.entries(existingSpeakers).filter(([, value]) => isPlainObject(value));
  const existingIds = new Set(existingEntries.map(([id]) => id));
  const usedIds = new Set(Object.keys(existingSpeakers));
  const labelToId = new Map<string, string>();
  const used: string[] = [];
  const added: string[] = [];
  const styleMappings: StyleMappingSummary[] = [];
  const warnings: ValidationIssue[] = [];

  const labelStyleCounts = new Map<string, Map<string, number>>();
  if (assStyles) {
    for (const cue of cues) {
      if (cue.assStyleName === undefined) continue;
      const key = (cue.label.trim() || 'Speaker A').toLowerCase();
      const styleName = cue.assStyleName.trim() || 'Default';
      const counts = labelStyleCounts.get(key) ?? new Map<string, number>();
      counts.set(styleName, (counts.get(styleName) ?? 0) + 1);
      labelStyleCounts.set(key, counts);
    }
  }

  const findExisting = (label: string): string | null => {
    const trimmed = label.trim();
    const lower = trimmed.toLowerCase();
    const exactId = existingEntries.find(([id]) => id === trimmed);
    if (exactId) return exactId[0];
    const exactName = existingEntries.find(([, speaker]) => typeof speaker.name === 'string' && speaker.name.trim() === trimmed);
    if (exactName) return exactName[0];
    const looseName = existingEntries.find(([, speaker]) => typeof speaker.name === 'string' && speaker.name.trim().toLowerCase() === lower);
    if (looseName) return looseName[0];
    const looseId = existingEntries.find(([id]) => id.toLowerCase() === lower);
    return looseId ? looseId[0] : null;
  };

  const allocateId = (label: string): string => {
    const trimmed = label.trim() || 'Speaker A';
    if (/^[A-Za-z][A-Za-z0-9_-]{0,23}$/.test(trimmed) && !usedIds.has(trimmed)) return trimmed;
    const speakerMatch = trimmed.match(/^speaker\s+([A-Za-z0-9]+)$/i);
    if (speakerMatch) {
      const candidate = speakerMatch[1];
      if (candidate.length <= 24 && !usedIds.has(candidate)) return candidate;
    }
    let index = 1;
    while (usedIds.has(`S${index}`)) index += 1;
    return `S${index}`;
  };

  const content: SpeakerAssignment['content'] = [];
  for (const cue of cues) {
    const label = cue.label.trim() || 'Speaker A';
    const key = label.toLowerCase();
    let speakerId = labelToId.get(key);
    if (!speakerId) {
      const existing = findExisting(label);
      if (existing) {
        speakerId = existing;
      } else {
        const preferredStyle = preferredStyleFromCounts(labelStyleCounts.get(key));
        const annotation = assStyles
          && ((preferredStyle !== null && /注释/.test(preferredStyle)) || /注释/.test(label));
        if (annotation) {
          speakerId = allocateAnnotationId(usedIds);
          speakers[speakerId] = {
            name: label,
            side: 'center',
            type: 'annotation',
            showAvatar: false,
          };
        } else {
          speakerId = allocateId(label);
          const side = added.length % 2 === 0 ? 'left' : 'right';
          speakers[speakerId] = {
            name: label,
            side,
            type: 'speaker',
            showAvatar: true,
          };
        }
        usedIds.add(speakerId);
        added.push(speakerId);
      }
      labelToId.set(key, speakerId);
    }
    if (!used.includes(speakerId)) used.push(speakerId);
    content.push({
      start: cue.start,
      end: cue.end,
      speaker: speakerId,
      type: 'text',
      text: cue.text,
      visible: true,
      clearBubblesBefore: false,
    });
  }
  content.sort((a, b) => a.start - b.start || a.end - b.end);

  if (assStyles) {
    const speakerStyleCounts = new Map<string, Map<string, number>>();
    for (const cue of cues) {
      if (cue.assStyleName === undefined) continue;
      const key = (cue.label.trim() || 'Speaker A').toLowerCase();
      const speakerId = labelToId.get(key);
      if (!speakerId) continue;
      const styleName = cue.assStyleName.trim() || 'Default';
      const counts = speakerStyleCounts.get(speakerId) ?? new Map<string, number>();
      counts.set(styleName, (counts.get(styleName) ?? 0) + 1);
      speakerStyleCounts.set(speakerId, counts);
    }
    for (const speakerId of used) {
      const speaker = speakers[speakerId];
      if (!isPlainObject(speaker)) continue;
      const counts = speakerStyleCounts.get(speakerId);
      const preferredStyle = preferredStyleFromCounts(counts) ?? 'Default';
      const styleNamesUsed = counts ? [...counts.keys()] : [preferredStyle];
      if (styleNamesUsed.length > 1) {
        warnings.push({
          code: 'SUBS_MULTIPLE_ASS_STYLES',
          path: `speakers.${speakerId}`,
          message:
            `Speaker "${speaker.name ?? speakerId}" uses multiple ASS styles (${styleNamesUsed.join(', ')}); ` +
            `applied "${preferredStyle}" (most frequent).`,
        });
      }
      const styleDefinition = findAssStyle(assStylesList, preferredStyle);
      if (!styleDefinition) {
        warnings.push({
          code: 'SUBS_UNKNOWN_ASS_STYLE',
          path: `speakers.${speakerId}`,
          message: `ASS style "${preferredStyle}" is not defined in [V4+ Styles]; mapped fallback style defaults.`,
        });
      }
      const annotation = speaker.type === 'annotation'
        || /注释/.test(preferredStyle)
        || /注释/.test(String(speaker.name ?? ''));
      const mapped = mapAssStyleToSpeakerStyle(styleDefinition, annotation);
      if (existingIds.has(speakerId)) {
        const existingStyle = isPlainObject(speaker.style) ? speaker.style : {};
        speaker.style = { ...existingStyle, ...mapped };
        if (annotation) speaker.type = 'annotation';
      } else {
        speaker.style = { ...mapped };
        if (annotation) {
          speaker.type = 'annotation';
          speaker.side = 'center';
          speaker.showAvatar = false;
        }
      }
      styleMappings.push({
        speakerId,
        speakerName: typeof speaker.name === 'string' ? speaker.name : speakerId,
        styleName: preferredStyle,
        annotation,
        fields: Object.keys(mapped),
      });
    }
  }

  return { speakers, content, used, added, styleMappings, warnings };
};

const prepareAssStyles = (parsedSubtitle: ParsedSubtitle, subtitlePath: string, assStyles: boolean | undefined): AssStyleDefinition[] => {
  if (!assStyles) return [];
  if (parsedSubtitle.format !== 'ass') {
    throw new ProjectError('--ass-styles is only valid for .ass subtitles.', 'CLI_USAGE');
  }
  return requireAssStyles(parsedSubtitle.assStyles ?? [], path.resolve(subtitlePath));
};

const probeAudioDuration = (filePath: string): number | null => {
  try {
    const ffprobePath = resolveFfprobeBinary();
    const probe = getFfmpegProbeJson(ffprobePath, filePath);
    if (!probe) return null;
    const formatDuration = Number(probe.format?.duration);
    if (Number.isFinite(formatDuration) && formatDuration > 0) return formatDuration;
    const streams: any[] = Array.isArray(probe.streams) ? probe.streams : [];
    const positive = (list: any[]) => list
      .map((stream) => Number(stream?.duration))
      .filter((value) => Number.isFinite(value) && value > 0);
    const audioDurations = positive(streams.filter((stream) => stream?.codec_type === 'audio'));
    if (audioDurations.length) return Math.max(...audioDurations);
    const anyDurations = positive(streams);
    return anyDurations.length ? Math.max(...anyDurations) : null;
  } catch {
    return null;
  }
};

const writeProjectDocument = (projectFilePath: string, document: unknown): void => {
  fs.writeFileSync(projectFilePath, `${JSON.stringify(document, null, 2)}\n`, 'utf8');
};

export const importSubtitles = (options: ImportSubsOptions): ImportSubsResult => {
  const document = readProjectDocument(options.projectPath);
  const parsed = document.parsed;
  if (parsed.content !== undefined && !Array.isArray(parsed.content)) {
    throw new ProjectError('Project content must be an array before importing subtitles.', 'PROJECT_INVALID_TYPE');
  }
  if (parsed.speakers !== undefined && !isPlainObject(parsed.speakers)) {
    throw new ProjectError('Project speakers must be an object before importing subtitles.', 'PROJECT_INVALID_TYPE');
  }
  const existingContentCount = Array.isArray(parsed.content) ? parsed.content.length : 0;
  if (existingContentCount > 0 && options.replace !== true) {
    throw new ProjectError(
      `Project already has ${existingContentCount} content item${existingContentCount === 1 ? '' : 's'}: ${document.projectFilePath}. ` +
      'Pass --replace to overwrite content[].',
      'CLI_CONTENT_EXISTS',
    );
  }

  const parsedSubtitle: ParsedSubtitle = parseSubtitleFile(options.subtitlePath, {
    speaker: options.speaker,
    offset: options.offset,
    tail: options.tail,
  });
  const assStylesList = prepareAssStyles(parsedSubtitle, options.subtitlePath, options.assStyles);
  const assignment = buildSpeakerAssignment(parsedSubtitle.cues, parsed.speakers ?? {}, {
    assStyles: options.assStyles === true,
    assStylesList,
  });
  const updated = {
    ...parsed,
    speakers: assignment.speakers,
    content: assignment.content,
  };
  writeProjectDocument(document.projectFilePath, updated);
  const validation = validateProjectFile(document.projectFilePath);

  const warnings: ValidationIssue[] = [...parsedSubtitle.warnings, ...assignment.warnings];
  const rawRange = parsed.exportRange;
  const rangeEnd = isPlainObject(rawRange) ? Number(rawRange.end) : NaN;
  const exportRange = isPlainObject(rawRange) && Number.isFinite(Number(rawRange.start)) && Number.isFinite(rangeEnd)
    ? { start: Number(rawRange.start), end: rangeEnd }
    : null;
  if (exportRange && parsedSubtitle.durationSeconds > exportRange.end + 1e-9) {
    warnings.push({
      code: 'SUBS_CONTENT_BEYOND_EXPORT_RANGE',
      path: 'exportRange',
      message:
        `Imported content ends at ${parsedSubtitle.durationSeconds}s, beyond exportRange.end (${exportRange.end}s). ` +
        'Update exportRange or create a project with "pomchat from-subs <subtitle>".',
    });
  }
  warnings.push(...validation.warnings);

  return {
    ok: true,
    command: 'import-subs',
    project: document.projectFilePath,
    subtitle: path.resolve(options.subtitlePath),
    format: parsedSubtitle.format,
    imported: assignment.content.length,
    speakers: assignment.used,
    speakersAdded: assignment.added,
    durationSeconds: parsedSubtitle.durationSeconds,
    replaced: existingContentCount > 0,
    exportRange,
    warnings,
    valid: validation.valid,
    errors: validation.errors,
    summary: validation.summary,
    ...(options.assStyles === true ? {
      stylesMapped: assignment.styleMappings.length,
      styleMappings: assignment.styleMappings,
      assStylesParsed: assStylesList.length,
    } : {}),
  };
};

export const projectFromSubtitles = (options: FromSubsOptions): FromSubsResult => {
  if (options.title !== undefined && !options.title.trim()) {
    throw new ProjectError('--title must be a non-empty string.', 'CLI_INVALID_OPTION');
  }
  const parsedSubtitle = parseSubtitleFile(options.subtitlePath, {
    speaker: options.speaker,
    offset: options.offset,
    tail: options.tail,
  });
  const assStylesList = prepareAssStyles(parsedSubtitle, options.subtitlePath, options.assStyles);
  const { projectFilePath, projectDir, directoryMode } = resolveInitTarget(options.target);
  const defaultTitle = directoryMode
    ? path.basename(projectDir)
    : path.basename(projectFilePath, path.extname(projectFilePath));
  const title = options.title?.trim() || defaultTitle || 'PomChat Project';
  const force = options.force === true;

  assertProjectFileWritable(projectFilePath, force);

  const created: string[] = [];
  const assignment = buildSpeakerAssignment(parsedSubtitle.cues, {}, {
    assStyles: options.assStyles === true,
    assStylesList,
  });
  const warnings: ValidationIssue[] = [...parsedSubtitle.warnings, ...assignment.warnings];
  let installedAudio: ReturnType<typeof installAudioAsset> | null = null;
  let audioDuration: number | null = null;
  if (options.audio !== undefined) {
    installedAudio = installAudioAsset(projectDir, options.audio, force);
    if (installedAudio.createdPath) created.push(installedAudio.createdPath);
    audioDuration = probeAudioDuration(installedAudio.audio.source);
    if (audioDuration === null) {
      warnings.push({
        code: 'SUBS_AUDIO_DURATION_UNKNOWN',
        path: 'audioPath',
        message:
          `Could not probe audio duration for "${installedAudio.audio.source}"; ` +
          'exportRange.end uses the subtitle end + 0.2s.',
      });
    }
  }

  const subtitleEnd = parsedSubtitle.durationSeconds;
  const exportEnd = ceilMs(Math.max(subtitleEnd + 0.2, audioDuration ?? 0));
  const exportRange = { start: 0, end: exportEnd };
  const document = buildProjectTemplate({
    title,
    audioPath: installedAudio?.audioPath ?? '',
    exportRange,
  });
  document.subtitleFormat = parsedSubtitle.format;
  document.speakers = assignment.speakers;
  document.content = assignment.content;

  fs.mkdirSync(projectDir, { recursive: true });
  if (fs.existsSync(projectFilePath) && fs.statSync(projectFilePath).isDirectory()) {
    throw new ProjectError(`Cannot write project file: a directory exists at ${projectFilePath}.`, 'CLI_INVALID_OPTION');
  }
  writeProjectDocument(projectFilePath, document);
  created.unshift(projectFilePath);

  const validation = validateProjectFile(projectFilePath);
  warnings.push(...validation.warnings);
  const nextSteps = [
    installedAudio
      ? `Audio is copied to "${installedAudio.audioPath}". Replace it with --audio <path> (with --force) or edit "audioPath".`
      : 'No audio configured. Re-run from-subs with --audio <path> (with --force), or set "audioPath" in the project JSON.',
    `Edit the project file (speakers, background, exportRange): ${projectFilePath}`,
    `Validate: node bin/pomchat.mjs validate ${projectFilePath} --json`,
    `Inspect: node bin/pomchat.mjs info ${projectFilePath} --json`,
    `Preview a frame: node bin/pomchat.mjs still ${projectFilePath} -o .tmp/still.png --frame 30 --json`,
    `Render: node bin/pomchat.mjs render ${projectFilePath} -o out.mp4 --json`,
  ];

  return {
    ok: true,
    command: 'from-subs',
    project: projectFilePath,
    projectPath: projectFilePath,
    title,
    subtitle: path.resolve(options.subtitlePath),
    format: parsedSubtitle.format,
    audio: installedAudio ? installedAudio.audio : null,
    created,
    imported: assignment.content.length,
    speakers: assignment.used,
    speakersAdded: assignment.added,
    durationSeconds: parsedSubtitle.durationSeconds,
    exportRange,
    valid: validation.valid,
    errors: validation.errors,
    warnings,
    summary: validation.summary,
    nextSteps,
    ...(options.assStyles === true ? {
      stylesMapped: assignment.styleMappings.length,
      styleMappings: assignment.styleMappings,
      assStylesParsed: assStylesList.length,
    } : {}),
  };
};
