// CLI wiring for `pomchat style ...`. Core logic lives in src/core/style.ts.
import { CliUsageError } from './errors.js';
import {
  STYLE_DOMAINS_INCLUDING_MARKDOWN,
  applyPreset,
  exportPresets,
  getStyle,
  importPresets,
  listPresets,
  listStyles,
  resetStyle,
  savePreset,
  setStyle,
  setStyleBatch,
  showPreset,
  type StyleDomainSelection,
} from '../core/style.js';

interface StyleCliValues {
  output?: string;
  out?: string;
  domain?: string;
  speaker?: string;
  slide?: string;
  effective?: boolean;
  'dry-run'?: boolean;
  'json-patch'?: string;
  annotation?: boolean;
  'no-lock'?: boolean;
  'with-layout'?: boolean;
  json?: boolean;
  [key: string]: unknown;
}

const PROVIDED_OPTION_KEYS = [
  'output', 'time', 'range', 'quality', 'hardware', 'concurrency', 'ensure-browser', 'frame',
  'name', 'audio', 'force', 'replace', 'speaker', 'offset', 'tail', 'title', 'out', 'domain',
  'slide', 'effective', 'dry-run', 'json-patch', 'annotation', 'no-lock', 'with-layout',
] as const;

const isProvided = (values: StyleCliValues, key: string): boolean => {
  const value = values[key];
  if (value === undefined) return false;
  if (typeof value === 'boolean') return value;
  return true;
};

const assertAllowedOptions = (values: StyleCliValues, allowed: string[], context: string) => {
  for (const key of PROVIDED_OPTION_KEYS) {
    if (isProvided(values, key) && !allowed.includes(key)) {
      throw new CliUsageError(`Option "--${key}" is not valid for "${context}".`);
    }
  }
};

const printJson = (payload: unknown) => {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
};

const parseSlideOption = (value: string | undefined): number | undefined => {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new CliUsageError(`Invalid --slide "${value}". Expected an integer >= 0.`);
  }
  return Number(trimmed);
};

const nonEmptyOption = (name: string, value: string | undefined): string | undefined => {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (!trimmed) throw new CliUsageError(`${name} requires a non-empty value.`);
  return trimmed;
};

const printIssues = (errors: Array<{ code: string; path: string; message: string }>, warnings: Array<{ code: string; path: string; message: string }>) => {
  for (const error of errors) {
    process.stdout.write(`Error [${error.code}]${error.path ? ` ${error.path}` : ''}: ${error.message}\n`);
  }
  for (const warning of warnings) {
    process.stdout.write(`Warning [${warning.code}]${warning.path ? ` ${warning.path}` : ''}: ${warning.message}\n`);
  }
};

const printStyleListHuman = (payload: Record<string, any>) => {
  const domains = payload.domains || {};
  if (payload.project) {
    process.stdout.write(`Project: ${payload.project}\n`);
    process.stdout.write(`Style items: ${Array.isArray(payload.items) ? payload.items.length : 0} (catalog ${payload.fieldCount} fields + ${payload.markdownCount} markdown syntax entries)\n`);
    const explicitItems = (payload.items || []).filter((item: any) => item.explicit);
    if (explicitItems.length > 0) {
      process.stdout.write('Explicit values:\n');
      for (const item of explicitItems) {
        process.stdout.write(`  ${item.path} = ${JSON.stringify(item.value)} (effective ${JSON.stringify(item.effective)})\n`);
      }
    }
  } else {
    process.stdout.write(`Style catalog ${payload.catalogVersion}: ${payload.fieldCount} fields + ${payload.markdownCount} markdown syntax entries\n`);
  }
  for (const [name, domain] of Object.entries(domains) as Array<[string, any]>) {
    if (domain.fields) {
      process.stdout.write(`  ${name}: ${domain.fields.length} fields — ${domain.label}\n`);
    } else if (domain.syntax) {
      process.stdout.write(`  ${name}: ${domain.syntax.length} syntax entries — ${domain.label}\n`);
    }
  }
  if (Array.isArray(payload.notes)) {
    process.stdout.write('Notes:\n');
    for (const note of payload.notes) process.stdout.write(`  - ${note}\n`);
  }
};

const printStyleGetHuman = (payload: Record<string, any>) => {
  process.stdout.write(`${payload.path}\n`);
  process.stdout.write(`  value:          ${payload.value === null ? '(not set)' : JSON.stringify(payload.value)} (${payload.source})\n`);
  process.stdout.write(`  default:        ${payload.defaultValue === null ? null : JSON.stringify(payload.defaultValue)}\n`);
  process.stdout.write(`  effective:      ${payload.effectiveValue === null ? null : JSON.stringify(payload.effectiveValue)}\n`);
  process.stdout.write(`  affects render: ${payload.field?.affectsRender ? 'yes' : 'no'}\n`);
  if (payload.field?.scopeNotes) process.stdout.write(`  scope:          ${payload.field.scopeNotes}\n`);
  if (payload.field?.description) process.stdout.write(`  ${payload.field.description}\n`);
};

const printStyleSetHuman = (payload: Record<string, any>) => {
  process.stdout.write(`${payload.action === 'set-batch' ? 'Batch set' : payload.action === 'reset' ? 'Reset' : 'Set'} ${payload.project}\n`);
  if (Array.isArray(payload.changes)) {
    for (const change of payload.changes) {
      process.stdout.write(`  ${change.path}: ${JSON.stringify(change.previousValue)} -> ${JSON.stringify(change.value)}${change.changed ? '' : ' (unchanged)'}\n`);
    }
  } else if (payload.path) {
    if (payload.action === 'reset') {
      process.stdout.write(`  ${payload.path}: previous ${JSON.stringify(payload.previousValue)} -> default ${JSON.stringify(payload.defaultValue)} (effective ${JSON.stringify(payload.effectiveValue)})\n`);
    } else {
      process.stdout.write(`  ${payload.path}: ${JSON.stringify(payload.previousValue)} -> ${JSON.stringify(payload.value)}${payload.changed ? '' : ' (unchanged)'}\n`);
    }
  }
  process.stdout.write(`Changed: ${payload.changed ? 'yes' : 'no'}${payload.dryRun ? ' (dry-run, not written)' : ''}; valid: ${payload.valid ? 'yes' : 'no'}\n`);
  printIssues(payload.errors || [], payload.warnings || []);
};

const printPresetListHuman = (payload: Record<string, any>) => {
  process.stdout.write(`${payload.presets.length} preset${payload.presets.length === 1 ? '' : 's'}:\n`);
  for (const preset of payload.presets) {
    process.stdout.write(`  ${preset.name} [${preset.source}] (${preset.scope}) — ${preset.description}\n`);
  }
};

const printPresetShowHuman = (payload: Record<string, any>) => {
  const preset = payload.preset;
  process.stdout.write(`${preset.name} [${preset.source}] (${preset.scope})\n${preset.description}\n`);
  process.stdout.write(`style: ${preset.style ? `${Object.keys(preset.style).length} fields` : '(none)'}\n`);
  process.stdout.write(`annotationStyle: ${preset.annotationStyle ? `${Object.keys(preset.annotationStyle).length} fields` : '(none)'}\n`);
  process.stdout.write(`layout: ${Object.keys(preset.layout || {}).length ? JSON.stringify(preset.layout) : '(none)'}\n`);
};

const printPresetApplyHuman = (payload: Record<string, any>) => {
  process.stdout.write(`Applied preset "${payload.preset}" [${payload.source}] to ${payload.target.kind}:${payload.target.id} in ${payload.project}\n`);
  process.stdout.write(`Changed: ${payload.changed ? 'yes' : 'no'}; valid: ${payload.valid ? 'yes' : 'no'}; style fields: ${payload.appliedPaths.length}${payload.appliedLayoutPaths.length ? `; layout: ${payload.appliedLayoutPaths.join(', ')}` : ''}\n`);
  printIssues(payload.errors || [], payload.warnings || []);
};

const decodePositional = (value: string): string =>
  value.startsWith('\u0001POMCHAT_NEG:') ? value.slice('\u0001POMCHAT_NEG:'.length) : value;

export const runStyleCli = async (rawPositionals: string[], values: StyleCliValues): Promise<number> => {
  const positionals = rawPositionals.map(decodePositional);
  const action = positionals[1];
  const json = values.json === true;
  if (!action) {
    throw new CliUsageError('Usage: pomchat style list|get|set|set-batch|reset|preset ... [--json]');
  }

  if (action === 'list') {
    assertAllowedOptions(values, ['domain', 'speaker', 'slide'], 'style list');
    if (positionals.length > 3) {
      throw new CliUsageError('Usage: pomchat style list [<project.pomchat>] [--domain <name>|all] [--speaker <id>] [--slide <index>] [--json]');
    }
    const projectPath = positionals[2];
    const domainRaw = values.domain ?? 'all';
    if (!['all', ...STYLE_DOMAINS_INCLUDING_MARKDOWN].includes(domainRaw)) {
      throw new CliUsageError(`Invalid --domain "${domainRaw}". Expected one of: ${['all', ...STYLE_DOMAINS_INCLUDING_MARKDOWN].join(', ')}.`);
    }
    const speaker = nonEmptyOption('--speaker', values.speaker);
    const slide = parseSlideOption(values.slide);
    if ((speaker !== undefined || slide !== undefined) && !projectPath) {
      throw new CliUsageError('--speaker/--slide require a <project.pomchat> argument for "style list".');
    }
    const payload = listStyles({
      projectPath,
      domain: domainRaw as StyleDomainSelection,
      speaker,
      slide,
    });
    if (json) printJson(payload);
    else printStyleListHuman(payload);
    return 0;
  }

  if (action === 'get') {
    assertAllowedOptions(values, ['effective'], 'style get');
    if (positionals.length !== 4) {
      throw new CliUsageError('Usage: pomchat style get <project.pomchat> <path> [--effective] [--json]');
    }
    const payload = getStyle({ projectPath: positionals[2], path: positionals[3], effective: values.effective === true });
    if (json) printJson(payload);
    else printStyleGetHuman(payload);
    return 0;
  }

  if (action === 'set') {
    assertAllowedOptions(values, ['dry-run'], 'style set');
    if (positionals.length !== 5) {
      throw new CliUsageError('Usage: pomchat style set <project.pomchat> <path> <value> [--dry-run] [--json]');
    }
    const payload = setStyle({
      projectPath: positionals[2],
      path: positionals[3],
      rawValue: positionals[4],
      dryRun: values['dry-run'] === true,
    });
    if (json) printJson(payload);
    else printStyleSetHuman(payload);
    return 0;
  }

  if (action === 'set-batch') {
    assertAllowedOptions(values, ['dry-run', 'json-patch'], 'style set-batch');
    if (positionals.length !== 3) {
      throw new CliUsageError('Usage: pomchat style set-batch <project.pomchat> --json-patch \'<json>\' [--dry-run] [--json]');
    }
    if (values['json-patch'] === undefined || !values['json-patch'].trim()) {
      throw new CliUsageError('style set-batch requires --json-patch \'<json>\'.');
    }
    let patch: any;
    try {
      patch = JSON.parse(values['json-patch']);
    } catch (error: any) {
      throw new CliUsageError(`Invalid --json-patch JSON: ${error?.message || 'parse error'}`);
    }
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new CliUsageError('--json-patch must be a JSON object (either { "<path>": <value>, ... } or a nested project patch).');
    }
    const payload = setStyleBatch({
      projectPath: positionals[2],
      patch,
      dryRun: values['dry-run'] === true,
    });
    if (json) printJson(payload);
    else printStyleSetHuman(payload);
    return 0;
  }

  if (action === 'reset') {
    assertAllowedOptions(values, [], 'style reset');
    if (positionals.length !== 4) {
      throw new CliUsageError('Usage: pomchat style reset <project.pomchat> <path> [--json]');
    }
    const payload = resetStyle({ projectPath: positionals[2], path: positionals[3] });
    if (json) printJson(payload);
    else printStyleSetHuman(payload);
    return 0;
  }

  if (action === 'preset') {
    const presetAction = positionals[2];
    if (presetAction === 'list') {
      assertAllowedOptions(values, [], 'style preset list');
      if (positionals.length > 4) {
        throw new CliUsageError('Usage: pomchat style preset list [<project.pomchat>] [--json]');
      }
      const payload = listPresets({ projectPath: positionals[3] });
      if (json) printJson(payload);
      else printPresetListHuman(payload);
      return 0;
    }
    if (presetAction === 'show') {
      assertAllowedOptions(values, [], 'style preset show');
      if (positionals.length !== 4) {
        throw new CliUsageError('Usage: pomchat style preset show <name> [--json]');
      }
      const payload = showPreset(positionals[3]);
      if (json) printJson(payload);
      else printPresetShowHuman(payload);
      return 0;
    }
    if (presetAction === 'apply') {
      assertAllowedOptions(values, ['speaker', 'annotation', 'no-lock', 'with-layout'], 'style preset apply');
      if (positionals.length !== 5) {
        throw new CliUsageError('Usage: pomchat style preset apply <project.pomchat> <name> (--speaker <id> | --annotation) [--no-lock] [--with-layout] [--json]');
      }
      const speaker = nonEmptyOption('--speaker', values.speaker);
      const annotation = values.annotation === true;
      if (Boolean(speaker) === annotation) {
        throw new CliUsageError('style preset apply requires exactly one of --speaker <id> or --annotation.');
      }
      const payload = applyPreset({
        projectPath: positionals[3],
        presetName: positionals[4],
        target: annotation ? { kind: 'annotation' } : { kind: 'speaker', id: speaker! },
        lock: values['no-lock'] !== true,
        withLayout: values['with-layout'] === true,
      });
      if (json) printJson(payload);
      else printPresetApplyHuman(payload);
      return 0;
    }
    if (presetAction === 'save') {
      assertAllowedOptions(values, ['speaker', 'annotation'], 'style preset save');
      if (positionals.length !== 5) {
        throw new CliUsageError('Usage: pomchat style preset save <project.pomchat> <name> (--speaker <id> | --annotation) [--json]');
      }
      const speaker = nonEmptyOption('--speaker', values.speaker);
      const annotation = values.annotation === true;
      if (Boolean(speaker) === annotation) {
        throw new CliUsageError('style preset save requires exactly one of --speaker <id> or --annotation.');
      }
      const payload = savePreset({
        projectPath: positionals[3],
        presetName: positionals[4],
        target: annotation ? { kind: 'annotation' } : { kind: 'speaker', id: speaker! },
      });
      if (json) printJson(payload);
      else process.stdout.write(`Saved preset "${payload.preset}" to ${payload.collection} in ${payload.project}\n`);
      return 0;
    }
    if (presetAction === 'export') {
      assertAllowedOptions(values, ['output'], 'style preset export');
      if (positionals.length !== 4) {
        throw new CliUsageError('Usage: pomchat style preset export <project.pomchat> -o <presets.json> [--json]');
      }
      if (!values.output || !values.output.trim()) {
        throw new CliUsageError('style preset export requires -o/--output <file.json>.');
      }
      const payload = exportPresets({ projectPath: positionals[3], outPath: values.output });
      if (json) printJson(payload);
      else process.stdout.write(`Exported presets to ${payload.output} (speakers: ${payload.speakers.join(', ') || '(none)'}; annotations: ${payload.annotations.join(', ') || '(none)'})\n`);
      return 0;
    }
    if (presetAction === 'import') {
      assertAllowedOptions(values, [], 'style preset import');
      if (positionals.length !== 5) {
        throw new CliUsageError('Usage: pomchat style preset import <project.pomchat> <presets.json> [--json]');
      }
      const payload = importPresets({ projectPath: positionals[3], presetFilePath: positionals[4] });
      if (json) printJson(payload);
      else {
        process.stdout.write(`Imported presets into ${payload.project}\n`);
        process.stdout.write(`speakers: ${payload.imported.speakers.join(', ') || '(none)'}; annotations: ${payload.imported.annotations.join(', ') || '(none)'}\n`);
        printIssues(payload.errors || [], payload.warnings || []);
      }
      return payload.valid ? 0 : 1;
    }
    throw new CliUsageError(`Unknown style preset action "${presetAction ?? ''}". Expected list|show|apply|save|export|import.`);
  }

  throw new CliUsageError(`Unknown style action "${action}". Expected list|get|set|set-batch|reset|preset.`);
};
