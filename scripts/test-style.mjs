// Style-control tests: catalog <-> schema <-> validate consistency, style list/get/set/
// set-batch/reset, presets (list/show/apply/save/export/import), loadProject fixes, warnings,
// atomic writes and CLI envelopes/exit codes.
// Run: node --test scripts/test-style.mjs (or npm test)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'bin', 'pomchat.mjs');
const tmpRoot = path.join(root, '.tmp', 'style', 'tests');
const cacheDir = path.join(root, '.tmp', 'style', 'cache');
fs.rmSync(tmpRoot, { recursive: true, force: true });
fs.mkdirSync(tmpRoot, { recursive: true });
fs.mkdirSync(cacheDir, { recursive: true });

// Bundle the TS core modules once so tests can assert on the exact single source of truth
// (catalog/schema/validate/loadProject) without duplicating metadata.
const helperPath = path.join(tmpRoot, 'core-helper.mjs');
await build({
  stdin: {
    contents: [
      "export { loadProject } from './src/core/project.ts';",
      "export { validateProjectDocument } from './src/core/validate.ts';",
      "export { STYLE_FIELDS, STYLE_FIELDS_BY_DOMAIN, MARKDOWN_SYNTAX, ANNOTATION_DEFAULTS, deriveFontPresetFamily } from './src/schema/style-catalog.ts';",
      "export { BUILTIN_PRESETS } from './src/schema/style-presets.ts';",
      "export { buildProjectSchema } from './src/schema/project-schema.ts';",
      "export { DEFAULT_BUBBLE_STYLE, DEFAULT_ANNOTATION_STYLE, DEFAULT_CHAT_LAYOUT } from './src/schema/constants.ts';",
    ].join('\n'),
    resolveDir: root,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  packages: 'external',
  outfile: helperPath,
  logLevel: 'silent',
});
const core = await import(`${pathToFileURL(helperPath).href}?t=${Date.now()}`);
const {
  loadProject,
  validateProjectDocument,
  STYLE_FIELDS,
  STYLE_FIELDS_BY_DOMAIN,
  MARKDOWN_SYNTAX,
  ANNOTATION_DEFAULTS,
  deriveFontPresetFamily,
  buildProjectSchema,
  DEFAULT_BUBBLE_STYLE,
  DEFAULT_ANNOTATION_STYLE,
  DEFAULT_CHAT_LAYOUT,
} = core;

let caseCounter = 0;
const writeProject = (name, doc, options = {}) => {
  const safe = name.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 60);
  const file = path.join(tmpRoot, `${String(caseCounter++).padStart(3, '0')}-${safe}.pomchat`);
  const indent = options.indent ?? 2;
  const newline = options.newline ?? '\n';
  const trailing = options.trailingNewline !== false;
  let text = JSON.stringify(doc, null, indent);
  if (newline === '\r\n') text = text.replace(/\n/g, '\r\n');
  if (trailing) text += newline;
  fs.writeFileSync(file, text, 'utf8');
  return file;
};

const minimalDoc = () => ({
  projectTitle: 'Style Test',
  fps: 10,
  dimensions: { width: 200, height: 120 },
  exportRange: { start: 0, end: 2 },
  audioPath: '',
  metaNote: { preserveMe: true },
  background: {
    image: '',
    blur: 0,
    brightness: 1,
    fit: 'cover',
    position: 'center',
    slides: [
      { id: 'viz', type: 'audio-viz', layer: 'background', start: 0, end: 2, audioVizMode: 'spectrum', audioVizColorMode: 'solid', audioVizColor: '#ED7E96' },
      { id: 'pic', type: 'image', image: '', start: 0, end: 2, intrinsicWidth: 100, intrinsicHeight: 50, fit: 'cover', position: 'center' },
      { id: 'title', type: 'text', text: 'Hi', start: 0, end: 2, position: 'top', fit: 'cover' },
    ],
  },
  chatLayout: {
    paddingTop: 0, paddingBottom: 8, paddingX: 8, paddingLeft: 8, paddingRight: 8,
    bubbleScale: 1, bubbleMaxWidthPercent: 70, bubbleLineHeight: 1.3, avatarSize: 24,
    speakerNameSize: 10, timestampSize: 8, animationStyle: 'none', animationDuration: 0,
    maxVisibleBubbles: 3, showAvatar: true, showSpeakerName: true, showTimestamp: false,
    interruptionEnabled: false, showMeta: true, compactMode: false, compactSpacing: 6,
    independentTracksEnabled: false, trackCount: 1,
  },
  fontPresets: {
    f1: { id: 'f1', name: 'Test Font', family: 'PomChat_Font_Test', filePath: path.join(root, 'examples', 'parity', 'fonts', 'JetBrainsMono.ttf'), weight: '400', style: 'normal' },
  },
  speakers: {
    A: {
      name: 'Alice', avatar: '', side: 'left', type: 'speaker', showAvatar: true,
      style: { bgColor: '#2563eb', textColor: '#ffffff', borderRadius: 10, fontSize: 12, paddingX: 6, paddingY: 4 },
    },
    ANNOTATION: {
      name: 'Note', side: 'center', type: 'annotation',
      style: { textColor: '#ffffff' },
    },
  },
  content: [
    { start: 0.1, end: 1.2, speaker: 'A', type: 'text', text: 'Hello' },
    { start: 1.2, end: 1.8, speaker: 'ANNOTATION', type: 'text', text: 'Note' },
  ],
});

const runCli = (args, { expectStatus = 0, cwd = root, env = {} } = {}) => {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 120000,
    env: { ...process.env, POMCHAT_CACHE_DIR: cacheDir, ...env },
  });
  if (result.error) throw result.error;
  assert.equal(
    result.status,
    expectStatus,
    `pomchat ${args.join(' ')} exited ${result.status} (expected ${expectStatus})\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
  );
  return result;
};

const parseSingleJson = (result, label) => {
  const text = result.stdout.trim();
  assert.ok(text.startsWith('{') && text.endsWith('}'), `${label}: stdout must be one JSON object:\n${result.stdout}`);
  try {
    return JSON.parse(text);
  } catch (error) {
    assert.fail(`${label}: invalid JSON: ${error.message}\n${result.stdout}`);
  }
};

const runJson = (args, options = {}) => parseSingleJson(runCli(args, options), `pomchat ${args.join(' ')}`);

const issuePaths = (issues) => issues.map((issue) => issue.path);
const hasWarning = (warnings, code, issuePath) => warnings.some((warning) => warning.code === code && warning.path === issuePath);

// ---------------------------------------------------------------------------
// 1. Catalog / schema / validate consistency
// ---------------------------------------------------------------------------
test('style catalog covers 141 fields (8/35/27/7/48/6/10) + 7 markdown syntax entries with descriptions/defaults/flags', () => {
  assert.equal(STYLE_FIELDS.length, 141);
  assert.deepEqual(
    {
      speaker: STYLE_FIELDS_BY_DOMAIN.speaker.length,
      style: STYLE_FIELDS_BY_DOMAIN.style.length,
      layout: STYLE_FIELDS_BY_DOMAIN.layout.length,
      background: STYLE_FIELDS_BY_DOMAIN.background.length,
      slide: STYLE_FIELDS_BY_DOMAIN.slide.length,
      font: STYLE_FIELDS_BY_DOMAIN.font.length,
      snapshot: STYLE_FIELDS_BY_DOMAIN.snapshot.length,
    },
    { speaker: 8, style: 35, layout: 27, background: 7, slide: 48, font: 6, snapshot: 10 },
  );
  assert.equal(MARKDOWN_SYNTAX.length, 7);
  assert.deepEqual(MARKDOWN_SYNTAX.map((entry) => entry.id), ['bold', 'italic', 'strike', 'color', 'size', 'font', 'image']);
  assert.equal(ANNOTATION_DEFAULTS.style.bgColor, '#111827');
  assert.equal(ANNOTATION_DEFAULTS.style.fontSize, 24);
  assert.equal(ANNOTATION_DEFAULTS.style.paddingX, 24);
  assert.equal(ANNOTATION_DEFAULTS.style.maxWidth, 720);

  for (const entry of STYLE_FIELDS) {
    assert.ok(Object.prototype.hasOwnProperty.call(entry, 'default'), `${entry.path}: must expose a default key`);
    assert.equal(typeof entry.description, 'string', `${entry.path}: description`);
    assert.match(entry.description, /[\u4e00-\u9fff]/, `${entry.path}: description should be Chinese`);
    assert.equal(typeof entry.affectsRender, 'boolean', `${entry.path}: affectsRender`);
    assert.equal(typeof entry.deprecated, 'boolean', `${entry.path}: deprecated`);
    assert.ok(entry.path.includes(entry.key), `${entry.path}: template path`);
  }
  const byKey = (domain, key) => STYLE_FIELDS_BY_DOMAIN[domain].find((entry) => entry.key === key);
  assert.equal(byKey('style', 'bubbleShadow').default, true);
  assert.equal(byKey('style', 'textShadow').default, true);
  assert.equal(byKey('style', 'annotationBorderRadius').default, 28);
  assert.equal(byKey('style', 'nameFontWeight').default, '700');
  assert.equal(byKey('style', 'maxWidth').default, 720);
  assert.equal(byKey('style', 'scale').affectsRender, false);
  assert.equal(byKey('style', 'margin').scopeNotes.includes('仅注释'), true);
  assert.equal(byKey('slide', 'audioVizBars').default, 48);
  assert.equal(byKey('slide', 'audioVizBars').type, 'integer');
  assert.equal(byKey('slide', 'audioVizGain').default, 5);
  assert.equal(byKey('slide', 'audioVizSmoothing').default, 0.04);
  assert.match(byKey('slide', 'audioVizSmoothing').description, /秒/);
  assert.equal(byKey('slide', 'fit').affectsRender, false);
  assert.equal(byKey('slide', 'position').affectsRender, false);
  assert.equal(byKey('font', 'weight').default, 'normal');
  assert.equal(byKey('font', 'style').default, 'normal');
  assert.equal(byKey('speaker', 'theme').affectsRender, false);
  assert.equal(byKey('layout', 'showMeta').affectsRender, false);
  // ui.bubbleSnapshot* (bubble snapshot / long image domain)
  assert.equal(byKey('snapshot', 'bubbleSnapshotBackgroundMode').default, 'project');
  assert.deepEqual(byKey('snapshot', 'bubbleSnapshotBackgroundMode').enum, ['project', 'transparent', 'solid', 'custom-image']);
  assert.equal(byKey('snapshot', 'bubbleSnapshotBackgroundColor').default, '#0F172A');
  assert.equal(byKey('snapshot', 'bubbleSnapshotCustomBackgroundImage').default, '');
  assert.equal(byKey('snapshot', 'bubbleSnapshotBackgroundImageSizing').default, 'fit-width');
  assert.equal(byKey('snapshot', 'bubbleSnapshotTileAlign').default, 'center');
  assert.equal(byKey('snapshot', 'bubbleSnapshotBackgroundBlur').default, 8);
  assert.equal(byKey('snapshot', 'bubbleSnapshotBackgroundBlur').max, 50);
  assert.equal(byKey('snapshot', 'bubbleSnapshotBackgroundBrightness').default, 1);
  assert.equal(byKey('snapshot', 'bubbleSnapshotBackgroundBrightness').min, 0.1);
  assert.equal(byKey('snapshot', 'bubbleSnapshotBackgroundBrightness').max, 2);
  assert.equal(byKey('snapshot', 'bubbleSnapshotSidePadding').default, 40);
  assert.equal(byKey('snapshot', 'bubbleSnapshotSidePadding').max, 160);
  assert.equal(byKey('snapshot', 'bubbleSnapshotBubbleWidthPercent').default, 70);
  assert.equal(byKey('snapshot', 'bubbleSnapshotBubbleWidthPercent').min, 30);
  assert.equal(byKey('snapshot', 'bubbleSnapshotExportScale').default, 1);
  assert.equal(byKey('snapshot', 'bubbleSnapshotExportScale').max, 3);
  assert.equal(byKey('snapshot', 'bubbleSnapshotExportScale').path, 'ui.bubbleSnapshotExportScale');
  assert.equal(byKey('snapshot', 'bubbleSnapshotExportScale').affectsRender, true);
});

test('DEFAULT_BUBBLE_STYLE / DEFAULT_ANNOTATION_STYLE align with catalog defaults (incl. bubbleShadow/textShadow/nameFontWeight/nameFontFamily)', () => {
  const catalogStyleDefaults = Object.fromEntries(STYLE_FIELDS_BY_DOMAIN.style.map((entry) => [entry.key, entry.default]));
  const catalogLayoutDefaults = Object.fromEntries(STYLE_FIELDS_BY_DOMAIN.layout.map((entry) => [entry.key, entry.default]));
  const annotationOverrides = {
    bgColor: '#111827',
    fontSize: 24,
    paddingX: 24,
    maxWidth: 720,
    annotationBorderRadius: 28,
    annotationPosition: 'bottom',
    annotationAlign: 'center',
    annotationTextAlign: 'center',
    annotationMarginX: 0,
    annotationFollowGlobalPadding: true,
  };
  for (const [key, value] of Object.entries(DEFAULT_BUBBLE_STYLE)) {
    assert.ok(Object.prototype.hasOwnProperty.call(catalogStyleDefaults, key), `DEFAULT_BUBBLE_STYLE.${key} must exist in catalog`);
    assert.deepEqual(value, catalogStyleDefaults[key], `DEFAULT_BUBBLE_STYLE.${key} must equal catalog default ${JSON.stringify(catalogStyleDefaults[key])}`);
  }
  for (const [key, value] of Object.entries(DEFAULT_ANNOTATION_STYLE)) {
    assert.ok(Object.prototype.hasOwnProperty.call(catalogStyleDefaults, key), `DEFAULT_ANNOTATION_STYLE.${key} must exist in catalog`);
    const expected = annotationOverrides[key] ?? catalogStyleDefaults[key];
    assert.deepEqual(value, expected, `DEFAULT_ANNOTATION_STYLE.${key} must equal ${JSON.stringify(expected)}`);
  }
  for (const [key, value] of Object.entries(DEFAULT_CHAT_LAYOUT)) {
    assert.ok(Object.prototype.hasOwnProperty.call(catalogLayoutDefaults, key), `DEFAULT_CHAT_LAYOUT.${key} must exist in catalog`);
    assert.deepEqual(value, catalogLayoutDefaults[key], `DEFAULT_CHAT_LAYOUT.${key} must equal catalog default ${JSON.stringify(catalogLayoutDefaults[key])}`);
  }
  const expectedFour = { bubbleShadow: true, textShadow: true, nameFontWeight: '700', nameFontFamily: 'system-ui' };
  for (const key of ['bubbleShadow', 'textShadow', 'nameFontWeight', 'nameFontFamily']) {
    assert.deepEqual(DEFAULT_BUBBLE_STYLE[key], expectedFour[key], `DEFAULT_BUBBLE_STYLE.${key}`);
    assert.deepEqual(DEFAULT_ANNOTATION_STYLE[key], expectedFour[key], `DEFAULT_ANNOTATION_STYLE.${key}`);
    assert.deepEqual(catalogStyleDefaults[key], expectedFour[key], `catalog style.${key}`);
  }
  assert.ok(Object.keys(DEFAULT_BUBBLE_STYLE).includes('nameFontFamily'));
  assert.ok(Object.keys(DEFAULT_BUBBLE_STYLE).includes('nameFontWeight'));
  assert.ok(Object.keys(DEFAULT_ANNOTATION_STYLE).includes('bubbleShadow'));
  assert.ok(Object.keys(DEFAULT_ANNOTATION_STYLE).includes('textShadow'));
});

test('catalog field sets match JSON Schema properties (only documented non-style keys excluded) and schema keeps 24 props / 11 defs', () => {
  const schema = buildProjectSchema();
  assert.equal(Object.keys(schema.properties).length, 24);
  assert.equal(Object.keys(schema.$defs).length, 11);
  assert.equal(schema.additionalProperties, true);
  assert.equal(schema.$defs.speakerStyle.additionalProperties, true);
  assert.ok(schema.properties.ui.properties.presets);
  assert.ok(schema.properties.ui.properties.annotationPresets);
  assert.equal(schema.properties.ui.properties.fontPresets.$ref, '#/$defs/fontPresetMap');

  // Explicitly allowed non-style schema keys (containers / non-style project fields).
  const excluded = {
    speaker: ['style'],
    background: ['slides'],
  };
  const keysOf = (domain) => STYLE_FIELDS_BY_DOMAIN[domain].map((entry) => entry.key).sort();
  assert.deepEqual(Object.keys(schema.$defs.speaker.properties).filter((key) => !excluded.speaker.includes(key)).sort(), keysOf('speaker'));
  assert.deepEqual(Object.keys(schema.$defs.speakerStyle.properties).sort(), keysOf('style'));
  assert.deepEqual(Object.keys(schema.$defs.chatLayout.properties).sort(), keysOf('layout'));
  assert.deepEqual(Object.keys(schema.$defs.background.properties).filter((key) => !excluded.background.includes(key)).sort(), keysOf('background'));
  assert.deepEqual(Object.keys(schema.$defs.slide.properties).sort(), keysOf('slide'));
  assert.deepEqual(Object.keys(schema.$defs.fontPreset.properties).sort(), keysOf('font'));
  assert.deepEqual(Object.keys(schema.properties.ui.properties).filter((key) => key.startsWith('bubbleSnapshot')).sort(), keysOf('snapshot'));
  assert.equal(schema.properties.ui.properties.bubbleSnapshotBackgroundMode.default, 'project');
  assert.deepEqual(schema.properties.ui.properties.bubbleSnapshotBackgroundMode.enum, ['project', 'transparent', 'solid', 'custom-image']);
  assert.equal(schema.properties.ui.properties.bubbleSnapshotBackgroundBlur.maximum, 50);

  const schemaMaps = {
    speaker: schema.$defs.speaker.properties,
    style: schema.$defs.speakerStyle.properties,
    layout: schema.$defs.chatLayout.properties,
    background: schema.$defs.background.properties,
    slide: schema.$defs.slide.properties,
    font: schema.$defs.fontPreset.properties,
    snapshot: schema.properties.ui.properties,
  };
  for (const entry of STYLE_FIELDS) {
    const node = schemaMaps[entry.domain][entry.key];
    assert.ok(node, `${entry.path}: missing schema node`);
    assert.ok(node.description.startsWith(entry.description), `${entry.path}: schema description from catalog`);
    if (entry.default !== null) {
      assert.deepEqual(node.default, entry.default, `${entry.path}: schema default from catalog`);
    }
    if (entry.enum) assert.deepEqual(node.enum, [...entry.enum], `${entry.path}: schema enum`);
    if (entry.type === 'enum') assert.equal(node.type, 'string');
    if (entry.type === 'color') assert.ok(node.pattern, `${entry.path}: color pattern`);
    if (entry.type === 'colorArray') {
      assert.equal(node.type, 'array');
      assert.equal(node.minItems, entry.minItems);
      assert.equal(node.maxItems, entry.maxItems);
      assert.ok(node.items.pattern);
    }
    if (entry.exclusiveMin !== undefined && (entry.type === 'number' || entry.type === 'integer')) {
      assert.equal(node.exclusiveMinimum, entry.exclusiveMin, `${entry.path}: exclusiveMinimum`);
    }
    if (entry.min !== undefined && (entry.type === 'number' || entry.type === 'integer')) {
      assert.equal(node.minimum, entry.min, `${entry.path}: minimum`);
    }
    if (entry.max !== undefined && (entry.type === 'number' || entry.type === 'integer')) {
      assert.equal(node.maximum, entry.max, `${entry.path}: maximum`);
    }
  }
});

const invalidValueFor = (entry) => {
  switch (entry.type) {
    case 'string': return 123456;
    case 'number':
    case 'integer': return 'not-a-number';
    case 'boolean': return 'not-a-boolean';
    case 'color': return 'notacolor';
    case 'enum': return '__invalid_enum__';
    case 'colorArray': return 'not-an-array';
    default: return 123456;
  }
};

test('validate covers every catalog field path (invalid sentinel on every field yields an error at the exact path)', () => {
  const doc = {
    fps: 30,
    dimensions: { width: 640, height: 360 },
    exportRange: { start: 0, end: 2 },
    speakers: { A: { style: {} } },
    chatLayout: {},
    background: { slides: [{ start: 0, end: 2 }] },
    fontPresets: { f: {} },
    content: [],
  };
  const expectedPaths = [];
  for (const entry of STYLE_FIELDS_BY_DOMAIN.speaker) {
    doc.speakers.A[entry.key] = invalidValueFor(entry);
    expectedPaths.push(`speakers.A.${entry.key}`);
  }
  for (const entry of STYLE_FIELDS_BY_DOMAIN.style) {
    doc.speakers.A.style[entry.key] = invalidValueFor(entry);
    expectedPaths.push(`speakers.A.style.${entry.key}`);
  }
  for (const entry of STYLE_FIELDS_BY_DOMAIN.layout) {
    doc.chatLayout[entry.key] = invalidValueFor(entry);
    expectedPaths.push(`chatLayout.${entry.key}`);
  }
  for (const entry of STYLE_FIELDS_BY_DOMAIN.background) {
    doc.background[entry.key] = invalidValueFor(entry);
    expectedPaths.push(`background.${entry.key}`);
  }
  for (const entry of STYLE_FIELDS_BY_DOMAIN.slide) {
    doc.background.slides[0][entry.key] = invalidValueFor(entry);
    expectedPaths.push(`background.slides[0].${entry.key}`);
  }
  for (const entry of STYLE_FIELDS_BY_DOMAIN.font) {
    doc.fontPresets.f[entry.key] = invalidValueFor(entry);
    expectedPaths.push(`fontPresets.f.${entry.key}`);
  }
  doc.ui = {};
  for (const entry of STYLE_FIELDS_BY_DOMAIN.snapshot) {
    doc.ui[entry.key] = invalidValueFor(entry);
    expectedPaths.push(`ui.${entry.key}`);
  }
  const result = validateProjectDocument(doc, tmpRoot);
  const paths = new Set(result.errors.map((issue) => issue.path));
  const missing = expectedPaths.filter((issuePath) => !paths.has(issuePath));
  assert.deepEqual(missing, [], `validate missing error coverage for: ${missing.join(', ')}`);
  assert.equal(result.errors.length >= STYLE_FIELDS.length, true);
});

// ---------------------------------------------------------------------------
// 2. style list / get
// ---------------------------------------------------------------------------
test('style list (catalog) returns grouped domains, markdown syntax table, annotationDefaults and notes', () => {
  const json = runJson(['style', 'list', '--json']);
  assert.equal(json.ok, true);
  assert.equal(json.command, 'style');
  assert.equal(json.action, 'list');
  assert.equal(json.fieldCount, 141);
  assert.equal(json.markdownCount, 7);
  assert.deepEqual(Object.keys(json.domains).sort(), ['background', 'font', 'layout', 'markdown', 'slide', 'snapshot', 'speaker', 'style']);
  assert.equal(json.domains.speaker.fields.length, 8);
  assert.equal(json.domains.style.fields.length, 35);
  assert.equal(json.domains.layout.fields.length, 27);
  assert.equal(json.domains.background.fields.length, 7);
  assert.equal(json.domains.slide.fields.length, 48);
  assert.equal(json.domains.font.fields.length, 6);
  assert.equal(json.domains.snapshot.fields.length, 10);
  assert.equal(json.domains.snapshot.fields[0].path.startsWith('ui.bubbleSnapshot'), true);
  assert.equal(json.domains.markdown.syntax.length, 7);
  assert.equal(json.annotationDefaults.style.bgColor, '#111827');
  assert.ok(json.notes.some((note) => note.includes('ui.themeColor') && note.includes('bubbleSnapshot')));
  assert.ok(json.notes.some((note) => note.includes('纯色底') && note.includes('Unsplash')));
  const md = runJson(['style', 'list', '--domain', 'markdown', '--json']);
  assert.deepEqual(Object.keys(md.domains), ['markdown']);
  assert.equal(md.domains.markdown.syntax.length, 7);
  assert.ok(md.domains.markdown.notes.some((note) => note.includes('\\N')));
  const styleOnly = runJson(['style', 'list', '--domain', 'style', '--json']);
  assert.deepEqual(Object.keys(styleOnly.domains), ['style']);
  assert.equal(styleOnly.domains.style.fields.length, 35);
  const badDomain = runJson(['style', 'list', '--domain', 'bogus', '--json'], { expectStatus: 2 });
  assert.equal(badDomain.ok, false);
  assert.equal(badDomain.command, 'style');
  assert.equal(badDomain.error.code, 'CLI_USAGE');
});

test('style list <project> expands speakers/slides/fontPresets with explicit/value/default/effective/source; filters work', () => {
  const doc = minimalDoc();
  const file = writeProject('list-project', doc);
  const json = runJson(['style', 'list', file, '--json']);
  assert.equal(json.project, file);
  assert.ok(Array.isArray(json.items));
  const byPath = new Map(json.items.map((item) => [item.path, item]));
  // speaker A explicit bgColor
  const bg = byPath.get('speakers.A.style.bgColor');
  assert.equal(bg.explicit, true);
  assert.equal(bg.value, '#2563eb');
  assert.equal(bg.default, '#2563eb');
  assert.equal(bg.effective, '#2563eb');
  assert.equal(bg.source, 'explicit');
  // speaker A default borderRadius? it is explicit 10; use fill? use missing borderColor default
  const border = byPath.get('speakers.A.style.borderColor');
  assert.equal(border.explicit, false);
  assert.equal(border.value, null);
  assert.equal(border.effective, '#ffffff');
  assert.equal(border.source, 'default');
  // annotation explicit speaker uses annotation defaults for missing style.bgColor
  const annotBg = byPath.get('speakers.ANNOTATION.style.bgColor');
  assert.equal(annotBg.explicit, false);
  assert.equal(annotBg.default, '#111827');
  assert.equal(annotBg.effective, '#111827');
  const annotFont = byPath.get('speakers.ANNOTATION.style.fontSize');
  assert.equal(annotFont.default, 24);
  // layout / background defaults
  assert.equal(byPath.get('chatLayout.bubbleScale').effective, 1);
  assert.equal(byPath.get('background.renderStartsAtZero').effective, false);
  assert.equal(byPath.get('background.fit').default, 'cover');
  // slide defaults (dynamic + fixed)
  assert.equal(byPath.get('background.slides[0].audioVizColor').effective, '#ED7E96');
  assert.equal(byPath.get('background.slides[0].audioVizBars').default, 48);
  assert.equal(byPath.get('background.slides[0].id').default, 'slide-1');
  assert.equal(byPath.get('background.slides[1].backgroundOrder').default, 1);
  assert.equal(byPath.get('background.slides[1].audioVizWidth').default, Math.max(24, Math.round(200 * 0.62)));
  // font preset defaults / derived family
  assert.equal(byPath.get('fontPresets.f1.family').effective, 'PomChat_Font_Test');
  assert.equal(byPath.get('fontPresets.f1.weight').effective, '400');

  const speakerFiltered = runJson(['style', 'list', file, '--domain', 'style', '--speaker', 'A', '--json']);
  assert.equal(speakerFiltered.items.length, 35);
  assert.ok(speakerFiltered.items.every((item) => item.path.startsWith('speakers.A.style.')));
  const slideFiltered = runJson(['style', 'list', file, '--domain', 'slide', '--slide', '0', '--json']);
  assert.equal(slideFiltered.items.length, 48);
  assert.ok(slideFiltered.items.every((item) => item.path.startsWith('background.slides[0].')));
  const unknownSpeaker = runJson(['style', 'list', file, '--speaker', 'Z', '--json'], { expectStatus: 1 });
  assert.equal(unknownSpeaker.error.code, 'STYLE_UNKNOWN_FIELD');
  const unknownSlide = runJson(['style', 'list', file, '--slide', '9', '--json'], { expectStatus: 1 });
  assert.equal(unknownSlide.error.code, 'STYLE_INVALID_PATH');
  const filterWithoutProject = runJson(['style', 'list', '--speaker', 'A', '--json'], { expectStatus: 2 });
  assert.equal(filterWithoutProject.error.code, 'CLI_USAGE');
  const badSlide = runJson(['style', 'list', file, '--slide', 'x', '--json'], { expectStatus: 2 });
  assert.equal(badSlide.error.code, 'CLI_USAGE');
});

test('UTF-8 BOM-prefixed projects are readable by validate/info/style/loadProject and style set preserves BOM + format', () => {
  const doc = minimalDoc();
  const body = JSON.stringify(doc, null, 2).replace(/\n/g, '\r\n');
  const file = path.join(tmpRoot, 'bom-project.pomchat');
  fs.writeFileSync(file, `\uFEFF${body}\r\n`, 'utf8');
  assert.equal(fs.readFileSync(file, 'utf8').charCodeAt(0), 0xfeff);

  const validate = runJson(['validate', file, '--json']);
  assert.equal(validate.ok, true);
  assert.equal(validate.valid, true);
  assert.deepEqual(validate.errors, []);
  const info = runJson(['info', file, '--json']);
  assert.equal(info.ok, true);
  assert.equal(info.valid, true);
  assert.equal(info.fps, 10);
  const listed = runJson(['style', 'list', file, '--domain', 'style', '--speaker', 'A', '--json']);
  assert.equal(listed.ok, true);
  assert.equal(listed.items.length, 35);
  const got = runJson(['style', 'get', file, 'speakers.A.style.bgColor', '--json']);
  assert.equal(got.ok, true);
  assert.equal(got.explicit, true);
  assert.equal(got.value, '#2563eb');
  const loaded = loadProject(file);
  assert.equal(loaded.config.speakers.A.style.bgColor, '#2563eb');

  const set = runJson(['style', 'set', file, 'speakers.A.style.bgColor', '#0a0b0c', '--json']);
  assert.equal(set.ok, true);
  assert.equal(set.value, '#0a0b0c');
  assert.equal(set.changed, true);
  const text = fs.readFileSync(file, 'utf8');
  assert.equal(text.charCodeAt(0), 0xfeff, 'BOM must be preserved');
  assert.ok(text.includes('\r\n'), 'CRLF preserved');
  assert.ok(text.endsWith('\r\n'), 'trailing newline preserved');
  assert.ok(text.includes('\r\n  "projectTitle"'), '2-space indentation preserved');
  const parsed = JSON.parse(text.slice(1));
  assert.equal(parsed.speakers.A.style.bgColor, '#0a0b0c');
  assert.deepEqual(parsed.metaNote, { preserveMe: true }, 'unknown fields preserved');
  assert.equal(runJson(['validate', file, '--json']).valid, true);

  // The read strip also applies to preset files (style preset import).
  const bomPresetFile = path.join(tmpRoot, 'bom-presets.json');
  fs.writeFileSync(bomPresetFile, `\uFEFF${JSON.stringify({ speakers: { bomPreset: { style: { bgColor: '#123456' } } } }, null, 2)}\n`, 'utf8');
  const imported = runJson(['style', 'preset', 'import', file, bomPresetFile, '--json']);
  assert.equal(imported.ok, true);
  assert.deepEqual(imported.imported.speakers, ['bomPreset']);
});

test('style get returns explicit/default/effective/source and --effective; unknown paths give STYLE_UNKNOWN_FIELD + didYouMean', () => {
  const file = writeProject('get-project', minimalDoc());
  const before = fs.readFileSync(file, 'utf8');
  const explicit = runJson(['style', 'get', file, 'speakers.A.style.bgColor', '--json']);
  assert.equal(explicit.exists, true);
  assert.equal(explicit.explicit, true);
  assert.equal(explicit.value, '#2563eb');
  assert.equal(explicit.defaultValue, '#2563eb');
  assert.equal(explicit.effectiveValue, '#2563eb');
  assert.equal(explicit.source, 'explicit');
  assert.equal(explicit.field.path, 'speakers.<id>.style.bgColor');
  assert.equal(explicit.field.affectsRender, true);

  const defaulted = runJson(['style', 'get', file, 'speakers.A.style.opacity', '--json']);
  assert.equal(defaulted.explicit, false);
  assert.equal(defaulted.value, null);
  assert.equal(defaulted.defaultValue, 0.9);
  assert.equal(defaulted.effectiveValue, 0.9);
  assert.equal(defaulted.source, 'default');
  const effective = runJson(['style', 'get', file, 'speakers.A.style.opacity', '--effective', '--json']);
  assert.equal(effective.value, 0.9);
  assert.equal(effective.explicitValue, null);
  assert.equal(effective.requestedEffective, true);

  const annotationBg = runJson(['style', 'get', file, 'speakers.ANNOTATION.style.bgColor', '--json']);
  assert.equal(annotationBg.defaultValue, '#111827');
  assert.equal(annotationBg.effectiveValue, '#111827');

  const paddingLeftDefault = runJson(['style', 'get', file, 'chatLayout.paddingLeft', '--json']);
  assert.equal(paddingLeftDefault.defaultValue, 48);

  const unknown = runJson(['style', 'get', file, 'speakers.A.style.bgcolor', '--json'], { expectStatus: 1 });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.command, 'style');
  assert.equal(unknown.error.code, 'STYLE_UNKNOWN_FIELD');
  assert.equal(unknown.error.didYouMean, 'speakers.A.style.bgColor');
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'get must not write');

  const missingStylePrefix = runJson(['style', 'get', file, 'speakers.A.bgColor', '--json'], { expectStatus: 1 });
  assert.equal(missingStylePrefix.error.code, 'STYLE_UNKNOWN_FIELD');
  assert.equal(missingStylePrefix.error.didYouMean, 'speakers.A.style.bgColor');
  const badRoot = runJson(['style', 'get', file, 'speaker.A.style.bgColor', '--json'], { expectStatus: 1 });
  assert.equal(badRoot.error.code, 'STYLE_UNKNOWN_FIELD');
  assert.ok(badRoot.error.didYouMean.startsWith('speakers'));
  const missingSpeaker = runJson(['style', 'get', file, 'speakers.Z.style.bgColor', '--json'], { expectStatus: 1 });
  assert.equal(missingSpeaker.error.code, 'STYLE_INVALID_PATH');
  const malformed = runJson(['style', 'get', file, 'speakers..style.bgColor', '--json'], { expectStatus: 1 });
  assert.equal(malformed.error.code, 'STYLE_INVALID_PATH');
});

// ---------------------------------------------------------------------------
// 3. style set / set-batch / reset
// ---------------------------------------------------------------------------
test('style set writes bare strings, JSON numbers/booleans/arrays, preserves format + unknown fields; dry-run does not write', () => {
  const doc = minimalDoc();
  const file = writeProject('set-format', doc, { indent: 4, newline: '\r\n', trailingNewline: true });
  const original = fs.readFileSync(file, 'utf8');

  const dry = runJson(['style', 'set', file, 'chatLayout.bubbleScale', '1.25', '--dry-run', '--json']);
  assert.equal(dry.ok, true);
  assert.equal(dry.action, 'set');
  assert.equal(dry.previousValue, 1);
  assert.equal(dry.value, 1.25);
  assert.equal(dry.changed, true);
  assert.equal(dry.dryRun, true);
  assert.equal(dry.valid, true);
  assert.deepEqual(dry.errors, []);
  assert.equal(dry.affectedRender, true);
  assert.equal(fs.readFileSync(file, 'utf8'), original, 'dry-run must not modify the file');

  const setColor = runJson(['style', 'set', file, 'speakers.A.style.bgColor', '#ff0000', '--json']);
  assert.equal(setColor.previousValue, '#2563eb');
  assert.equal(setColor.value, '#ff0000');
  assert.equal(setColor.changed, true);
  assert.equal(setColor.dryRun, false);
  const setBool = runJson(['style', 'set', file, 'chatLayout.compactMode', 'true', '--json']);
  assert.equal(setBool.value, true);
  const setArr = runJson(['style', 'set', file, 'background.slides[0].audioVizColors', '["#111111","#222222"]', '--json']);
  assert.deepEqual(setArr.value, ['#111111', '#222222']);
  const setStr = runJson(['style', 'set', file, 'speakers.A.name', 'Ada Lovelace', '--json']);
  assert.equal(setStr.value, 'Ada Lovelace');
  const setQuoted = runJson(['style', 'set', file, 'speakers.A.style.fontFamily', '"Segoe UI", sans-serif', '--json']);
  assert.equal(setQuoted.value, '"Segoe UI", sans-serif');
  const setNeg = runJson(['style', 'set', file, 'background.slides[1].rotation', '-30', '--json']);
  assert.equal(setNeg.value, -30);

  const written = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(written.speakers.A.style.bgColor, '#ff0000');
  assert.equal(written.chatLayout.compactMode, true);
  assert.deepEqual(written.background.slides[0].audioVizColors, ['#111111', '#222222']);
  assert.equal(written.speakers.A.name, 'Ada Lovelace');
  assert.equal(written.background.slides[1].rotation, -30);
  assert.deepEqual(written.metaNote, { preserveMe: true }, 'unknown top-level field preserved');
  assert.equal(written.speakers.A.style.borderRadius, 10, 'other fields preserved');
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.includes('\r\n'), 'CRLF preserved');
  assert.ok(text.includes('\n    "projectTitle"'), '4-space indentation preserved');
  assert.ok(text.endsWith('\r\n'), 'trailing newline preserved');

  // Setting the same value reports changed:false.
  const same = runJson(['style', 'set', file, 'speakers.A.style.bgColor', '#ff0000', '--json']);
  assert.equal(same.changed, false);
  assert.equal(same.previousValue, '#ff0000');
});

test('style set rejects unknown paths/invalid values/missing parents without modifying the file', () => {
  const file = writeProject('set-errors', minimalDoc());
  const original = fs.readFileSync(file, 'utf8');
  const failures = [
    { args: ['speakers.A.style.bgcolor', '#ff0000'], code: 'STYLE_UNKNOWN_FIELD' },
    { args: ['chatLayout.bubbleScal', '2'], code: 'STYLE_UNKNOWN_FIELD' },
    { args: ['speakers.A.style.opacity', '2'], code: 'PROJECT_INVALID_VALUE' },
    { args: ['speakers.A.style.opacity', 'not-a-number'], code: 'PROJECT_INVALID_TYPE' },
    { args: ['speakers.A.style.bgColor', 'notacolor'], code: 'PROJECT_INVALID_VALUE' },
    { args: ['chatLayout.animationStyle', 'spin'], code: 'PROJECT_INVALID_VALUE' },
    { args: ['chatLayout.trackCount', '1.5'], code: 'PROJECT_INVALID_VALUE' },
    { args: ['background.slides[0].audioVizColors', '["#111111"]'], code: 'PROJECT_INVALID_VALUE' },
    { args: ['background.slides[0].end', '0'], code: 'PROJECT_INVALID_RANGE' },
    { args: ['background.slides[0].audioVizSmoothing', '40'], code: 'PROJECT_INVALID_VALUE' },
    { args: ['speakers.Z.style.bgColor', '#fff'], code: 'STYLE_INVALID_PATH' },
    { args: ['background.slides[9].opacity', '0.5'], code: 'STYLE_INVALID_PATH' },
    { args: ['fontPresets.missing.family', 'X'], code: 'STYLE_INVALID_PATH' },
    { args: ['fontPresets.f1.filePath', '""'], code: 'PROJECT_INVALID_VALUE' },
  ];
  for (const failure of failures) {
    const json = runJson(['style', 'set', file, ...failure.args, '--json'], { expectStatus: 1 });
    assert.equal(json.ok, false, `${failure.args.join(' ')}: ok`);
    assert.equal(json.command, 'style');
    assert.equal(json.error.code, failure.code, `${failure.args.join(' ')}: code`);
    assert.equal(fs.readFileSync(file, 'utf8'), original, `${failure.args.join(' ')}: file must be unchanged`);
  }
  const typo = runJson(['style', 'set', file, 'speakers.A.style.borderRadiu', '12', '--json'], { expectStatus: 1 });
  assert.equal(typo.error.code, 'STYLE_UNKNOWN_FIELD');
  assert.equal(typo.error.didYouMean, 'speakers.A.style.borderRadius');
  const badFanout = runJson(['style', 'set', file, 'fontPresets.f1.unknown', 'x', '--json'], { expectStatus: 1 });
  assert.equal(badFanout.error.code, 'STYLE_UNKNOWN_FIELD');
});

test('style set warns on no-op / limited-scope fields but still writes', () => {
  const file = writeProject('set-noop', minimalDoc());
  const cases = [
    { path: 'speakers.A.style.scale', value: '1', code: 'PROJECT_STYLE_FIELD_NO_EFFECT' },
    { path: 'speakers.A.style.margin', value: '6', code: 'PROJECT_STYLE_FIELD_LIMITED_SCOPE' },
    { path: 'speakers.A.style.maxWidth', value: '400', code: 'PROJECT_STYLE_FIELD_LIMITED_SCOPE' },
    { path: 'speakers.A.style.animationStyle', value: 'pop', code: 'PROJECT_STYLE_FIELD_LIMITED_SCOPE' },
    { path: 'speakers.A.theme', value: 'dark', code: 'PROJECT_STYLE_FIELD_NO_EFFECT' },
    { path: 'speakers.A.preset', value: 'not-a-preset', code: 'PROJECT_STYLE_FIELD_NO_EFFECT' },
    { path: 'chatLayout.showMeta', value: 'false', code: 'PROJECT_STYLE_FIELD_NO_EFFECT' },
    { path: 'background.slides[2].fit', value: 'contain', code: 'PROJECT_STYLE_FIELD_NO_EFFECT' },
    { path: 'background.slides[2].position', value: 'left', code: 'PROJECT_STYLE_FIELD_NO_EFFECT' },
    { path: 'background.slides[0].textColor', value: '#000000', code: 'PROJECT_STYLE_FIELD_LIMITED_SCOPE' },
  ];
  for (const entry of cases) {
    // Use a fresh project per case so warnings are deterministic and isolated.
    const fresh = writeProject(`noop-${entry.path}`, minimalDoc());
    const json = runJson(['style', 'set', fresh, entry.path, entry.value, '--json']);
    assert.equal(json.ok, true, entry.path);
    assert.equal(json.changed, true, entry.path);
    assert.ok(
      json.warnings.some((warning) => warning.code === entry.code && warning.path === entry.path),
      `${entry.path}: expected warning ${entry.code}, got ${JSON.stringify(json.warnings)}`,
    );
  }
});

test('style set-batch is atomic (success, rollback on one failure, dry-run, nested patch, path-map patch, usage errors)', () => {
  const file = writeProject('batch', minimalDoc());
  const original = fs.readFileSync(file, 'utf8');

  const dry = runJson(['style', 'set-batch', file, '--json-patch', JSON.stringify({
    'speakers.A.style.bgColor': '#112233',
    'chatLayout.bubbleScale': 1.33,
  }), '--dry-run', '--json']);
  assert.equal(dry.ok, true);
  assert.equal(dry.action, 'set-batch');
  assert.equal(dry.dryRun, true);
  assert.equal(dry.changed, true);
  assert.equal(dry.changes.length, 2);
  assert.equal(fs.readFileSync(file, 'utf8'), original, 'dry-run batch must not write');

  const ok = runJson(['style', 'set-batch', file, '--json-patch', JSON.stringify({
    'speakers.A.style.bgColor': '#112233',
    'chatLayout.bubbleScale': 1.33,
    'speakers.A.style.fontWeight': 'bold',
  }), '--json']);
  assert.equal(ok.ok, true);
  assert.equal(ok.valid, true);
  assert.equal(ok.changed, true);
  assert.equal(ok.changes.length, 3);
  const written = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(written.speakers.A.style.bgColor, '#112233');
  assert.equal(written.chatLayout.bubbleScale, 1.33);
  assert.equal(written.speakers.A.style.fontWeight, 'bold');

  const nested = runJson(['style', 'set-batch', file, '--json-patch', JSON.stringify({
    chatLayout: { compactMode: true, compactSpacing: 10 },
    speakers: { A: { style: { bgColor: '#445566', borderRadius: 16 } } },
    background: { blur: 2 },
  }), '--json']);
  assert.equal(nested.ok, true);
  assert.equal(nested.changes.length, 5);
  const nestedDoc = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(nestedDoc.chatLayout.compactMode, true);
  assert.equal(nestedDoc.chatLayout.compactSpacing, 10);
  assert.equal(nestedDoc.speakers.A.style.bgColor, '#445566');
  assert.equal(nestedDoc.speakers.A.style.borderRadius, 16);
  assert.equal(nestedDoc.background.blur, 2);

  const beforeFailure = fs.readFileSync(file, 'utf8');
  const failed = runJson(['style', 'set-batch', file, '--json-patch', JSON.stringify({
    'speakers.A.style.bgColor': '#000000',
    'chatLayout.bubbleScale': 2,
    'speakers.A.style.opacity': 9,
  }), '--json'], { expectStatus: 1 });
  assert.equal(failed.ok, false);
  assert.equal(failed.error.code, 'PROJECT_INVALID_VALUE');
  assert.equal(fs.readFileSync(file, 'utf8'), beforeFailure, 'failed batch must be all-or-nothing');

  const unknownFail = runJson(['style', 'set-batch', file, '--json-patch', JSON.stringify({
    'speakers.A.style.bgColor': '#000000',
    'speakers.A.style.nope': 1,
  }), '--json'], { expectStatus: 1 });
  assert.equal(unknownFail.error.code, 'STYLE_UNKNOWN_FIELD');
  assert.equal(fs.readFileSync(file, 'utf8'), beforeFailure, 'unknown-path batch must not write');

  const badJson = runJson(['style', 'set-batch', file, '--json-patch', '{bad', '--json'], { expectStatus: 2 });
  assert.equal(badJson.error.code, 'CLI_USAGE');
  const missingPatch = runJson(['style', 'set-batch', file, '--json'], { expectStatus: 2 });
  assert.equal(missingPatch.error.code, 'CLI_USAGE');
  const wrongShape = runJson(['style', 'set-batch', file, '--json-patch', '[]', '--json'], { expectStatus: 2 });
  assert.equal(wrongShape.error.code, 'CLI_USAGE');
  assert.equal(fs.readFileSync(file, 'utf8'), beforeFailure);
});

test('style reset removes explicit value and falls back to default; no-op reset and errors behave', () => {
  const file = writeProject('reset', minimalDoc());
  const before = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(before.speakers.A.style.borderRadius, 10);
  const reset = runJson(['style', 'reset', file, 'speakers.A.style.borderRadius', '--json']);
  assert.equal(reset.ok, true);
  assert.equal(reset.action, 'reset');
  assert.equal(reset.previousValue, 10);
  assert.equal(reset.removed, true);
  assert.equal(reset.changed, true);
  assert.equal(reset.explicit, false);
  assert.equal(reset.value, null);
  assert.equal(reset.defaultValue, 28);
  assert.equal(reset.effectiveValue, 28);
  const after = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(Object.prototype.hasOwnProperty.call(after.speakers.A.style, 'borderRadius'), false);
  assert.equal(after.metaNote.preserveMe, true);

  const again = runJson(['style', 'reset', file, 'speakers.A.style.borderRadius', '--json']);
  assert.equal(again.ok, true);
  assert.equal(again.changed, false);
  assert.equal(again.removed, false);
  assert.equal(again.previousValue, null);

  const unknown = runJson(['style', 'reset', file, 'speakers.A.style.bgcolor', '--json'], { expectStatus: 1 });
  assert.equal(unknown.error.code, 'STYLE_UNKNOWN_FIELD');
  assert.equal(unknown.error.didYouMean, 'speakers.A.style.bgColor');
});

// ---------------------------------------------------------------------------
// 4. loadProject fixes and validation warnings
// ---------------------------------------------------------------------------
test('loadProject preserves background.renderStartsAtZero, merges annotation defaults for explicit type=annotation, and derives missing font family', () => {
  const doc = minimalDoc();
  doc.background.renderStartsAtZero = true;
  doc.speakers.ANNOTATION = { type: 'annotation', side: 'center', style: { textColor: '#fefefe' } };
  delete doc.fontPresets.f1.family;
  const file = writeProject('load-project', doc);
  const loaded = loadProject(file);
  assert.equal(loaded.config.background.renderStartsAtZero, true, 'renderStartsAtZero must be preserved');
  assert.equal(loaded.config.speakers.ANNOTATION.style.bgColor, '#111827');
  assert.equal(loaded.config.speakers.ANNOTATION.style.fontSize, 24);
  assert.equal(loaded.config.speakers.ANNOTATION.style.paddingX, 24);
  assert.equal(loaded.config.speakers.ANNOTATION.style.maxWidth, 720);
  assert.equal(loaded.config.speakers.ANNOTATION.style.annotationPosition, 'bottom');
  assert.equal(loaded.config.speakers.ANNOTATION.style.annotationBorderRadius, 28);
  assert.equal(loaded.config.speakers.ANNOTATION.style.textColor, '#fefefe');
  assert.equal(loaded.config.speakers.ANNOTATION.style.annotationFollowGlobalPadding, true);
  // normal speaker still merges bubble defaults
  assert.equal(loaded.config.speakers.A.style.margin, 14);
  assert.equal(loaded.config.speakers.A.style.fontSize, 12);
  // missing family derived as PomChat_Font_<sanitized id>
  assert.equal(loaded.config.fontPresets.f1.family, deriveFontPresetFamily('f1'));
  assert.equal(loaded.config.fontPresets.f1.family, 'PomChat_Font_f1');

  const validate = validateProjectDocument(doc, path.dirname(file));
  assert.equal(validate.errors.length, 0);
  assert.ok(hasWarning(validate.warnings, 'PROJECT_FONT_FAMILY_MISSING', 'fontPresets.f1.family'));
  assert.ok(validate.warnings.find((warning) => warning.code === 'PROJECT_FONT_FAMILY_MISSING').message.includes('PomChat_Font_f1'));

  // family warning is suppressed when the local font file is also missing (avoid stacking on PROJECT_MISSING_ASSET)
  const missingFontDoc = minimalDoc();
  delete missingFontDoc.fontPresets.f1.family;
  missingFontDoc.fontPresets.f1.filePath = 'assets/does-not-exist.ttf';
  const missingFontResult = validateProjectDocument(missingFontDoc, path.dirname(file));
  assert.equal(missingFontResult.errors.length, 0);
  assert.equal(missingFontResult.warnings.some((warning) => warning.code === 'PROJECT_FONT_FAMILY_MISSING'), false);
  assert.ok(hasWarning(missingFontResult.warnings, 'PROJECT_MISSING_ASSET', 'fontPresets.f1.filePath'));
});

test('validate emits unknown-field warnings with suggestions, no-op/limited-scope warnings, UI-only warnings, and keeps examples/fixtures quiet', () => {
  const doc = minimalDoc();
  doc.speakers.A.style.borderRadiu = 12;
  doc.speakers.A.style.scale = 1;
  doc.speakers.A.style.maxWidth = 400;
  doc.speakers.A.style.animationStyle = 'pop';
  doc.speakers.A.theme = 'dark';
  doc.speakers.A.preset = 'missing-preset';
  doc.speakers.A.lockPreset = true;
  doc.chatLayout.bubbleScal = 2;
  doc.chatLayout.showMeta = false;
  doc.chatLayout.showSpeakerName = true;
  doc.chatLayout.showTimestamp = true;
  doc.background.foo = 1;
  doc.background.slides[1].fit = 'contain';
  doc.background.slides[1].position = 'left';
  doc.background.slides[0].audioVizSmoothing = 40;
  doc.fontPresets.f1.badKey = 1;
  doc.ui = { themeColor: '#545454', bubbleSnapshotBackgroundBlur: 5, someUiState: true };
  doc.topLevelTypo = 1;

  const result = validateProjectDocument(doc, tmpRoot);
  const codesAt = (issuePath) => result.warnings.filter((warning) => warning.path === issuePath).map((warning) => warning.code);
  assert.ok(hasWarning(result.warnings, 'PROJECT_UNKNOWN_STYLE_FIELD', 'speakers.A.style.borderRadiu'));
  assert.match(result.warnings.find((warning) => warning.path === 'speakers.A.style.borderRadiu').message, /borderRadius/);
  assert.ok(hasWarning(result.warnings, 'PROJECT_UNKNOWN_STYLE_FIELD', 'chatLayout.bubbleScal'));
  assert.match(result.warnings.find((warning) => warning.path === 'chatLayout.bubbleScal').message, /bubbleScale/);
  assert.ok(hasWarning(result.warnings, 'PROJECT_UNKNOWN_STYLE_FIELD', 'background.foo'));
  assert.ok(hasWarning(result.warnings, 'PROJECT_UNKNOWN_STYLE_FIELD', 'fontPresets.f1.badKey'));
  assert.ok(hasWarning(result.warnings, 'PROJECT_STYLE_FIELD_NO_EFFECT', 'speakers.A.style.scale'));
  assert.ok(hasWarning(result.warnings, 'PROJECT_STYLE_FIELD_LIMITED_SCOPE', 'speakers.A.style.maxWidth'));
  assert.ok(hasWarning(result.warnings, 'PROJECT_STYLE_FIELD_LIMITED_SCOPE', 'speakers.A.style.animationStyle'));
  assert.ok(hasWarning(result.warnings, 'PROJECT_STYLE_FIELD_NO_EFFECT', 'speakers.A.theme'));
  assert.ok(hasWarning(result.warnings, 'PROJECT_STYLE_FIELD_NO_EFFECT', 'speakers.A.preset'));
  assert.ok(hasWarning(result.warnings, 'PROJECT_STYLE_FIELD_NO_EFFECT', 'speakers.A.lockPreset'));
  assert.ok(hasWarning(result.warnings, 'PROJECT_STYLE_FIELD_NO_EFFECT', 'chatLayout.showMeta'));
  assert.ok(hasWarning(result.warnings, 'PROJECT_STYLE_FIELD_NO_EFFECT', 'background.slides[1].fit'));
  assert.ok(hasWarning(result.warnings, 'PROJECT_STYLE_FIELD_NO_EFFECT', 'background.slides[1].position'));
  assert.ok(result.warnings.some((warning) => warning.code === 'PROJECT_AUDIO_VIZ_SMOOTHING_SUSPECTED_MS' && warning.path === 'background.slides[0].audioVizSmoothing'));
  assert.ok(hasWarning(result.warnings, 'PROJECT_UI_ONLY_FIELD', 'ui.themeColor'));
  // ui.bubbleSnapshot* fields are validated snapshot style fields now (not UI-only warnings).
  assert.equal(result.warnings.some((warning) => warning.path === 'ui.bubbleSnapshotBackgroundBlur'), false);
  assert.equal(result.errors.some((error) => error.path === 'ui.bubbleSnapshotBackgroundBlur'), false);
  assert.equal(result.warnings.some((warning) => warning.path === 'ui.someUiState'), false, 'unknown ui keys are not warned');
  assert.equal(result.warnings.some((warning) => warning.path === 'topLevelTypo'), false, 'unknown top-level keys are not warned');

  // No stacked warnings for normal margin in validate (examples/QA keep 0 noise); style set warns instead.
  const marginDoc = minimalDoc();
  marginDoc.speakers.A.style.margin = 4;
  const marginResult = validateProjectDocument(marginDoc, tmpRoot);
  assert.equal(marginResult.warnings.some((warning) => warning.path === 'speakers.A.style.margin'), false);
  // overlay image layer fit/position are also kept quiet in validate (QA synthetic overlay asset has position);
  // style set still reports them for every layer type.
  const overlayDoc = minimalDoc();
  overlayDoc.background.slides[1].layer = 'overlay';
  overlayDoc.background.slides[1].position = 'top';
  overlayDoc.background.slides[1].fit = 'contain';
  const overlayResult = validateProjectDocument(overlayDoc, tmpRoot);
  assert.equal(overlayResult.warnings.some((warning) => warning.path === 'background.slides[1].position'), false);
  assert.equal(overlayResult.warnings.some((warning) => warning.path === 'background.slides[1].fit'), false);

  // Existing examples and fixtures must remain warning-free (except their own intended warnings).
  const readAndValidate = (rel) => {
    const file = path.join(root, rel);
    return validateProjectDocument(JSON.parse(fs.readFileSync(file, 'utf8')), path.dirname(file));
  };
  assert.deepEqual(readAndValidate('examples/demo/demo.pomchat').warnings, []);
  for (const rel of ['examples/parity/background-video.pomchat', 'examples/parity/font.pomchat', 'examples/parity/gif.pomchat', 'examples/parity/markdown-image.pomchat', 'examples/parity/multitrack.pomchat', 'fixtures/render/tiny.pomchat', 'fixtures/valid/minimal.pomchat']) {
    assert.deepEqual(readAndValidate(rel).warnings, [], `${rel} should have zero warnings`);
  }
  assert.deepEqual(readAndValidate('fixtures/invalid/audio-viz-no-audio.pomchat').warnings.map((warning) => `${warning.code}@${warning.path}`), ['PROJECT_AUDIO_VIZ_NO_AUDIO@background.slides[0]']);
  assert.deepEqual(readAndValidate('fixtures/invalid/missing-assets.pomchat').warnings.map((warning) => warning.path).sort(), [
    'background.image', 'background.slides[0].image', 'fontPresets.f1.filePath', 'speakers.A.avatar',
  ].sort());
});

test('validate checks ui.presets / ui.annotationPresets payload shape (desktop-compatible, bare style object allowed)', () => {
  const doc = minimalDoc();
  doc.ui = {
    presets: {
      good: { style: { bgColor: '#123456', borderRadius: 12 }, avatar: '', side: 'left' },
      bare: { bgColor: '#654321' },
      badStyle: { style: { bgColor: 'notacolor' } },
    },
    annotationPresets: {
      note: { style: { annotationPosition: 'top', maxWidth: 600 } },
      bad: 'not-an-object',
    },
  };
  const result = validateProjectDocument(doc, tmpRoot);
  assert.ok(result.errors.some((issue) => issue.path === 'ui.presets.badStyle.style.bgColor'));
  assert.ok(result.errors.some((issue) => issue.path === 'ui.annotationPresets.bad'));
  assert.equal(result.errors.some((issue) => issue.path.startsWith('ui.presets.good')), false);
  assert.equal(result.errors.some((issue) => issue.path.startsWith('ui.presets.bare')), false);
});

// ---------------------------------------------------------------------------
// 5. Presets
// ---------------------------------------------------------------------------
test('style preset list/show expose built-in presets with descriptions, scope, concrete styles and layout suggestions', () => {
  const list = runJson(['style', 'preset', 'list', '--json']);
  assert.equal(list.ok, true);
  assert.equal(list.action, 'preset.list');
  assert.deepEqual(list.presets.map((preset) => preset.name), ['default', 'default-light', 'dark-glass', 'neon', 'minimal-mono', 'top-annotation']);
  for (const preset of list.presets) {
    assert.equal(preset.source, 'builtin');
    assert.ok(preset.description.length > 0);
    assert.ok(['speaker', 'annotation', 'both'].includes(preset.scope));
    if (preset.scope !== 'annotation') assert.ok(preset.style && typeof preset.style.bgColor === 'string');
    if (preset.scope !== 'speaker') assert.ok(preset.annotationStyle && typeof preset.annotationStyle.bgColor === 'string');
    assert.equal(typeof preset.layout, 'object');
  }
  const show = runJson(['style', 'preset', 'show', 'dark-glass', '--json']);
  assert.equal(show.preset.name, 'dark-glass');
  assert.equal(show.preset.source, 'builtin');
  assert.equal(show.preset.style.bgColor, '#0f172a');
  assert.equal(show.preset.annotationStyle.bgColor, '#0b1220');
  assert.equal(show.preset.layout.topFadeEnabled, true);
  // Keep the built-in preset payload shape stable (QA pins 26 speaker / 31 annotation keys).
  assert.equal(Object.keys(show.preset.style).length, 26);
  assert.equal(Object.keys(show.preset.annotationStyle).length, 31);
  assert.equal(show.preset.style.bubbleShadow, true);
  assert.equal(show.preset.style.textShadow, true);
  assert.equal(show.preset.style.nameFontWeight, '700');
  assert.equal(show.preset.style.nameFontFamily, 'system-ui');
  assert.equal(runJson(['style', 'preset', 'show', 'dark-glass', 'extra', '--json'], { expectStatus: 2 }).error.code, 'CLI_USAGE');
  const unknown = runJson(['style', 'preset', 'show', 'dark-glss', '--json'], { expectStatus: 1 });
  assert.equal(unknown.error.code, 'STYLE_UNKNOWN_PRESET');
  assert.equal(unknown.error.didYouMean, 'dark-glass');
});

test('style preset apply writes concrete style values, preset/lockPreset, supports --no-lock/--with-layout/--annotation and scope checks', () => {
  const file = writeProject('preset-apply', minimalDoc());
  const before = JSON.parse(fs.readFileSync(file, 'utf8'));

  // Without --with-layout layout stays unchanged.
  const noLayout = runJson(['style', 'preset', 'apply', file, 'dark-glass', '--speaker', 'A', '--json']);
  assert.equal(noLayout.ok, true);
  assert.equal(noLayout.action, 'preset.apply');
  assert.equal(noLayout.source, 'builtin');
  assert.deepEqual(noLayout.target, { kind: 'speaker', id: 'A' });
  assert.equal(noLayout.valid, true);
  assert.equal(noLayout.changed, true);
  assert.ok(noLayout.appliedPaths.includes('speakers.A.style.bgColor'));
  assert.ok(noLayout.appliedPaths.includes('speakers.A.preset'));
  assert.ok(noLayout.appliedPaths.includes('speakers.A.lockPreset'));
  assert.deepEqual(noLayout.appliedLayoutPaths, []);
  const after = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(after.speakers.A.style.bgColor, '#0f172a');
  assert.equal(after.speakers.A.style.textColor, '#f8fafc');
  assert.equal(after.speakers.A.style.borderColor, '#93c5fd');
  assert.equal(after.speakers.A.style.borderWidth, 1);
  assert.equal(after.speakers.A.style.borderOpacity, 0.35);
  assert.equal(after.speakers.A.preset, 'dark-glass');
  assert.equal(after.speakers.A.lockPreset, true);
  assert.equal(after.chatLayout.topFadeEnabled, before.chatLayout.topFadeEnabled, 'layout unchanged without --with-layout');
  assert.equal(after.ui, undefined, 'apply does not create ui.presets');
  assert.equal(runJson(['validate', file, '--json']).valid, true);

  // --no-lock + --with-layout
  const withLayout = runJson(['style', 'preset', 'apply', file, 'dark-glass', '--speaker', 'A', '--no-lock', '--with-layout', '--json']);
  assert.equal(withLayout.ok, true);
  assert.deepEqual(withLayout.appliedLayoutPaths, ['chatLayout.topFadeEnabled', 'chatLayout.topFadeHeight']);
  const afterLayout = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(afterLayout.speakers.A.lockPreset, false);
  assert.equal(afterLayout.chatLayout.topFadeEnabled, true);
  assert.equal(afterLayout.chatLayout.topFadeHeight, 100);

  // top-annotation cannot be applied to a normal speaker, but --annotation creates ANNOTATION.
  const beforeScope = fs.readFileSync(file, 'utf8');
  const wrongScope = runJson(['style', 'preset', 'apply', file, 'top-annotation', '--speaker', 'A', '--json'], { expectStatus: 1 });
  assert.equal(wrongScope.error.code, 'STYLE_PRESET_SCOPE');
  assert.equal(fs.readFileSync(file, 'utf8'), beforeScope, 'rejected apply must not write');

  const annot = runJson(['style', 'preset', 'apply', file, 'top-annotation', '--annotation', '--json']);
  assert.equal(annot.ok, true);
  assert.deepEqual(annot.target, { kind: 'annotation', id: 'ANNOTATION' });
  assert.equal(annot.valid, true);
  const afterAnnot = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(afterAnnot.speakers.ANNOTATION.type, 'annotation');
  assert.equal(afterAnnot.speakers.ANNOTATION.style.annotationPosition, 'top');
  assert.equal(afterAnnot.speakers.ANNOTATION.style.maxWidth, 840);
  assert.equal(afterAnnot.speakers.ANNOTATION.preset, 'top-annotation');
  assert.equal(afterAnnot.speakers.ANNOTATION.lockPreset, true);
  assert.equal(runJson(['validate', file, '--json']).valid, true);

  const usageBoth = runJson(['style', 'preset', 'apply', file, 'default', '--speaker', 'A', '--annotation', '--json'], { expectStatus: 2 });
  assert.equal(usageBoth.error.code, 'CLI_USAGE');
  const usageNone = runJson(['style', 'preset', 'apply', file, 'default', '--json'], { expectStatus: 2 });
  assert.equal(usageNone.error.code, 'CLI_USAGE');
  const unknownPreset = runJson(['style', 'preset', 'apply', file, 'dark-glss', '--speaker', 'A', '--json'], { expectStatus: 1 });
  assert.equal(unknownPreset.error.code, 'STYLE_UNKNOWN_PRESET');
  assert.equal(unknownPreset.error.didYouMean, 'dark-glass');
});

test('preset save/export/apply include all catalog defaults (bubbleShadow/textShadow/nameFontWeight/nameFontFamily) for speaker and annotation', () => {
  const catalogStyleDefaults = Object.fromEntries(STYLE_FIELDS_BY_DOMAIN.style.map((entry) => [entry.key, entry.default]));
  const required = ['bubbleShadow', 'textShadow', 'nameFontWeight', 'nameFontFamily'];
  const doc = minimalDoc();
  for (const key of required) delete doc.speakers.A.style[key];
  delete doc.speakers.ANNOTATION.style.nameFontFamily;
  delete doc.speakers.ANNOTATION.style.nameFontWeight;
  delete doc.speakers.ANNOTATION.style.bubbleShadow;
  delete doc.speakers.ANNOTATION.style.textShadow;
  const file = writeProject('preset-defaults', doc);

  const savedSpeaker = runJson(['style', 'preset', 'save', file, 'guard', '--speaker', 'A', '--json']);
  assert.equal(savedSpeaker.ok, true);
  assert.equal(savedSpeaker.overwritten, false);
  const savedAnnotation = runJson(['style', 'preset', 'save', file, 'note-guard', '--annotation', '--json']);
  assert.equal(savedAnnotation.ok, true);
  const afterSave = JSON.parse(fs.readFileSync(file, 'utf8'));
  const speakerStyle = afterSave.ui.presets.guard.style;
  const annotationStyle = afterSave.ui.annotationPresets['note-guard'].style;
  for (const key of Object.keys(DEFAULT_BUBBLE_STYLE)) {
    assert.ok(Object.prototype.hasOwnProperty.call(speakerStyle, key), `saved speaker preset must contain default key ${key}`);
  }
  for (const key of Object.keys(DEFAULT_ANNOTATION_STYLE)) {
    assert.ok(Object.prototype.hasOwnProperty.call(annotationStyle, key), `saved annotation preset must contain default key ${key}`);
  }
  for (const key of required) {
    assert.deepEqual(speakerStyle[key], catalogStyleDefaults[key], `saved speaker preset ${key}`);
    assert.deepEqual(annotationStyle[key], catalogStyleDefaults[key], `saved annotation preset ${key}`);
  }
  // Existing explicit values are preserved; defaults fill the rest.
  assert.equal(speakerStyle.bgColor, '#2563eb');
  assert.equal(annotationStyle.textColor, '#ffffff');
  assert.equal(runJson(['validate', file, '--json']).valid, true);

  const exportPath = path.join(tmpRoot, 'preset-defaults-export.json');
  const exported = runJson(['style', 'preset', 'export', file, '-o', exportPath, '--json']);
  assert.equal(exported.ok, true);
  const exportData = JSON.parse(fs.readFileSync(exportPath, 'utf8'));
  for (const key of Object.keys(DEFAULT_BUBBLE_STYLE)) {
    assert.ok(Object.prototype.hasOwnProperty.call(exportData.speakers.guard.style, key), `exported speaker preset must contain ${key}`);
  }
  for (const key of required) {
    assert.deepEqual(exportData.speakers.guard.style[key], catalogStyleDefaults[key], `exported speaker preset ${key}`);
    assert.deepEqual(exportData.annotations['note-guard'].style[key], catalogStyleDefaults[key], `exported annotation preset ${key}`);
  }

  // Import + apply a project preset: resulting speaker style and annotation style include the four defaults.
  const cleanDoc = {
    projectTitle: 'Preset Defaults Clean',
    fps: 10,
    dimensions: { width: 200, height: 120 },
    exportRange: { start: 0, end: 2 },
    audioPath: '',
    background: { image: '', slides: [] },
    speakers: {
      A: { name: 'A', side: 'left', type: 'speaker', style: { bgColor: '#2563eb', textColor: '#ffffff' } },
      B: { name: 'B', side: 'right', type: 'speaker', style: { bgColor: '#f8fafc', textColor: '#0f172a' } },
      ANNOTATION: { name: 'Note', side: 'center', type: 'annotation', style: { textColor: '#ffffff' } },
    },
    content: [],
  };
  const clean = writeProject('preset-defaults-clean', cleanDoc);
  const imported = runJson(['style', 'preset', 'import', clean, exportPath, '--json']);
  assert.equal(imported.ok, true);
  const applySpeaker = runJson(['style', 'preset', 'apply', clean, 'guard', '--speaker', 'B', '--json']);
  assert.equal(applySpeaker.ok, true);
  assert.equal(applySpeaker.source, 'project');
  assert.equal(applySpeaker.valid, true);
  const applyAnnotation = runJson(['style', 'preset', 'apply', clean, 'note-guard', '--annotation', '--json']);
  assert.equal(applyAnnotation.ok, true);
  assert.equal(applyAnnotation.valid, true);
  const appliedDoc = JSON.parse(fs.readFileSync(clean, 'utf8'));
  for (const key of required) {
    assert.deepEqual(appliedDoc.speakers.B.style[key], catalogStyleDefaults[key], `applied speaker preset ${key}`);
    assert.deepEqual(appliedDoc.speakers.ANNOTATION.style[key], catalogStyleDefaults[key], `applied annotation preset ${key}`);
  }
  const cleanValidation = runJson(['validate', clean, '--json']);
  assert.equal(cleanValidation.valid, true);
  assert.deepEqual(cleanValidation.warnings, []);

  // Built-in apply also merges the complete context defaults.
  const builtinFile = writeProject('preset-defaults-builtin', cleanDoc);
  runJson(['style', 'preset', 'apply', builtinFile, 'default', '--speaker', 'B', '--json']);
  runJson(['style', 'preset', 'apply', builtinFile, 'top-annotation', '--annotation', '--json']);
  const builtinDoc = JSON.parse(fs.readFileSync(builtinFile, 'utf8'));
  for (const key of required) {
    assert.deepEqual(builtinDoc.speakers.B.style[key], catalogStyleDefaults[key], `builtin-applied speaker ${key}`);
    assert.deepEqual(builtinDoc.speakers.ANNOTATION.style[key], catalogStyleDefaults[key], `builtin-applied annotation ${key}`);
  }
  const builtinValidation = runJson(['validate', builtinFile, '--json']);
  assert.equal(builtinValidation.valid, true);
  assert.deepEqual(builtinValidation.warnings, []);
});

test('style preset save/export/import round-trips desktop format and supports desktop preset source formats', () => {
  const file = writeProject('preset-source', minimalDoc());
  // Apply a builtin + save current speaker as a project preset.
  runJson(['style', 'preset', 'apply', file, 'neon', '--speaker', 'A', '--json']);
  const savedSpeaker = runJson(['style', 'preset', 'save', file, 'my-speaker', '--speaker', 'A', '--json']);
  assert.equal(savedSpeaker.collection, 'ui.presets');
  assert.equal(savedSpeaker.overwritten, false);
  assert.equal(savedSpeaker.valid, true);
  const savedAnnot = runJson(['style', 'preset', 'save', file, 'my-note', '--annotation', '--json']);
  assert.equal(savedAnnot.collection, 'ui.annotationPresets');
  const savedDoc = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(savedDoc.ui.presets['my-speaker'].style.bgColor, '#1e1b4b');
  assert.equal(savedDoc.ui.presets['my-speaker'].side, 'left');
  assert.equal(savedDoc.ui.annotationPresets['my-note'].style.annotationPosition, 'bottom');
  assert.equal(runJson(['validate', file, '--json']).valid, true);

  const exportPath = path.join(tmpRoot, 'exported-presets.json');
  const exported = runJson(['style', 'preset', 'export', file, '-o', exportPath, '--json']);
  assert.equal(exported.ok, true);
  assert.equal(exported.action, 'preset.export');
  assert.deepEqual(exported.speakers, ['my-speaker', 'neon']);
  assert.ok(exported.annotations.includes('my-note'));
  const exportFile = JSON.parse(fs.readFileSync(exportPath, 'utf8'));
  assert.equal(typeof exportFile.speakers['my-speaker'].style.bgColor, 'string');
  assert.equal(typeof exportFile.annotations['my-note'].style.annotationTextAlign, 'string');

  // Import into a fresh project -> desktop export shape.
  const target = writeProject('preset-target', minimalDoc());
  const imported = runJson(['style', 'preset', 'import', target, exportPath, '--json']);
  assert.equal(imported.ok, true);
  assert.equal(imported.action, 'preset.import');
  assert.ok(imported.imported.speakers.includes('my-speaker'));
  assert.ok(imported.imported.speakers.includes('neon'));
  assert.ok(imported.imported.annotations.includes('my-note'));
  assert.equal(imported.valid, true);
  const targetDoc = JSON.parse(fs.readFileSync(target, 'utf8'));
  assert.equal(targetDoc.ui.presets['my-speaker'].style.bgColor, '#1e1b4b');
  assert.equal(targetDoc.ui.annotationPresets['my-note'].style.annotationPosition, 'bottom');

  // Project preset is resolvable by apply and listed when a project is passed.
  const listed = runJson(['style', 'preset', 'list', target, '--json']);
  assert.ok(listed.presets.some((preset) => preset.name === 'my-speaker' && preset.source === 'project'));
  const applied = runJson(['style', 'preset', 'apply', target, 'my-speaker', '--speaker', 'A', '--json']);
  assert.equal(applied.source, 'project');
  assert.equal(applied.valid, true);
  const appliedDoc = JSON.parse(fs.readFileSync(target, 'utf8'));
  assert.equal(appliedDoc.speakers.A.style.bgColor, '#1e1b4b');
  assert.equal(appliedDoc.speakers.A.preset, 'my-speaker');
  assert.equal(runJson(['validate', target, '--json']).valid, true);

  // Desktop preset file with ui.presets/ui.annotationPresets.
  const desktopFile = path.join(tmpRoot, 'desktop-presets.json');
  fs.writeFileSync(desktopFile, `${JSON.stringify({
    ui: {
      presets: { UIOne: { style: { bgColor: '#0a0b0c' }, avatar: '', side: 'right' } },
      annotationPresets: { UINote: { style: { bgColor: '#101112' } } },
    },
  }, null, 2)}\n`, 'utf8');
  const target2 = writeProject('preset-target-2', minimalDoc());
  const desktopImport = runJson(['style', 'preset', 'import', target2, desktopFile, '--json']);
  assert.equal(desktopImport.ok, true);
  assert.ok(desktopImport.imported.speakers.includes('UIOne'));
  assert.ok(desktopImport.imported.annotations.includes('UINote'));
  // Duplicate import gets a deduped suffix (desktop behavior).
  const desktopImport2 = runJson(['style', 'preset', 'import', target2, desktopFile, '--json']);
  assert.ok(desktopImport2.imported.speakers.includes('UIOne (2)'));

  // Top-level annotations map (desktop collectImportedPresets accepts it when ui.annotationPresets is absent).
  const legacyFile = path.join(tmpRoot, 'legacy-annotations.json');
  fs.writeFileSync(legacyFile, `${JSON.stringify({
    annotations: { LegacyNote: { style: { bgColor: '#202122' } } },
  }, null, 2)}\n`, 'utf8');
  const legacyImport = runJson(['style', 'preset', 'import', target2, legacyFile, '--json']);
  assert.ok(legacyImport.imported.annotations.includes('LegacyNote'));

  // Top-level .pomchat-like speakers/annotations import.
  const pomchatLike = path.join(tmpRoot, 'pomchat-like.json');
  fs.writeFileSync(pomchatLike, `${JSON.stringify({
    speakers: {
      Bob: { name: 'Bob', side: 'right', style: { bgColor: '#334455' } },
      ANNOTATION: { name: 'Note', type: 'annotation', style: { annotationPosition: 'top' } },
    },
  }, null, 2)}\n`, 'utf8');
  const target3 = writeProject('preset-target-3', minimalDoc());
  const pomImport = runJson(['style', 'preset', 'import', target3, pomchatLike, '--json']);
  assert.equal(pomImport.ok, true);
  assert.ok(pomImport.imported.speakers.includes('Bob'));
  assert.ok(pomImport.imported.annotations.includes('Note'));

  const invalidFile = path.join(tmpRoot, 'bad-presets.json');
  fs.writeFileSync(invalidFile, '[]', 'utf8');
  const badImport = runJson(['style', 'preset', 'import', target3, invalidFile, '--json'], { expectStatus: 1 });
  assert.equal(badImport.error.code, 'STYLE_PRESET_FILE_INVALID');
  const missingFile = runJson(['style', 'preset', 'import', target3, path.join(tmpRoot, 'nope.json'), '--json'], { expectStatus: 1 });
  assert.equal(missingFile.error.code, 'PROJECT_NOT_FOUND');
});

// ---------------------------------------------------------------------------
// 6. CLI envelope / exit codes / help
// ---------------------------------------------------------------------------
test('style CLI follows single-JSON envelopes and 0/1/2 exit codes; help lists style commands', () => {
  const file = writeProject('cli-contract', minimalDoc());
  const before = fs.readFileSync(file, 'utf8');

  const preJson = runJson(['--json', 'style', 'get', file, 'speakers.A.style.bgColor'], { expectStatus: 0 });
  assert.equal(preJson.ok, true);
  assert.equal(preJson.command, 'style');

  const unknownAction = runJson(['--json', 'style', 'bogus'], { expectStatus: 2 });
  assert.equal(unknownAction.ok, false);
  assert.equal(unknownAction.command, 'style');
  assert.equal(unknownAction.error.code, 'CLI_USAGE');

  const unknownOption = runJson(['style', 'list', '--out', 'x.json', '--json'], { expectStatus: 2 });
  assert.equal(unknownOption.error.code, 'CLI_USAGE');

  const badUsage = runJson(['style', 'get', file, '--json'], { expectStatus: 2 });
  assert.equal(badUsage.error.code, 'CLI_USAGE');

  const missingFile = runJson(['style', 'get', path.join(tmpRoot, 'missing.pomchat'), 'speakers.A.style.bgColor', '--json'], { expectStatus: 1 });
  assert.equal(missingFile.error.code, 'PROJECT_NOT_FOUND');
  assert.equal(fs.readFileSync(file, 'utf8'), before);

  const humanHelp = runCli(['--help']).stdout;
  assert.match(humanHelp, /pomchat style list/);
  assert.match(humanHelp, /pomchat style preset/);

  const humanSet = runCli(['style', 'set', file, 'speakers.A.style.bgColor', '#abcdef']);
  assert.match(humanSet.stdout, /Set .*\.pomchat/);
  assert.match(humanSet.stdout, /speakers\.A\.style\.bgColor/);
  const humanList = runCli(['style', 'list', '--domain', 'speaker']);
  assert.match(humanList.stdout, /speaker: 8 fields/);
  const humanGet = runCli(['style', 'get', file, 'speakers.A.style.bgColor']);
  assert.match(humanGet.stdout, /affects render: yes/);
});

// ---------------------------------------------------------------------------
// 7. ui.bubbleSnapshot* (snapshot / long-image domain)
// ---------------------------------------------------------------------------
test('ui.bubbleSnapshot* fields are listable/gettable/settable/resettable with validation', () => {
  const file = writeProject('snapshot-style', minimalDoc());
  const before = fs.readFileSync(file, 'utf8');

  const catalog = runJson(['style', 'list', '--domain', 'snapshot', '--json']);
  assert.equal(catalog.ok, true);
  assert.deepEqual(Object.keys(catalog.domains), ['snapshot']);
  assert.equal(catalog.domains.snapshot.fields.length, 10);
  assert.ok(catalog.domains.snapshot.fields.every((field) => field.path.startsWith('ui.bubbleSnapshot')));

  const listFile = runJson(['style', 'list', file, '--domain', 'snapshot', '--json']);
  assert.equal(listFile.items.length, 10);
  const modeItem = listFile.items.find((item) => item.path === 'ui.bubbleSnapshotBackgroundMode');
  assert.equal(modeItem.explicit, false);
  assert.equal(modeItem.default, 'project');
  assert.equal(modeItem.effective, 'project');
  assert.equal(modeItem.affectsRender, true);
  assert.equal(listFile.items.find((item) => item.path === 'ui.bubbleSnapshotExportScale').default, 1);

  const effective = runJson(['style', 'get', file, 'ui.bubbleSnapshotBackgroundMode', '--effective', '--json']);
  assert.equal(effective.explicit, false);
  assert.equal(effective.value, 'project');
  assert.equal(effective.defaultValue, 'project');
  assert.equal(effective.field.domain, 'snapshot');
  assert.equal(effective.field.path, 'ui.bubbleSnapshotBackgroundMode');
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'get/list must not write');

  const setMode = runJson(['style', 'set', file, 'ui.bubbleSnapshotBackgroundMode', 'transparent', '--json']);
  assert.equal(setMode.ok, true);
  assert.equal(setMode.path, 'ui.bubbleSnapshotBackgroundMode');
  assert.equal(setMode.value, 'transparent');
  assert.equal(setMode.changed, true);
  assert.equal(setMode.valid, true);
  assert.equal(setMode.affectedRender, true);
  assert.equal(setMode.warnings.some((warning) => warning.code === 'PROJECT_UI_ONLY_FIELD'), false);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).ui.bubbleSnapshotBackgroundMode, 'transparent');

  const setBatch = runJson([
    'style', 'set-batch', file, '--json-patch',
    JSON.stringify({ 'ui.bubbleSnapshotBackgroundColor': '#112233', 'ui.bubbleSnapshotExportScale': 1.5, 'ui.bubbleSnapshotBackgroundBlur': 12 }),
    '--json',
  ]);
  assert.equal(setBatch.ok, true);
  assert.equal(setBatch.changed, true);
  const written = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(written.ui.bubbleSnapshotBackgroundColor, '#112233');
  assert.equal(written.ui.bubbleSnapshotExportScale, 1.5);
  assert.equal(written.ui.bubbleSnapshotBackgroundBlur, 12);
  assert.equal(written.metaNote.preserveMe, true, 'unknown fields preserved');

  const beforeInvalid = fs.readFileSync(file, 'utf8');
  const badEnum = runJson(['style', 'set', file, 'ui.bubbleSnapshotBackgroundMode', 'neon', '--json'], { expectStatus: 1 });
  assert.equal(badEnum.error.code, 'PROJECT_INVALID_VALUE');
  assert.equal(badEnum.error.path, 'ui.bubbleSnapshotBackgroundMode');
  const badRange = runJson(['style', 'set', file, 'ui.bubbleSnapshotExportScale', '9', '--json'], { expectStatus: 1 });
  assert.equal(badRange.error.code, 'PROJECT_INVALID_VALUE');
  assert.equal(badRange.error.path, 'ui.bubbleSnapshotExportScale');
  const badColor = runJson(['style', 'set', file, 'ui.bubbleSnapshotBackgroundColor', 'notacolor', '--json'], { expectStatus: 1 });
  assert.equal(badColor.error.code, 'PROJECT_INVALID_VALUE');
  const badType = runJson(['style', 'set', file, 'ui.bubbleSnapshotBackgroundBlur', '"thick"', '--json'], { expectStatus: 1 });
  assert.equal(badType.error.code, 'PROJECT_INVALID_TYPE');
  assert.equal(fs.readFileSync(file, 'utf8'), beforeInvalid, 'invalid style set must not write');

  const typo = runJson(['style', 'set', file, 'ui.bubbleSnapshotBackgroundColr', '#000000', '--json'], { expectStatus: 1 });
  assert.equal(typo.error.code, 'STYLE_UNKNOWN_FIELD');
  assert.equal(typo.error.didYouMean, 'ui.bubbleSnapshotBackgroundColor');
  const uiOther = runJson(['style', 'get', file, 'ui.themeColor', '--json'], { expectStatus: 1 });
  assert.equal(uiOther.error.code, 'STYLE_UNKNOWN_FIELD');
  const rootSuggestion = runJson(['style', 'get', file, 'bubbleSnapshotBackgroundMode', '--json'], { expectStatus: 1 });
  assert.equal(rootSuggestion.error.didYouMean, 'ui.bubbleSnapshotBackgroundMode');

  const reset = runJson(['style', 'reset', file, 'ui.bubbleSnapshotBackgroundMode', '--json']);
  assert.equal(reset.ok, true);
  assert.equal(reset.changed, true);
  assert.equal(reset.removed, true);
  assert.equal(reset.explicit, false);
  assert.equal(reset.effectiveValue, 'project');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).ui.bubbleSnapshotBackgroundMode, undefined);

  // validate: wrong types/ranges/enums produce errors at exact ui.<field> paths; no UI-only warning.
  const badDoc = minimalDoc();
  badDoc.ui = {
    bubbleSnapshotBackgroundMode: 'bogus',
    bubbleSnapshotBackgroundBlur: 99,
    bubbleSnapshotExportScale: 'x',
    bubbleSnapshotCustomBackgroundImage: 'assets/missing-bg.png',
    themeColor: '#545454',
  };
  const validated = validateProjectDocument(badDoc, tmpRoot);
  const errPaths = new Set(validated.errors.map((issue) => issue.path));
  assert.ok(errPaths.has('ui.bubbleSnapshotBackgroundMode'));
  assert.ok(errPaths.has('ui.bubbleSnapshotBackgroundBlur'));
  assert.ok(errPaths.has('ui.bubbleSnapshotExportScale'));
  assert.ok(validated.warnings.some((warning) => warning.code === 'PROJECT_MISSING_ASSET' && warning.path === 'ui.bubbleSnapshotCustomBackgroundImage'));
  assert.ok(validated.warnings.some((warning) => warning.code === 'PROJECT_UI_ONLY_FIELD' && warning.path === 'ui.themeColor'));
  assert.equal(validated.warnings.some((warning) => warning.path.startsWith('ui.bubbleSnapshot') && warning.code === 'PROJECT_UI_ONLY_FIELD'), false);
});
