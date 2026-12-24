// CLI handler for `pomchat snapshot <project.pomchat> -o <out.png> ...`.
// Self-contained (argument parsing, output, exit code) so src/cli/index.ts can register it
// with a single early dispatch before the generic parseArgs:
//
//   import { runSnapshotCli } from './snapshot-commands.js';
//   ...
//   const rawArgv = process.argv.slice(2);
//   const firstPositional = rawArgv.find((arg) => !arg.startsWith('-'));
//   if (firstPositional === 'snapshot') {
//     process.exitCode = await runSnapshotCli(rawArgv);
//     return;
//   }
//
// It also accepts argv without the leading "snapshot" token (for tests).
import { parseArgs } from 'node:util';
import { CliUsageError } from './errors.js';
import { loadProject } from '../core/project.js';
import { renderSnapshot, type SnapshotRange, type SnapshotRenderResult } from '../core/snapshot.js';
import type { SnapshotStyle } from '../snapshot/types.js';
import type { ProgressPayload } from '../core/export.js';

export const SNAPSHOT_HELP_TEXT = `pomchat snapshot <project.pomchat> -o <output.png> [options]

Render selected subtitle bubbles as one vertical long image (PNG).

Options:
  -o, --output <file.png>          Output PNG file (required; parent directories are created)
  --range <start-end>              Only include subtitles overlapping this time range (seconds)
  --limit <n>                      Max selected subtitles (1-${100}, default 100; more than 100 is an error)
  --exclude-annotations            Skip annotation speakers (type="annotation")
  --background-mode <mode>         project | transparent | solid | custom-image (default: project)
  --background-color <css>         Solid background color (default: #0F172A)
  --custom-background <path|url>   Custom background image for custom-image mode
  --background-sizing <mode>       fit-width | tile (default: fit-width)
  --tile-align <align>             left | center | right (default: center)
  --background-blur <0-50>         Background image blur in px (default: 8)
  --background-brightness <0.1-2>  Background image brightness (default: 1)
  --side-padding <0-160>           Left/right padding in px (default: 40)
  --bubble-width <30-95>           Bubble max width percent (default: 70)
  --scale <0.5-3>                  Export scale (default: 1)
  --json                           Print a single JSON object to stdout
  -h, --help                       Show this help

Without CLI overrides, snapshot style comes from the project's ui.bubbleSnapshot* fields
(defaults apply when missing; write them with "pomchat style set <project> ui.bubbleSnapshot...").
`;

export interface SnapshotCliIo {
  stdout?: { write: (text: string) => unknown };
  stderr?: { write: (text: string) => unknown };
}

type SnapshotCliValues = {
  output?: string;
  json?: boolean;
  range?: string;
  limit?: string;
  'exclude-annotations'?: boolean;
  'background-mode'?: string;
  'background-color'?: string;
  'custom-background'?: string;
  'background-sizing'?: string;
  'tile-align'?: string;
  'background-blur'?: string;
  'background-brightness'?: string;
  'side-padding'?: string;
  'bubble-width'?: string;
  scale?: string;
  help?: boolean;
};

const parseRangeOption = (value: string | undefined): SnapshotRange | undefined => {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  const match = trimmed.match(/^(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)$/);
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
  if (!trimmed) throw new CliUsageError(`Invalid ${name} value "${value}". Expected a number.`);
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) throw new CliUsageError(`Invalid ${name} value "${value}". Expected a number.`);
  return parsed;
};

const parseLimitOption = (value: string | undefined): number | undefined => {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new CliUsageError(`Invalid --limit "${value}". Expected an integer between 1 and 100.`);
  }
  return Number(trimmed);
};

const buildStyleOverrides = (values: SnapshotCliValues): Partial<SnapshotStyle> => {
  const overrides: Partial<SnapshotStyle> = {};
  if (values['background-mode'] !== undefined) overrides.backgroundMode = values['background-mode'] as any;
  if (values['background-color'] !== undefined) overrides.backgroundColor = values['background-color'];
  if (values['custom-background'] !== undefined) overrides.customBackgroundImage = values['custom-background'];
  if (values['background-sizing'] !== undefined) overrides.backgroundImageSizing = values['background-sizing'] as any;
  if (values['tile-align'] !== undefined) overrides.tileAlign = values['tile-align'] as any;
  const blur = parseNumberOption('--background-blur', values['background-blur']);
  if (blur !== undefined) overrides.backgroundBlur = blur;
  const brightness = parseNumberOption('--background-brightness', values['background-brightness']);
  if (brightness !== undefined) overrides.backgroundBrightness = brightness;
  const sidePadding = parseNumberOption('--side-padding', values['side-padding']);
  if (sidePadding !== undefined) overrides.sidePadding = sidePadding;
  const bubbleWidth = parseNumberOption('--bubble-width', values['bubble-width']);
  if (bubbleWidth !== undefined) overrides.bubbleWidthPercent = bubbleWidth;
  const scale = parseNumberOption('--scale', values.scale);
  if (scale !== undefined) overrides.exportScale = scale;
  return overrides;
};

const makeProgressPrinter = (stderr: { write: (text: string) => unknown }) => {
  let lastStage = '';
  let lastBucket = -1;
  return (payload: ProgressPayload) => {
    const progress = Math.max(0, Math.min(1, payload?.progress ?? 0));
    const stage = payload?.stage || 'Rendering';
    const bucket = Math.floor(progress * 20);
    if (stage === lastStage && bucket <= lastBucket && progress < 1) return;
    lastStage = stage;
    lastBucket = bucket;
    const percent = String(Math.round(progress * 100)).padStart(3, ' ');
    stderr.write(`[${percent}%] ${stage}\n`);
  };
};

const formatHumanSummary = (result: SnapshotRenderResult, projectPath: string) => {
  const lines: string[] = [];
  lines.push(`Snapshot: ${result.outputPath}`);
  lines.push(`Size: ${result.width}x${result.height} px (layout ${Math.round(result.snapshotWidth)}x${result.snapshotHeight} @ ${result.exportScale}x)`);
  lines.push(`Subtitles: ${result.subtitleCount} selected (${result.range ? `range ${result.range.start}-${result.range.end}s` : 'all visible'}, limit ${result.limit})`);
  const bg = result.style.backgroundMode === 'solid'
    ? `solid ${result.style.backgroundColor}`
    : result.style.backgroundMode === 'transparent'
      ? 'transparent'
      : result.style.backgroundMode === 'custom-image'
        ? `custom-image${result.backgroundImageSrc ? '' : ' (no image; fallback color)'}`
        : `project${result.backgroundImageSrc ? '' : ' (no image; fallback color)'}`;
  lines.push(`Background: ${bg}`);
  lines.push(`Elapsed: ${(result.elapsedMs / 1000).toFixed(2)}s (worker ${(result.workerElapsedMs / 1000).toFixed(2)}s${result.browserGl ? `, GL ${result.browserGl}` : ''})`);
  lines.push(result.message);
  lines.push(`Project: ${projectPath}`);
  for (const warning of result.warnings) lines.push(`Warning: ${warning}`);
  return `${lines.join('\n')}\n`;
};

/**
 * Run the snapshot command. Returns the process exit code (0 ok, 1 runtime/project error, 2 usage).
 * Never throws for expected CLI errors; writes a single JSON object in --json mode.
 */
export const runSnapshotCli = async (argv: string[], io: SnapshotCliIo = {}): Promise<number> => {
  const stdout = io.stdout || process.stdout;
  const stderr = io.stderr || process.stderr;
  const args = argv[0] === 'snapshot' ? argv.slice(1) : argv.slice();
  const jsonMode = args.includes('--json');

  const printError = (error: any) => {
    const isUsage = error instanceof CliUsageError;
    const exitCode = isUsage ? 2 : 1;
    const code = isUsage
      ? 'CLI_USAGE'
      : (typeof error?.code === 'string' && error.code ? error.code : 'SNAPSHOT_FAILED');
    const message = error instanceof Error ? error.message : String(error);
    if (jsonMode) {
      const errorPayload: Record<string, unknown> = { code, message };
      for (const key of ['path', 'value', 'didYouMean', 'selectedCount', 'limit', 'maxLimit'] as const) {
        if (error?.[key] !== undefined) errorPayload[key] = error[key];
      }
      if (Array.isArray(error?.errors)) errorPayload.errors = error.errors;
      stdout.write(`${JSON.stringify({ ok: false, command: 'snapshot', error: errorPayload }, null, 2)}\n`);
    } else {
      stderr.write(`pomchat: ${message}\n`);
      if (isUsage) stderr.write('Run "pomchat snapshot --help" for usage.\n');
    }
    return exitCode;
  };

  let values: SnapshotCliValues;
  let positionals: string[];
  try {
    const parsed = parseArgs({
      args,
      allowPositionals: true,
      strict: true,
      options: {
        output: { type: 'string', short: 'o' },
        json: { type: 'boolean', default: false },
        range: { type: 'string' },
        limit: { type: 'string' },
        'exclude-annotations': { type: 'boolean', default: false },
        'background-mode': { type: 'string' },
        'background-color': { type: 'string' },
        'custom-background': { type: 'string' },
        'background-sizing': { type: 'string' },
        'tile-align': { type: 'string' },
        'background-blur': { type: 'string' },
        'background-brightness': { type: 'string' },
        'side-padding': { type: 'string' },
        'bubble-width': { type: 'string' },
        scale: { type: 'string' },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
    values = parsed.values as SnapshotCliValues;
    positionals = parsed.positionals;
  } catch (error: any) {
    return printError(new CliUsageError(error?.message || 'Invalid arguments'));
  }

  if (values.help) {
    stdout.write(SNAPSHOT_HELP_TEXT);
    return 0;
  }

  try {
    if (positionals.length !== 1) {
      throw new CliUsageError('Usage: pomchat snapshot <project.pomchat> -o <output.png> [--range <start-end>] [--limit <n>] [--json]');
    }
    const projectPath = positionals[0];
    if (!values.output) {
      throw new CliUsageError('Missing -o/--output <file.png> for "snapshot".');
    }
    const range = parseRangeOption(values.range);
    const limit = parseLimitOption(values.limit);
    const styleOverrides = buildStyleOverrides(values);

    const project = loadProject(projectPath, { requireAudio: false });
    const progressPrinter = jsonMode ? undefined : makeProgressPrinter(stderr);
    const result = await renderSnapshot(project, {
      outputPath: values.output,
      range,
      limit,
      excludeAnnotations: values['exclude-annotations'] === true,
      style: styleOverrides,
      onProgress: progressPrinter,
    });

    if (jsonMode) {
      stdout.write(`${JSON.stringify({
        ok: true,
        command: 'snapshot',
        project: project.projectFilePath,
        ...result,
      }, null, 2)}\n`);
    } else {
      stdout.write(formatHumanSummary(result, project.projectFilePath));
    }
    return 0;
  } catch (error: any) {
    return printError(error);
  }
};
