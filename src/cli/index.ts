import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { runDoctor } from '../core/doctor.js';
import { exportVideo, renderStill, type ProgressPayload } from '../core/export.js';
import { inspectProject, type ProjectInfo } from '../core/info.js';
import { initProject, type InitResult } from '../core/init.js';
import { computeDurationInFrames, loadProject, ProjectError, type ExportHardware, type ExportQuality } from '../core/project.js';
import { validateProjectFile, type ValidationResult } from '../core/validate.js';
import { readPackageVersion } from '../core/paths.js';
import { buildProjectSchema } from '../schema/project-schema.js';
import { detectSubtitleFormat } from './subtitles.js';
import {
  importSubtitles,
  projectFromSubtitles,
  type FromSubsResult,
  type ImportSubsResult,
} from './subtitle-commands.js';
import { CliUsageError } from './errors.js';
import { runStyleCli } from './style-commands.js';
import { exportAssFile, type ExportAssResult } from './ass-export.js';
import { runSnapshotCli, SNAPSHOT_HELP_TEXT } from './snapshot-commands.js';

const HELP_TEXT = `pomchat-cli ${readPackageVersion()} — headless renderer for PomChat projects (.pomchat)

Usage:
  pomchat init [<dir-or-file>] [--name <title>] [--audio <path>] [--force] [--json]
  pomchat import-subs <project.pomchat> <subtitle.ass|.srt|.lrc> [--replace] [--ass-styles] [--speaker <name>] [--offset <sec>] [--tail <sec>] [--json]
  pomchat from-subs <subtitle.ass|.srt|.lrc> [-o <dir-or-file>] [--audio <path>] [--title <name>] [--ass-styles] [--speaker <name>] [--offset <sec>] [--tail <sec>] [--force|--replace] [--json]
  pomchat export-ass <project.pomchat> -o <out.ass> [--range <start-end>] [--json]
  pomchat snapshot <project.pomchat> -o <output.png> [--range s-e] [--limit n] [--exclude-annotations] [--background-mode project|transparent|solid|custom-image] [--scale 0.5-3] [--json] [--help]
  pomchat validate <project.pomchat> [--json]
  pomchat info <project.pomchat> [--json]
  pomchat schema [--json] [--out <file>]
  pomchat style list [<project.pomchat>] [--domain <name>|all] [--speaker <id>] [--slide <index>] [--json]
  pomchat style get <project.pomchat> <path> [--effective] [--json]
  pomchat style set <project.pomchat> <path> <value> [--dry-run] [--json]
  pomchat style set-batch <project.pomchat> --json-patch '<json>' [--dry-run] [--json]
  pomchat style reset <project.pomchat> <path> [--json]
  pomchat style preset list|show <name>|apply <project.pomchat> <name> (--speaker <id> | --annotation) [--no-lock] [--with-layout] [--json]
  pomchat style preset save <project.pomchat> <name> (--speaker <id> | --annotation) [--json]
  pomchat style preset export <project.pomchat> -o <presets.json> [--json]
  pomchat style preset import <project.pomchat> <presets.json> [--json]
  pomchat doctor [--json] [--ensure-browser]
  pomchat render <project.pomchat> -o <output.mp4|.mov|.webm> [options]
  pomchat still  <project.pomchat> -o <output.png> [--time <seconds> | --frame <n>] [options]
  pomchat --version | --help

Options:
  -o, --output <file>     Output file (render / still / export-ass) or target project dir/file (from-subs)
  --time <seconds>        Time inside the rendered composition for "still" (default: 0)
  --frame <n>             Exact composition frame for "still" (integer >= 0, mutually exclusive with --time)
  --name <title>          init: project title (default: target file/directory name); from-subs alias for --title
  --title <title>         from-subs: project title (default: target file/directory name)
  --audio <path>          init / from-subs: copy an audio file into <project>/assets and set audioPath
  --force                 init / from-subs: overwrite an existing project file / audio asset
  --replace               import-subs: overwrite existing content[]; from-subs: alias for --force
  --ass-styles            import-subs / from-subs: map ASS [V4+ Styles] into speaker.style (ASS only)
  --speaker <name>        import-subs / from-subs: single speaker name (SRT/LRC) or ASS speaker override
  --offset <sec>          import-subs / from-subs: shift subtitle times in seconds (may be negative)
  --tail <sec>            import-subs / from-subs: LRC last cue duration in seconds (default 3)
  --out <file>            schema: write the JSON Schema to a file
  --limit <n>             snapshot: max selected subtitles 1-100 (default 100)
  --exclude-annotations   snapshot: skip annotation speakers
  --background-mode <m>   snapshot: project | transparent | solid | custom-image (default project)
  --background-color <c>  snapshot: solid background color (default #0F172A)
  --custom-background <p> snapshot: custom background image for custom-image mode
  --background-sizing <m> snapshot: fit-width | tile (default fit-width)
  --tile-align <a>        snapshot: left | center | right (default center)
  --background-blur <n>   snapshot: background image blur px 0-50 (default 8)
  --background-brightness <n> snapshot: background image brightness 0.1-2 (default 1)
  --side-padding <n>      snapshot: left/right padding px 0-160 (default 40)
  --bubble-width <n>      snapshot: bubble max width percent 30-95 (default 70)
  --scale <n>             snapshot: export scale 0.5-3 (default 1)
  --domain <name>         style list: speaker|style|layout|background|slide|font|snapshot|markdown|all
  --slide <index>         style list: filter to background.slides[index] (0-based)
  --effective             style get: put the effective (default-merged) value in value
  --dry-run               style set / set-batch: validate and report without writing
  --json-patch <json>     style set-batch: object of path->value or nested project patch
  --annotation            style preset apply/save: target speakers.ANNOTATION
  --no-lock               style preset apply: do not set lockPreset=true
  --with-layout           style preset apply: also apply the preset's suggested chatLayout values
  --range <start-end>     Override the project exportRange (render/still) or export only subtitles overlapping the range, rebased to 0 (export-ass)
  --quality <level>       fast | balance | high (overrides project exportQuality)
  --hardware <mode>       auto | gpu | cpu (overrides project exportHardware)
  --concurrency <n>       Remotion render concurrency (max = CPU count)
  --ensure-browser        doctor: download Chrome Headless Shell if missing
  --json                  Print a single JSON object to stdout (progress goes to stderr)
  -h, --help              Show this help
  -V, --version           Show version

Environment:
  POMCHAT_CACHE_DIR            Cache root for Remotion bundles / transcodes
  POMCHAT_BROWSER_EXECUTABLE   Use a specific Chrome/Chromium executable
  POMCHAT_FFMPEG / POMCHAT_FFPROBE  Use specific FFmpeg / FFprobe binaries
`;

const parseRange = (value: string): { start: number; end: number } => {
  const match = value.trim().match(/^(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)$/);
  if (!match) {
    throw new CliUsageError(`Invalid --range "${value}". Expected "<start>-<end>" in seconds, e.g. 1-3.5.`);
  }
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (!Number.isFinite(start) || !Number.isFinite(end) || !(end > start)) {
    throw new CliUsageError(`Invalid --range "${value}": end must be greater than start.`);
  }
  return { start, end };
};

const parseNumberOption = (name: string, value: string | undefined): number | undefined => {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (!trimmed) {
    throw new CliUsageError(`Invalid ${name} value "${value}". Expected a number.`);
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    throw new CliUsageError(`Invalid ${name} value "${value}". Expected a number.`);
  }
  return parsed;
};

const parseNonNegativeNumberOption = (name: string, value: string | undefined): number | undefined => {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (!trimmed) {
    throw new CliUsageError(`Invalid ${name} value "${value}". Expected seconds >= 0.`);
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new CliUsageError(`Invalid ${name} value "${value}". Expected seconds >= 0.`);
  }
  return parsed;
};

const parseIntegerOption = (name: string, value: string | undefined): number | undefined => {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  const parsed = Number(trimmed);
  if (!trimmed || !Number.isFinite(parsed) || parsed < 1 || !Number.isInteger(parsed)) {
    throw new CliUsageError(`Invalid ${name} value "${value}". Expected a positive integer.`);
  }
  return parsed;
};

const parseNonNegativeIntegerOption = (name: string, value: string | undefined): number | undefined => {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  const parsed = Number(trimmed);
  if (!trimmed || !Number.isFinite(parsed) || parsed < 0 || !Number.isInteger(parsed)) {
    throw new CliUsageError(`Invalid ${name} value "${value}". Expected an integer >= 0.`);
  }
  return parsed;
};

const parseFiniteNumberOption = (name: string, value: string | undefined): number | undefined => {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  const parsed = Number(trimmed);
  if (!trimmed || !Number.isFinite(parsed)) {
    throw new CliUsageError(`Invalid ${name} value "${value}". Expected a finite number.`);
  }
  return parsed;
};

const parsePositiveNumberOption = (name: string, value: string | undefined): number | undefined => {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  const parsed = Number(trimmed);
  if (!trimmed || !Number.isFinite(parsed) || parsed <= 0) {
    throw new CliUsageError(`Invalid ${name} value "${value}". Expected a number > 0.`);
  }
  return parsed;
};

const parseOptionalNonEmptyOption = (name: string, value: string | undefined): string | undefined => {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (!trimmed) {
    throw new CliUsageError(`${name} requires a non-empty value.`);
  }
  return trimmed;
};

const VALUE_OPTIONS = new Set([
  'output', 'time', 'range', 'quality', 'hardware', 'concurrency', 'frame', 'name', 'audio', 'out',
  'title', 'speaker', 'offset', 'tail', 'domain', 'slide', 'json-patch',
  'limit', 'background-mode', 'background-color', 'custom-background', 'background-sizing',
  'tile-align', 'background-blur', 'background-brightness', 'side-padding', 'bubble-width', 'scale',
]);

const SNAPSHOT_VALUE_OPTIONS = new Set([
  'output', 'range', 'limit', 'background-mode', 'background-color', 'custom-background',
  'background-sizing', 'tile-align', 'background-blur', 'background-brightness',
  'side-padding', 'bubble-width', 'scale',
]);

/**
 * Locate a leading `snapshot` subcommand token before generic parseArgs runs. Option values
 * belonging to snapshot are skipped so e.g. `--json snapshot project -o out.png` is detected,
 * while `validate snapshot --json` (a project file named "snapshot") is left to generic parsing.
 */
const findSnapshotCommandIndex = (argv: string[]): number => {
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--') {
      return argv[i + 1] === 'snapshot' ? i + 1 : -1;
    }
    if (token.startsWith('--')) {
      const name = token.slice(2).split('=')[0];
      if (!token.includes('=') && SNAPSHOT_VALUE_OPTIONS.has(name)) i += 1;
      continue;
    }
    if (token.startsWith('-') && token !== '-') {
      if (token === '-o') i += 1;
      continue;
    }
    return token === 'snapshot' ? i : -1;
  }
  return -1;
};

const NEGATIVE_POSITIONAL_PREFIX = '\u0001POMCHAT_NEG:';

/**
 * parseArgs treats a value that starts with "-" as another option ("Option '--time' argument is
 * ambiguous"). Join negative numeric values to the preceding string option so our own parsers can
 * report a clear CLI_USAGE error instead.
 */
const normalizeValueArguments = (argv: string[]): string[] => {
  const result: string[] = [];
  let afterDoubleDash = false;
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (afterDoubleDash) {
      result.push(token);
      continue;
    }
    if (token === '--') {
      afterDoubleDash = true;
      result.push(token);
      continue;
    }
    if (token.startsWith('--') && !token.includes('=')) {
      const name = token.slice(2);
      const next = argv[i + 1];
      if (VALUE_OPTIONS.has(name) && next !== undefined && (next === '' || /^-(?:\d|\.\d)/.test(next))) {
        result.push(`${token}=${next}`);
        i += 1;
        continue;
      }
    }
    if (token === '-o' && argv[i + 1] !== undefined && argv[i + 1] === '') {
      result.push('--output=');
      i += 1;
      continue;
    }
    // Standalone negative numbers are valid style values (e.g. rotation, offsetX); encode
    // them so Node's parseArgs does not treat "-30" as an unknown short option.
    if (/^-(?:\d|\.\d)/.test(token)) {
      result.push(`${NEGATIVE_POSITIONAL_PREFIX}${token}`);
      continue;
    }
    result.push(token);
  }
  return result;
};

/** Best-effort extraction of the subcommand for error envelopes (works even if argument parsing fails). */
const resolveCommandForError = (argv: string[]): string | null => {
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--') {
      return argv[i + 1] ?? null;
    }
    if (token.startsWith('--')) {
      const name = token.slice(2).split('=')[0];
      if (!token.includes('=') && VALUE_OPTIONS.has(name)) i += 1;
      continue;
    }
    if (token.startsWith('-') && token !== '-') {
      if (token === '-o') i += 1;
      continue;
    }
    return token;
  }
  return null;
};

const printProgressFactory = () => {
  let lastStage = '';
  let lastBucket = -1;
  return (payload: ProgressPayload) => {
    const progress = Math.max(0, Math.min(1, payload?.progress ?? 0));
    const stage = payload?.stage || 'Rendering';
    const bucket = Math.floor(progress * 20);
    if (stage === lastStage && bucket === lastBucket) return;
    if (stage === lastStage && bucket <= lastBucket && progress < 1) return;
    lastStage = stage;
    lastBucket = bucket;
    const percent = String(Math.round(progress * 100)).padStart(3, ' ');
    const eta = typeof payload.estimatedRemainingMs === 'number'
      ? ` (eta ${(payload.estimatedRemainingMs / 1000).toFixed(1)}s)`
      : '';
    process.stderr.write(`[${percent}%] ${stage}${eta}\n`);
  };
};

const printRenderSummary = (result: Awaited<ReturnType<typeof exportVideo>>) => {
  const diagnostics: any = result.renderDiagnostics || {};
  const outputMedia: any = diagnostics.outputMedia || {};
  const streams: any[] = Array.isArray(outputMedia.streams) ? outputMedia.streams : [];
  const videoStream = streams.find((stream) => stream.codecType === 'video');
  const audioStream = streams.find((stream) => stream.codecType === 'audio');
  const lines: string[] = [];
  lines.push(`Rendered: ${result.outputPath}`);
  if (videoStream) {
    const duration = typeof outputMedia.durationSeconds === 'number' ? outputMedia.durationSeconds.toFixed(3) : '?';
    lines.push(`Video: ${videoStream.codecName || 'unknown'}/${videoStream.pixelFormat || 'unknown'}, ${duration}s`);
  }
  if (audioStream) {
    lines.push(`Audio: ${audioStream.codecName || 'unknown'} (pipeline ${diagnostics.audioPipeline || 'unknown'}${diagnostics.audioMuxMode ? `, mux ${diagnostics.audioMuxMode}` : ''})`);
  } else {
    lines.push('Audio: none');
  }
  lines.push(result.message);
  for (const warning of result.warnings) {
    lines.push(`Warning: ${warning}`);
  }
  process.stdout.write(`${lines.join('\n')}\n`);
};

const printStillSummary = (result: Awaited<ReturnType<typeof renderStill>>) => {
  const lines: string[] = [];
  lines.push(`Rendered still: ${result.outputPath}`);
  lines.push(`Frame: ${result.frame} @ ${result.fps} fps (composition time ${result.compositionTimeSeconds.toFixed(3)}s), ${result.width}x${result.height}`);
  lines.push(result.message);
  for (const warning of result.warnings) {
    lines.push(`Warning: ${warning}`);
  }
  process.stdout.write(`${lines.join('\n')}\n`);
};

const printValidationIssues = (errors: Array<{ code: string; path: string; message: string }>, warnings: Array<{ code: string; path: string; message: string }>) => {
  const lines: string[] = [];
  for (const error of errors) {
    lines.push(`Error [${error.code}]${error.path ? ` ${error.path}` : ''}: ${error.message}`);
  }
  for (const warning of warnings) {
    lines.push(`Warning [${warning.code}]${warning.path ? ` ${warning.path}` : ''}: ${warning.message}`);
  }
  return lines;
};

const printValidateSummary = (report: ValidationResult) => {
  const { summary } = report;
  const lines: string[] = [];
  lines.push(`Project: ${report.project}`);
  lines.push(`Validation: ${report.valid ? 'OK' : 'FAILED'} (${summary.errorCount} error${summary.errorCount === 1 ? '' : 's'}, ${summary.warningCount} warning${summary.warningCount === 1 ? '' : 's'})`);
  lines.push(`Summary: ${summary.contentCount} content item${summary.contentCount === 1 ? '' : 's'}, ${summary.speakerCount} speaker${summary.speakerCount === 1 ? '' : 's'}, ${summary.slideCount} slide${summary.slideCount === 1 ? '' : 's'}, ${summary.durationInFrames} frames (${summary.durationSeconds}s)`);
  lines.push(...printValidationIssues(report.errors, report.warnings));
  process.stdout.write(`${lines.join('\n')}\n`);
};

const printInfoSummary = (info: ProjectInfo) => {
  const lines: string[] = [];
  const speakerList = info.speakers.list.map((speaker) => `${speaker.id}: ${speaker.name} (${speaker.type})`).join(', ');
  lines.push(`Project: ${info.project}`);
  lines.push(`Title: ${info.title}`);
  lines.push(`Video: ${info.width}x${info.height} @ ${info.fps} fps, ${info.durationInFrames} frames (${info.durationSeconds}s), range ${info.exportRange.start}-${info.exportRange.end}s`);
  lines.push(`Content: ${info.contentCount} item${info.contentCount === 1 ? '' : 's'}; speakers (${info.speakers.count}): ${speakerList || '(none)'}`);
  lines.push(`Slides (${info.layers.total}): image ${info.layers.image}, text ${info.layers.text}, audio-viz ${info.layers.audioViz}; background: ${info.background.type}${info.background.image ? ` (${info.background.image})` : ''}`);
  lines.push(`Audio: ${info.hasAudio ? info.audioPath : '(none)'}${info.hasAudioViz ? '; audio visualization: yes' : ''}`);
  lines.push(`Export: ${info.export.format} / ${info.export.quality} / ${info.export.hardware}${info.valid ? '' : '; INVALID project (see errors)'}`);
  lines.push(...printValidationIssues(info.errors, info.warnings));
  process.stdout.write(`${lines.join('\n')}\n`);
};

const printInitSummary = (result: InitResult) => {
  const lines: string[] = [];
  lines.push(`Created project: ${result.project}`);
  lines.push(`Title: ${result.title}`);
  if (result.audio) {
    lines.push(`Audio: ${result.audio.path}${result.audio.copied ? ` (copied from ${result.audio.source})` : ''}`);
  } else {
    lines.push('Audio: none');
  }
  lines.push(`Validation: ${result.valid ? 'OK' : 'FAILED'} (${result.summary.errorCount} error${result.summary.errorCount === 1 ? '' : 's'}, ${result.summary.warningCount} warning${result.summary.warningCount === 1 ? '' : 's'})`);
  lines.push(...printValidationIssues(result.errors, result.warnings));
  lines.push('Next steps:');
  result.nextSteps.forEach((step, index) => lines.push(`  ${index + 1}. ${step}`));
  process.stdout.write(`${lines.join('\n')}\n`);
};

const printImportSubsSummary = (result: ImportSubsResult) => {
  const lines: string[] = [];
  lines.push(`Imported ${result.imported} subtitle item${result.imported === 1 ? '' : 's'} from ${result.subtitle} (${result.format}) into ${result.project}`);
  lines.push(`Speakers: ${result.speakers.join(', ') || '(none)'}${result.speakersAdded.length ? `; added: ${result.speakersAdded.join(', ')}` : ''}`);
  if (result.stylesMapped !== undefined) {
    const mappings = (result.styleMappings ?? []).map((mapping) => `${mapping.speakerId}<-${mapping.styleName}${mapping.annotation ? ' (annotation)' : ''}`);
    lines.push(`ASS styles: ${result.stylesMapped} mapped (${mappings.join(', ') || 'none'})`);
  }
  lines.push(`Duration: ${result.durationSeconds}s${result.exportRange ? `; exportRange: ${result.exportRange.start}-${result.exportRange.end}s` : ''}${result.replaced ? '; replaced existing content' : ''}`);
  lines.push(`Validation: ${result.valid ? 'OK' : 'FAILED'} (${result.summary.errorCount} error${result.summary.errorCount === 1 ? '' : 's'}, ${result.summary.warningCount} warning${result.summary.warningCount === 1 ? '' : 's'})`);
  lines.push(...printValidationIssues(result.errors, result.warnings));
  process.stdout.write(`${lines.join('\n')}\n`);
};

const printFromSubsSummary = (result: FromSubsResult) => {
  const lines: string[] = [];
  lines.push(`Created project: ${result.projectPath}`);
  lines.push(`Title: ${result.title}; subtitle: ${result.subtitle} (${result.format})`);
  lines.push(`Imported: ${result.imported} item${result.imported === 1 ? '' : 's'}; duration ${result.durationSeconds}s; exportRange 0-${result.exportRange.end}s`);
  lines.push(`Speakers: ${result.speakers.join(', ') || '(none)'}`);
  if (result.stylesMapped !== undefined) {
    const mappings = (result.styleMappings ?? []).map((mapping) => `${mapping.speakerId}<-${mapping.styleName}${mapping.annotation ? ' (annotation)' : ''}`);
    lines.push(`ASS styles: ${result.stylesMapped} mapped (${mappings.join(', ') || 'none'})`);
  }
  if (result.audio) {
    lines.push(`Audio: ${result.audio.path}${result.audio.copied ? ` (copied from ${result.audio.source})` : ''}`);
  } else {
    lines.push('Audio: none');
  }
  lines.push(`Validation: ${result.valid ? 'OK' : 'FAILED'} (${result.summary.errorCount} error${result.summary.errorCount === 1 ? '' : 's'}, ${result.summary.warningCount} warning${result.summary.warningCount === 1 ? '' : 's'})`);
  lines.push(...printValidationIssues(result.errors, result.warnings));
  lines.push('Next steps:');
  result.nextSteps.forEach((step, index) => lines.push(`  ${index + 1}. ${step}`));
  process.stdout.write(`${lines.join('\n')}\n`);
};

const printExportAssSummary = (result: ExportAssResult) => {
  const lines: string[] = [];
  lines.push(`Exported ASS: ${result.outputPath}`);
  lines.push(`Title: ${result.title}; PlayRes: ${result.dimensions.width}x${result.dimensions.height}; ${result.styles} style${result.styles === 1 ? '' : 's'} (${result.styleNames.join(', ')})`);
  lines.push(`Events: ${result.events} (${result.dialogues} dialogue${result.dialogues === 1 ? '' : 's'}, ${result.comments} comment${result.comments === 1 ? '' : 's'})`);
  if (result.range) {
    lines.push(`Range: ${result.range.start}-${result.range.end}s (clipped and rebased to 0)`);
  }
  lines.push(`Bytes: ${result.bytes}`);
  lines.push(...printValidationIssues([], result.warnings));
  process.stdout.write(`${lines.join('\n')}\n`);
};

const printDoctorSummary = (report: ReturnType<typeof runDoctor>) => {
  const lines: string[] = [];
  lines.push(`pomchat-cli ${report.pomchatCli} (node ${report.node}, ${report.platform}/${report.arch})`);
  lines.push(`Package root: ${report.packageRoot}`);
  lines.push(`Cache dir:    ${report.cacheDir}`);
  lines.push(`Remotion:     ${report.remotion ?? 'missing'}  React: ${report.react ?? 'missing'}`);
  const ffmpeg = report.binaries.ffmpeg;
  const ffprobe = report.binaries.ffprobe;
  lines.push(`ffmpeg:       ${ffmpeg.path || '(not found)'} [${ffmpeg.source}]${ffmpeg.version ? ` — ${ffmpeg.version}` : ''}`);
  lines.push(`ffprobe:      ${ffprobe.path || '(not found)'} [${ffprobe.source}]${ffprobe.version ? ` — ${ffprobe.version}` : ''}`);
  const browser = report.browser;
  lines.push(`Browser:      ${browser.installed ? browser.path : '(not downloaded)'} [${browser.source}]${browser.version ? ` version ${browser.version}` : ''}`);
  for (const warning of report.warnings) {
    lines.push(`Warning: ${warning}`);
  }
  lines.push(report.ok ? 'Doctor: OK' : 'Doctor: FAILED');
  process.stdout.write(`${lines.join('\n')}\n`);
};

interface ParsedCli {
  values: {
    output?: string;
    json?: boolean;
    time?: string;
    range?: string;
    quality?: string;
    hardware?: string;
    concurrency?: string;
    'ensure-browser'?: boolean;
    frame?: string;
    name?: string;
    audio?: string;
    force?: boolean;
    replace?: boolean;
    'ass-styles'?: boolean;
    speaker?: string;
    offset?: string;
    tail?: string;
    title?: string;
    out?: string;
    domain?: string;
    slide?: string;
    effective?: boolean;
    'dry-run'?: boolean;
    'json-patch'?: string;
    annotation?: boolean;
    'no-lock'?: boolean;
    'with-layout'?: boolean;
    help?: boolean;
    version?: boolean;
  };
  positionals: string[];
}

const run = async (argv: string[]): Promise<number> => {
  const jsonHint = argv.includes('--json');
  let parsed: ParsedCli;
  try {
    parsed = parseArgs({
      args: normalizeValueArguments(argv),
      allowPositionals: true,
      strict: true,
      options: {
        output: { type: 'string', short: 'o' },
        json: { type: 'boolean', default: false },
        time: { type: 'string' },
        range: { type: 'string' },
        quality: { type: 'string' },
        hardware: { type: 'string' },
        concurrency: { type: 'string' },
        'ensure-browser': { type: 'boolean', default: false },
        frame: { type: 'string' },
        name: { type: 'string' },
        audio: { type: 'string' },
        force: { type: 'boolean', default: false },
        replace: { type: 'boolean', default: false },
        'ass-styles': { type: 'boolean', default: false },
        speaker: { type: 'string' },
        offset: { type: 'string' },
        tail: { type: 'string' },
        title: { type: 'string' },
        out: { type: 'string' },
        domain: { type: 'string' },
        slide: { type: 'string' },
        effective: { type: 'boolean', default: false },
        'dry-run': { type: 'boolean', default: false },
        'json-patch': { type: 'string' },
        annotation: { type: 'boolean', default: false },
        'no-lock': { type: 'boolean', default: false },
        'with-layout': { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', short: 'V', default: false },
      },
    }) as ParsedCli;
  } catch (error: any) {
    throw new CliUsageError(error?.message || 'Invalid arguments');
  }

  const { values, positionals } = parsed;
  const command = positionals[0];

  const assertAllowedOptions = (allowed: string[]) => {
    const provided: Record<string, unknown> = {
      output: values.output,
      time: values.time,
      range: values.range,
      quality: values.quality,
      hardware: values.hardware,
      concurrency: values.concurrency,
      'ensure-browser': values['ensure-browser'] ? true : undefined,
      frame: values.frame,
      name: values.name,
      audio: values.audio,
      force: values.force ? true : undefined,
      replace: values.replace ? true : undefined,
      'ass-styles': values['ass-styles'] ? true : undefined,
      speaker: values.speaker,
      offset: values.offset,
      tail: values.tail,
      title: values.title,
      out: values.out,
      domain: values.domain,
      slide: values.slide,
      effective: values.effective ? true : undefined,
      'dry-run': values['dry-run'] ? true : undefined,
      'json-patch': values['json-patch'],
      annotation: values.annotation ? true : undefined,
      'no-lock': values['no-lock'] ? true : undefined,
      'with-layout': values['with-layout'] ? true : undefined,
    };
    for (const [key, value] of Object.entries(provided)) {
      if (value !== undefined && !allowed.includes(key)) {
        throw new CliUsageError(`Option "--${key}" is not valid for "${command}".`);
      }
    }
  };

  if (values.version && command && command !== 'version') {
    throw new CliUsageError(`Option "--version" is only valid at the top level, not with "${command}".`);
  }
  if (values.version || command === 'version') {
    process.stdout.write(jsonHint ? `${JSON.stringify({ ok: true, version: readPackageVersion() })}\n` : `${readPackageVersion()}\n`);
    return 0;
  }
  if (values.help || !command || command === 'help') {
    if (jsonHint) {
      process.stdout.write(`${JSON.stringify({ ok: true, command: 'help', help: HELP_TEXT }, null, 2)}\n`);
    } else {
      process.stdout.write(HELP_TEXT);
    }
    return 0;
  }

  if (command === 'doctor') {
    if (positionals.length > 1) {
      throw new CliUsageError(`Unexpected argument "${positionals[1]}" for doctor.`);
    }
    assertAllowedOptions(['ensure-browser']);
    const report = runDoctor({ ensureBrowser: values['ensure-browser'] === true });
    if (values.json) {
      process.stdout.write(`${JSON.stringify({ command: 'doctor', ...report }, null, 2)}\n`);
    } else {
      printDoctorSummary(report);
    }
    return report.ok ? 0 : 1;
  }

  if (command === 'validate') {
    assertAllowedOptions([]);
    if (positionals.length !== 2) {
      throw new CliUsageError('Usage: pomchat validate <project.pomchat> [--json]');
    }
    const report = validateProjectFile(positionals[1]);
    if (values.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      printValidateSummary(report);
    }
    return report.valid ? 0 : 1;
  }

  if (command === 'info') {
    assertAllowedOptions([]);
    if (positionals.length !== 2) {
      throw new CliUsageError('Usage: pomchat info <project.pomchat> [--json]');
    }
    const info = inspectProject(positionals[1]);
    if (values.json) {
      process.stdout.write(`${JSON.stringify(info, null, 2)}\n`);
    } else {
      printInfoSummary(info);
    }
    return 0;
  }

  if (command === 'schema') {
    assertAllowedOptions(['out']);
    if (positionals.length !== 1) {
      throw new CliUsageError('Usage: pomchat schema [--json] [--out <file>]');
    }
    const schema = buildProjectSchema();
    let outPath: string | null = null;
    if (values.out !== undefined) {
      if (!values.out.trim()) {
        throw new CliUsageError('--out requires a file path.');
      }
      outPath = path.resolve(values.out);
      try {
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, `${JSON.stringify(schema, null, 2)}\n`, 'utf8');
      } catch (error: any) {
        throw new ProjectError(`Cannot write schema file: ${outPath} (${error?.code || error?.message || 'write error'})`, 'CLI_OUTPUT_WRITE_FAILED');
      }
    }
    if (values.json) {
      process.stdout.write(`${JSON.stringify({ ok: true, command: 'schema', schema }, null, 2)}\n`);
    } else if (outPath) {
      process.stdout.write(`Wrote project schema to ${outPath}\n`);
    } else {
      process.stdout.write(`${JSON.stringify(schema, null, 2)}\n`);
    }
    return 0;
  }

  if (command === 'style') {
    return runStyleCli(positionals, values);
  }

  if (command === 'init') {
    assertAllowedOptions(['name', 'audio', 'force']);
    if (positionals.length > 2) {
      throw new CliUsageError(`Unexpected argument "${positionals[2]}" for init.`);
    }
    const result = initProject({
      target: positionals[1],
      title: values.name,
      audio: values.audio,
      force: values.force === true,
    });
    if (values.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      printInitSummary(result);
    }
    return result.valid ? 0 : 1;
  }

  if (command === 'import-subs') {
    assertAllowedOptions(['replace', 'ass-styles', 'speaker', 'offset', 'tail']);
    if (positionals.length !== 3) {
      throw new CliUsageError('Usage: pomchat import-subs <project.pomchat> <subtitle.ass|.srt|.lrc> [--replace] [--ass-styles] [--speaker <name>] [--offset <sec>] [--tail <sec>] [--json]');
    }
    const projectArg = positionals[1];
    const subtitleArg = positionals[2];
    const format = detectSubtitleFormat(subtitleArg);
    if (!format) {
      throw new CliUsageError(`Unsupported subtitle extension for "${subtitleArg}". Expected .ass, .srt or .lrc.`);
    }
    if (values['ass-styles'] === true && format !== 'ass') {
      throw new CliUsageError(`--ass-styles is only valid for .ass subtitles (got "${subtitleArg}").`);
    }
    const speaker = parseOptionalNonEmptyOption('--speaker', values.speaker);
    const offset = parseFiniteNumberOption('--offset', values.offset);
    const tail = parsePositiveNumberOption('--tail', values.tail);
    const result = importSubtitles({
      projectPath: projectArg,
      subtitlePath: subtitleArg,
      replace: values.replace === true,
      assStyles: values['ass-styles'] === true,
      speaker,
      offset,
      tail,
    });
    if (values.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      printImportSubsSummary(result);
    }
    return 0;
  }

  if (command === 'from-subs') {
    assertAllowedOptions(['output', 'audio', 'title', 'name', 'ass-styles', 'speaker', 'offset', 'tail', 'force', 'replace']);
    if (positionals.length !== 2) {
      throw new CliUsageError('Usage: pomchat from-subs <subtitle.ass|.srt|.lrc> [-o <dir-or-file>] [--audio <path>] [--title <name>] [--ass-styles] [--speaker <name>] [--offset <sec>] [--tail <sec>] [--force|--replace] [--json]');
    }
    const subtitleArg = positionals[1];
    const format = detectSubtitleFormat(subtitleArg);
    if (!format) {
      throw new CliUsageError(`Unsupported subtitle extension for "${subtitleArg}". Expected .ass, .srt or .lrc.`);
    }
    if (values['ass-styles'] === true && format !== 'ass') {
      throw new CliUsageError(`--ass-styles is only valid for .ass subtitles (got "${subtitleArg}").`);
    }
    if (values.output !== undefined && !values.output.trim()) {
      throw new CliUsageError('-o/--output requires a non-empty path for "from-subs".');
    }
    if (values.audio !== undefined && !values.audio.trim()) {
      throw new CliUsageError('--audio requires a non-empty path.');
    }
    const titleInput = values.title !== undefined ? values.title : values.name;
    const title = parseOptionalNonEmptyOption('--title', titleInput);
    const speaker = parseOptionalNonEmptyOption('--speaker', values.speaker);
    const offset = parseFiniteNumberOption('--offset', values.offset);
    const tail = parsePositiveNumberOption('--tail', values.tail);
    const result = projectFromSubtitles({
      subtitlePath: subtitleArg,
      target: values.output,
      audio: values.audio,
      title,
      force: values.force === true || values.replace === true,
      assStyles: values['ass-styles'] === true,
      speaker,
      offset,
      tail,
    });
    if (values.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      printFromSubsSummary(result);
    }
    return result.valid ? 0 : 1;
  }

  if (command === 'export-ass') {
    assertAllowedOptions(['output', 'range']);
    if (positionals.length !== 2) {
      throw new CliUsageError('Usage: pomchat export-ass <project.pomchat> -o <out.ass> [--range <start-end>] [--json]');
    }
    if (!values.output || !values.output.trim()) {
      throw new CliUsageError('Missing -o/--output for "export-ass".');
    }
    const range = values.range !== undefined ? parseRange(values.range) : undefined;
    const result = exportAssFile({
      projectPath: positionals[1],
      outputPath: values.output,
      range,
    });
    if (values.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      printExportAssSummary(result);
    }
    return 0;
  }

  if (command === 'render' || command === 'still') {
    const expectsStill = command === 'still';
    assertAllowedOptions(expectsStill
      ? ['output', 'time', 'frame', 'range', 'quality', 'hardware', 'concurrency']
      : ['output', 'range', 'quality', 'hardware', 'concurrency']);
    if (positionals.length !== 2) {
      throw new CliUsageError(`Usage: pomchat ${command} <project.pomchat> -o <output>${expectsStill ? ' [--time <seconds> | --frame <n>]' : ''}`);
    }
    const projectArg = positionals[1];
    if (!values.output) {
      throw new CliUsageError(`Missing -o/--output for "${command}".`);
    }
    const requestedFrame = expectsStill ? parseNonNegativeIntegerOption('--frame', values.frame) : undefined;
    if (expectsStill && values.time !== undefined && requestedFrame !== undefined) {
      throw new CliUsageError('--time and --frame are mutually exclusive.');
    }
    const quality = values.quality as ExportQuality | undefined;
    if (quality !== undefined && !['fast', 'balance', 'high'].includes(quality)) {
      throw new CliUsageError(`Invalid --quality "${quality}". Expected fast, balance or high.`);
    }
    const hardware = values.hardware as ExportHardware | undefined;
    if (hardware !== undefined && !['auto', 'gpu', 'cpu'].includes(hardware)) {
      throw new CliUsageError(`Invalid --hardware "${hardware}". Expected auto, gpu or cpu.`);
    }
    const concurrency = parseIntegerOption('--concurrency', values.concurrency);
    const range = values.range !== undefined ? parseRange(values.range) : undefined;
    const timeOptionSeconds = expectsStill ? parseNonNegativeNumberOption('--time', values.time) : undefined;

    const onWarning = (message: string) => {
      if (!values.json) {
        process.stderr.write(`Warning: ${message}\n`);
      }
    };

    // SIGINT/SIGTERM cancel the active render through the core AbortSignal API. Repeated
    // signals are ignored (abort is idempotent); listeners are always removed on exit.
    const controller = new AbortController();
    let signalReceived = false;
    const onSignal = () => {
      if (signalReceived) return;
      signalReceived = true;
      controller.abort();
    };
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);
    try {
      const project = loadProject(projectArg, { range, onWarning });
      const onProgress = values.json ? undefined : printProgressFactory();

      if (expectsStill) {
        let timeSeconds = timeOptionSeconds ?? 0;
        if (requestedFrame !== undefined) {
          const durationInFrames = computeDurationInFrames(project.config.exportRange.start, project.config.exportRange.end, project.config.fps);
          if (requestedFrame >= durationInFrames) {
            throw new ProjectError(
              `--frame ${requestedFrame} is outside the rendered composition (0-${durationInFrames - 1}).`,
              'CLI_TIME_OUT_OF_RANGE',
            );
          }
          timeSeconds = requestedFrame / project.config.fps;
        }
        const result = await renderStill(project, {
          outputPath: values.output,
          timeSeconds,
          signal: controller.signal,
          onProgress,
          onWarning,
        });
        if (values.json) {
          const payload = {
            command: 'still',
            ok: true,
            project: project.projectFilePath,
            ...result,
            ...(requestedFrame !== undefined ? { requestedFrame } : {}),
          };
          process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
        } else {
          printStillSummary(result);
        }
        return 0;
      }

      const result = await exportVideo(project, {
        outputPath: values.output,
        quality,
        hardware,
        concurrency,
        signal: controller.signal,
        onProgress,
        onWarning,
      });
      if (values.json) {
        process.stdout.write(`${JSON.stringify({ command: 'render', ok: true, project: project.projectFilePath, ...result }, null, 2)}\n`);
      } else {
        printRenderSummary(result);
      }
      return 0;
    } finally {
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
    }
  }

  throw new CliUsageError(`Unknown command "${command}". Run "pomchat --help" for usage.`);
};

const main = async () => {
  const argv = process.argv.slice(2);
  const snapshotIndex = findSnapshotCommandIndex(argv);
  if (snapshotIndex >= 0) {
    const jsonMode = argv.includes('--json');
    const helpRequested = argv.includes('--help') || argv.includes('-h');
    if (jsonMode && helpRequested) {
      process.stdout.write(`${JSON.stringify({ ok: true, command: 'help', help: SNAPSHOT_HELP_TEXT }, null, 2)}\n`);
      process.exitCode = 0;
      return;
    }
    // runSnapshotCli strips one leading "snapshot" token; normalize the token to argv[0] so
    // --json placed before the subcommand still leaves exactly the project positional.
    const snapshotArgv = ['snapshot', ...argv.slice(0, snapshotIndex), ...argv.slice(snapshotIndex + 1)];
    process.exitCode = await runSnapshotCli(snapshotArgv);
    return;
  }
  const jsonMode = argv.includes('--json');
  const errorCommand = resolveCommandForError(argv);
  try {
    const exitCode = await run(argv);
    process.exitCode = exitCode;
  } catch (error: any) {
    const isCancelled = error?.code === 'EXPORT_CANCELLED' || error?.cancelled === true;
    const isUsage = error instanceof CliUsageError;
    const exitCode = isCancelled ? 130 : isUsage ? 2 : 1;
    let code: string;
    if (isCancelled) {
      code = 'EXPORT_CANCELLED';
    } else if (typeof error?.code === 'string' && error.code) {
      code = error.code;
    } else {
      code = isUsage ? 'CLI_USAGE' : 'RENDER_FAILED';
    }
    const message = isCancelled ? 'Export cancelled' : error instanceof Error ? error.message : String(error);
    if (jsonMode) {
      const errorPayload: Record<string, unknown> = { code, message };
      if (error?.path !== undefined) errorPayload.path = error.path;
      if (error?.didYouMean !== undefined) errorPayload.didYouMean = error.didYouMean;
      if (Array.isArray(error?.errors)) errorPayload.errors = error.errors;
      process.stdout.write(`${JSON.stringify({ ok: false, command: errorCommand, error: errorPayload }, null, 2)}\n`);
    } else {
      process.stderr.write(`pomchat: ${message}\n`);
      if (isUsage) {
        process.stderr.write('Run "pomchat --help" for usage.\n');
      }
    }
    process.exitCode = exitCode;
  }
};

void main();
