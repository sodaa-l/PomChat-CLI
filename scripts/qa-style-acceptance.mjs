#!/usr/bin/env node
// Independent QA acceptance for the style-control surface (commit: style catalog + `pomchat style`).
// Run: node scripts/qa-style-acceptance.mjs
// Writes only under .tmp/qa/style/run (plus reads examples/fixtures/docs). Uses an isolated cache.
// Renders a small set of 320x180 stills (and 160x90 background-video stills) to verify render effects.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'bin', 'pomchat.mjs');
const qaRoot = path.join(root, '.tmp', 'qa', 'style');
const runDir = path.join(qaRoot, 'run');
const cacheDir = path.join(qaRoot, 'cache');
const projectDir = path.join(runDir, 'project');
const assetsDir = path.join(projectDir, 'assets');
const outDir = path.join(runDir, 'out');
fs.rmSync(runDir, { recursive: true, force: true });
for (const dir of [cacheDir, projectDir, assetsDir, outDir]) fs.mkdirSync(dir, { recursive: true });

const results = [];
const metrics = {};
let sectionName = '';
const firstLines = (text, n = 3) => String(text || '').split(/\r?\n/).filter(Boolean).slice(0, n).join(' | ');

const startSection = (name) => {
  sectionName = name;
  console.log(`\n== ${name} ==`);
};
const pass = (name, note = '') => {
  results.push({ section: sectionName, status: 'PASS', name });
  console.log(`  PASS  ${name}${note ? ` (${note})` : ''}`);
};
const fail = (name, error) => {
  const message = error instanceof Error ? error.message : String(error);
  results.push({ section: sectionName, status: 'FAIL', name, error: message });
  console.log(`  FAIL  ${name}\n        ${firstLines(message, 8)}`);
};
const check = (name, fn) => {
  const started = Date.now();
  try {
    const note = fn();
    pass(name, note || `${Date.now() - started}ms`);
  } catch (error) {
    fail(name, error);
  }
};
// Known contract/doc defect: expects the fixed behavior; while broken, records KNOWN instead of failing.
const known = (id, name, fn) => {
  try {
    fn();
    pass(`${id} ${name}`, 'no longer reproduces; remove known marker');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    results.push({ section: sectionName, status: 'KNOWN', id, name, error: message });
    console.log(`  KNOWN ${id} ${name}\n        ${firstLines(message, 5)}`);
  }
};

const runCli = (args, { cwd = root, timeout = 120000 } = {}) => {
  const started = Date.now();
  const res = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: 'utf8',
    timeout,
    env: { ...process.env, POMCHAT_CACHE_DIR: cacheDir },
  });
  if (res.error) throw res.error;
  return { args, status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '', durationMs: Date.now() - started };
};
const runTool = (command, args) => {
  const res = spawnSync(command, args, { encoding: 'utf8', timeout: 120000 });
  if (res.error) throw new Error(`${command} failed to start: ${res.error.message}`);
  if (res.status !== 0) throw new Error(`${command} exited ${res.status}: ${res.stderr}`);
  return res;
};
const esc = (res) => `pomchat ${res.args.join(' ')} -> exit ${res.status}\nstdout: ${firstLines(res.stdout, 3)}\nstderr: ${firstLines(res.stderr, 2)}`;
const assertExit = (res, expected, label) => assert.equal(res.status, expected, `${label}: expected exit ${expected}, got ${res.status}\n${esc(res)}`);
const parseSingleJson = (res, label) => {
  const text = res.stdout.trim();
  assert.ok(text.startsWith('{') && text.endsWith('}'), `${label}: --json stdout must be exactly one JSON object, got:\n${res.stdout.slice(0, 500)}`);
  try {
    return JSON.parse(text);
  } catch (error) {
    assert.fail(`${label}: invalid JSON on stdout (${error.message}):\n${res.stdout.slice(0, 500)}`);
  }
};
const runJson = (args, expectedStatus = 0, options = {}) => {
  const res = runCli(args, options);
  assertExit(res, expectedStatus, args.join(' '));
  const json = parseSingleJson(res, args.join(' '));
  return { res, json };
};
const md5File = (file) => crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex');
const readPngSize = (file) => {
  const buffer = fs.readFileSync(file);
  assert.equal(buffer.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${file}: not a PNG`);
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
};
const findItem = (items, fieldPath) => {
  const item = items.find((entry) => entry.path === fieldPath);
  assert.ok(item, `style list items missing ${fieldPath}`);
  return item;
};
const issueAt = (issues, code, issuePath, messagePattern = null) => {
  const issue = issues.find((entry) => entry.code === code && (issuePath === undefined || entry.path === issuePath));
  assert.ok(issue, `expected ${code} at ${issuePath}, got ${JSON.stringify(issues.map((i) => `${i.code}@${i.path}`))}`);
  if (messagePattern) assert.match(issue.message, messagePattern);
  return issue;
};
const noIssueAt = (issues, code, issuePath) => {
  const issue = issues.find((entry) => entry.code === code && entry.path === issuePath);
  assert.equal(issue, undefined, `unexpected ${code} at ${issuePath}: ${issue?.message}`);
};

// ---------- 0. assets + synthetic project ----------
startSection('0. Synthetic assets and project');
const fontSource = path.join(root, 'examples', 'parity', 'fonts', 'JetBrainsMono.ttf');
const bgVideoSource = path.join(root, 'examples', 'parity', 'assets', 'bg-video.mp4');
check('synthesize own assets (ffmpeg PNG + AAC) and copy font/background-video fixtures', () => {
  assert.ok(fs.existsSync(fontSource), 'JetBrainsMono.ttf should exist');
  assert.ok(fs.existsSync(bgVideoSource), 'bg-video.mp4 should exist');
  runTool('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'gradients=s=320x180:c0=0x1d4ed8:c1=0x0f172a:d=1', '-frames:v', '1', path.join(assetsDir, 'bg.png')]);
  runTool('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.2,volume=0.3', '-c:a', 'aac', '-b:a', '64k', path.join(assetsDir, 'audio.m4a')]);
  fs.copyFileSync(fontSource, path.join(assetsDir, 'JetBrainsMono.ttf'));
  fs.copyFileSync(bgVideoSource, path.join(assetsDir, 'bg-video.mp4'));
  assert.ok(fs.statSync(path.join(assetsDir, 'bg.png')).size > 1000);
  assert.ok(fs.statSync(path.join(assetsDir, 'audio.m4a')).size > 1000);
});

const baseDoc = () => ({
  projectId: 'qa-style-acceptance',
  projectTitle: 'QA Style Acceptance',
  fps: 10,
  dimensions: { width: 320, height: 180 },
  chatLayout: {
    paddingTop: 0,
    paddingBottom: 10,
    paddingX: 12,
    paddingLeft: 12,
    paddingRight: 12,
    bubbleScale: 0.55,
    bubbleMaxWidthPercent: 70,
    bubbleLineHeight: 1.2,
    avatarSize: 28,
    speakerNameSize: 11,
    timestampSize: 8,
    animationStyle: 'none',
    animationDuration: 0,
    maxVisibleBubbles: 3,
    showAvatar: false,
    showSpeakerName: true,
    showTimestamp: true,
    interruptionEnabled: false,
    showMeta: true,
    compactMode: false,
    compactSpacing: 8,
    independentTracksEnabled: false,
    trackCount: 1,
  },
  background: {
    image: 'assets/bg.png',
    blur: 0,
    brightness: 1,
    fit: 'cover',
    position: 'center',
    slides: [
      {
        id: 'viz',
        type: 'audio-viz',
        layer: 'background',
        start: 0,
        end: 1.2,
        audioVizMode: 'spectrum',
        audioVizColorMode: 'solid',
        audioVizColor: '#ED7E96',
        audioVizBars: 24,
        audioVizGain: 5,
        audioVizSmoothing: 0.04,
        audioVizWidth: 220,
        audioVizHeight: 30,
        audioVizAlignment: 'bottom',
        inheritBackgroundFilters: false,
        opacity: 1,
        scale: 1,
        offsetY: 50,
      },
      {
        id: 'title',
        type: 'text',
        layer: 'overlay',
        start: 0,
        end: 1.2,
        text: 'STYLE QA',
        fontSize: 24,
        textColor: '#f8fafc',
        textAlign: 'center',
        fontWeight: '700',
        offsetY: -40,
        opacity: 1,
        scale: 1,
      },
    ],
  },
  audioPath: 'assets/audio.m4a',
  exportRange: { start: 0, end: 1.2 },
  exportFormat: 'mp4',
  exportQuality: 'fast',
  exportHardware: 'cpu',
  exportParallelSegments: false,
  fontPresets: {
    qaFont: {
      id: 'qaFont',
      name: 'QA Font',
      family: 'PomChat_Font_Disabled',
      filePath: 'assets/JetBrainsMono.ttf',
      weight: '400',
      style: 'normal',
    },
  },
  speakers: {
    A: {
      name: 'Ada',
      avatar: '',
      side: 'left',
      type: 'speaker',
      showAvatar: false,
      style: {
        bgColor: '#2563eb',
        textColor: '#ffffff',
        nameColor: '#ffffff',
        borderRadius: 14,
        opacity: 0.92,
        borderWidth: 0,
        paddingX: 10,
        paddingY: 6,
        shadowSize: 1,
        fontSize: 20,
        fontWeight: 'normal',
        fontFamily: '"PomChat_Font_qaFont", sans-serif',
        nameFontFamily: '"PomChat_Font_qaFont", sans-serif',
        margin: 4,
      },
    },
    B: {
      name: 'Bob',
      avatar: '',
      side: 'right',
      type: 'speaker',
      showAvatar: false,
      style: {
        bgColor: '#f8fafc',
        textColor: '#0f172a',
        borderRadius: 14,
        opacity: 0.95,
        paddingX: 10,
        paddingY: 6,
        fontSize: 20,
        fontWeight: 'normal',
      },
    },
    ANNOTATION: {
      name: 'Note',
      side: 'center',
      type: 'annotation',
      showAvatar: false,
      style: { textColor: '#ffffff' },
    },
  },
  content: [
    { start: 0.1, end: 0.7, speaker: 'A', type: 'text', text: 'Style **QA**', visible: true, clearBubblesBefore: false },
    { start: 0.65, end: 1.1, speaker: 'B', type: 'text', text: 'Right bubble', visible: true, clearBubblesBefore: false },
    { start: 0.35, end: 0.9, speaker: 'ANNOTATION', type: 'text', text: 'note', visible: true, clearBubblesBefore: false },
  ],
  customUnknownTopField: { keep: [1, 2, 3] },
});

let caseSeq = 0;
const writeProject = (name, doc, { raw = null } = {}) => {
  const file = path.join(projectDir, `${String(++caseSeq).padStart(3, '0')}-${name}.pomchat`);
  fs.writeFileSync(file, raw !== null ? raw : `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
  return file;
};
const copyBase = (name, mutate = null) => {
  const doc = baseDoc();
  if (mutate) mutate(doc);
  return writeProject(name, doc);
};
const projectBytes = (file) => fs.readFileSync(file);
const baseFile = writeProject('qa-base', baseDoc());

startSection('1. Catalog <-> schema <-> STYLE_REFERENCE consistency');
let catalog = null;
let schema = null;
const domainDefs = {
  speaker: { def: 'speaker', exclude: ['style'] },
  style: { def: 'speakerStyle', exclude: [] },
  layout: { def: 'chatLayout', exclude: [] },
  background: { def: 'background', exclude: ['slides'] },
  slide: { def: 'slide', exclude: [] },
  font: { def: 'fontPreset', exclude: [] },
  snapshot: { ui: true, prefix: 'bubbleSnapshot' },
};
const styleDomains = ['speaker', 'style', 'layout', 'background', 'slide', 'font', 'snapshot'];
const fieldMap = () => {
  const map = new Map();
  for (const domain of styleDomains) {
    for (const field of catalog.domains[domain].fields) map.set(`${domain}.${field.key}`, field);
  }
  return map;
};

check('style list --json exposes 141 fields (8/35/27/7/48/6/10) + 7 Markdown entries, metadata and notes', () => {
  const { res, json } = runJson(['style', 'list', '--json']);
  metrics.styleList = res.durationMs;
  catalog = json;
  assert.equal(json.ok, true);
  assert.equal(json.command, 'style');
  assert.equal(json.action, 'list');
  assert.equal(json.fieldCount, 141);
  assert.equal(json.markdownCount, 7);
  assert.equal(json.catalogVersion, '1.0.0');
  assert.equal(json.project, undefined);
  assert.deepEqual(Object.keys(json.domains), ['speaker', 'style', 'layout', 'background', 'slide', 'font', 'snapshot', 'markdown']);
  const counts = Object.fromEntries(Object.entries(json.domains).map(([k, v]) => [k, v.fields ? v.fields.length : v.syntax.length]));
  assert.deepEqual(counts, { speaker: 8, style: 35, layout: 27, background: 7, slide: 48, font: 6, snapshot: 10, markdown: 7 });
  assert.equal(styleDomains.reduce((sum, d) => sum + json.domains[d].fields.length, 0), 141);
  for (const domain of styleDomains) {
    for (const field of json.domains[domain].fields) {
      assert.equal(typeof field.key, 'string');
      assert.equal(typeof field.path, 'string');
      assert.equal(typeof field.description, 'string');
      assert.ok(field.description.length >= 4, `${domain}.${field.key}: description too short`);
      assert.ok(['string', 'enum', 'color', 'colorArray', 'number', 'integer', 'boolean'].includes(field.type), `${domain}.${field.key}: bad type ${field.type}`);
      assert.equal(typeof field.affectsRender, 'boolean');
      assert.equal(typeof field.deprecated, 'boolean');
      assert.ok(field.scopeNotes === null || typeof field.scopeNotes === 'string');
      assert.ok(field.default !== null && field.default !== undefined || (typeof field.defaultNote === 'string' && field.defaultNote.length > 0), `${domain}.${field.key}: needs default or defaultNote`);
    }
  }
  assert.ok(json.notes.length >= 5, 'expected catalog notes');
  const notes = json.notes.join('\n');
  assert.match(notes, /ui\.themeColor|UI-only|桌面/i);
  assert.match(notes, /Unsplash|背景/);
  assert.match(notes, /注释|annotation/i);
  assert.match(notes, /Markdown|ASS/i);
  assert.match(notes, /预设|preset/i);
  return `${res.durationMs}ms`;
});

check('Markdown domain has the 7 expected syntax entries and notes; annotationDefaults are complete', () => {
  const md = catalog.domains.markdown;
  assert.deepEqual(md.syntax.map((entry) => entry.syntax), [
    '**text**', '*text*', '~~text~~', '<color=VALUE>text</color>', '<size=VALUE>text</size>', '<font=FAMILY>text</font>', '![alt](path-or-url)',
  ]);
  for (const entry of md.syntax) {
    assert.ok(entry.id && entry.description && entry.example, `markdown entry incomplete: ${JSON.stringify(entry)}`);
  }
  assert.ok(Array.isArray(md.notes) && md.notes.length >= 2, 'markdown notes expected');
  assert.match(md.notes.join('\n'), /\\b|ASS/);
  const ann = catalog.annotationDefaults;
  assert.equal(ann.speaker.name, 'Annotation');
  assert.equal(ann.speaker.side, 'center');
  assert.equal(ann.speaker.type, 'annotation');
  for (const [key, value] of Object.entries({
    bgColor: '#111827', textColor: '#ffffff', borderRadius: 28, paddingX: 24, paddingY: 12,
    annotationBorderRadius: 28, maxWidth: 720, fontSize: 24, annotationPosition: 'bottom',
    annotationAlign: 'center', annotationTextAlign: 'center', annotationMarginX: 0,
    annotationFollowGlobalPadding: true,
  })) {
    assert.deepEqual(ann.style[key], value, `annotationDefaults.style.${key}`);
  }
});

check('catalog defaults/ranges/flags match the audited values from decision 10', () => {
  const fields = fieldMap();
  const expectedDefaults = {
    'speaker.name': null,
    'speaker.avatar': '',
    'speaker.showAvatar': true,
    'speaker.side': 'left',
    'speaker.type': 'speaker',
    'speaker.theme': null,
    'speaker.preset': '',
    'speaker.lockPreset': false,
    'style.bgColor': '#2563eb',
    'style.textColor': '#ffffff',
    'style.nameColor': '#ffffff',
    'style.borderRadius': 28,
    'style.opacity': 0.9,
    'style.avatarBorderWidth': 4,
    'style.borderOpacity': 1,
    'style.margin': 14,
    'style.paddingX': 20,
    'style.paddingY': 12,
    'style.annotationBorderRadius': 28,
    'style.shadowSize': 1,
    'style.fontFamily': 'system-ui',
    'style.fontSize': 30,
    'style.fontWeight': 'normal',
    'style.nameFontFamily': 'system-ui',
    'style.nameFontWeight': '700',
    'style.scale': null,
    'style.maxWidth': 720,
    'style.trackIndex': 1,
    'style.trackPaddingLeft': 5,
    'style.trackPaddingRight': 5,
    'style.annotationPosition': 'bottom',
    'style.annotationAlign': 'center',
    'style.annotationTextAlign': 'center',
    'style.annotationMarginX': 0,
    'style.annotationFollowGlobalPadding': true,
    'style.bubbleShadow': true,
    'style.textShadow': true,
    'style.animationStyle': 'rise',
    'layout.paddingTop': 0,
    'layout.topFadeEnabled': false,
    'layout.topFadeHeight': 120,
    'layout.paddingBottom': 40,
    'layout.paddingLeft': 48,
    'layout.paddingRight': 48,
    'layout.bubbleScale': 1.5,
    'layout.bubbleMaxWidthPercent': 70,
    'layout.bubbleLineHeight': 1.35,
    'layout.avatarSize': 80,
    'layout.speakerNameSize': 22,
    'layout.timestampSize': 16,
    'layout.timestampColor': '#FFFFFFA6',
    'layout.animationStyle': 'rise',
    'layout.animationDuration': 0.2,
    'layout.maxVisibleBubbles': 15,
    'layout.showAvatar': true,
    'layout.showSpeakerName': true,
    'layout.showTimestamp': true,
    'layout.interruptionEnabled': false,
    'layout.showMeta': true,
    'layout.compactMode': false,
    'layout.compactSpacing': 14,
    'layout.independentTracksEnabled': false,
    'layout.trackCount': 1,
    'background.image': '',
    'background.blur': 0,
    'background.brightness': 1,
    'background.fit': 'cover',
    'background.position': 'center',
    'background.duration': null,
    'background.renderStartsAtZero': false,
    'slide.id': null,
    'slide.type': 'image',
    'slide.visible': true,
    'slide.isTemplate': false,
    'slide.image': '',
    'slide.text': '',
    'slide.scale': 1,
    'slide.offsetX': 0,
    'slide.offsetY': 0,
    'slide.rotation': 0,
    'slide.layer': 'background',
    'slide.inheritBackgroundFilters': true,
    'slide.animationStyle': 'none',
    'slide.animationDuration': 0,
    'slide.opacity': 1,
    'slide.imageBorderColor': '#FFFFFF',
    'slide.imageBorderWidth': 0,
    'slide.imageShadowColor': '#00000066',
    'slide.imageShadowSize': 0,
    'slide.textColor': '#FFFFFF',
    'slide.textStrokeColor': '#000000',
    'slide.textStrokeWidth': 0,
    'slide.textShadowColor': '#00000088',
    'slide.textShadowSize': 0,
    'slide.fontFamily': 'system-ui',
    'slide.fontSize': 96,
    'slide.fontWeight': '700',
    'slide.textAlign': 'center',
    'slide.audioVizMode': 'spectrum',
    'slide.audioVizColorMode': 'solid',
    'slide.audioVizColor': '#ED7E96',
    'slide.audioVizColors': ['#ED7E96', '#C3A6F3', '#70C9DC'],
    'slide.audioVizCornerStyle': 'rounded',
    'slide.audioVizAlignment': 'bottom',
    'slide.audioVizBars': 48,
    'slide.audioVizGain': 5,
    'slide.audioVizSmoothing': 0.04,
    'font.id': null,
    'font.name': null,
    'font.family': null,
    'font.filePath': null,
    'font.weight': 'normal',
    'font.style': 'normal',
    'snapshot.bubbleSnapshotBackgroundMode': 'project',
    'snapshot.bubbleSnapshotBackgroundColor': '#0F172A',
    'snapshot.bubbleSnapshotCustomBackgroundImage': '',
    'snapshot.bubbleSnapshotBackgroundImageSizing': 'fit-width',
    'snapshot.bubbleSnapshotTileAlign': 'center',
    'snapshot.bubbleSnapshotBackgroundBlur': 8,
    'snapshot.bubbleSnapshotBackgroundBrightness': 1,
    'snapshot.bubbleSnapshotSidePadding': 40,
    'snapshot.bubbleSnapshotBubbleWidthPercent': 70,
    'snapshot.bubbleSnapshotExportScale': 1,
  };
  for (const [key, value] of Object.entries(expectedDefaults)) {
    assert.ok(fields.has(key), `catalog missing ${key}`);
    assert.deepEqual(fields.get(key).default, value, `default of ${key}`);
  }
  const constraints = [
    ['style.opacity', { min: 0, max: 1 }],
    ['style.fontSize', { exclusiveMin: 0 }],
    ['style.maxWidth', { exclusiveMin: 0 }],
    ['style.trackIndex', { min: 1 }],
    ['layout.bubbleMaxWidthPercent', { min: 15, max: 95 }],
    ['layout.maxVisibleBubbles', { min: 1 }],
    ['layout.topFadeHeight', { min: 0 }],
    ['background.blur', { min: 0 }],
    ['background.brightness', { min: 0 }],
    ['background.duration', { exclusiveMin: 0 }],
    ['slide.opacity', { min: 0, max: 1 }],
    ['slide.fontSize', { exclusiveMin: 0 }],
    ['slide.audioVizBars', { min: 8, max: 96 }],
    ['slide.audioVizGain', { min: 0.5, max: 12 }],
    ['slide.audioVizSmoothing', { min: 0, max: 0.18 }],
    ['slide.audioVizColors', { minItems: 2, maxItems: 5 }],
    ['snapshot.bubbleSnapshotBackgroundBlur', { min: 0, max: 50 }],
    ['snapshot.bubbleSnapshotBackgroundBrightness', { min: 0.1, max: 2 }],
    ['snapshot.bubbleSnapshotSidePadding', { min: 0, max: 160 }],
    ['snapshot.bubbleSnapshotBubbleWidthPercent', { min: 30, max: 95 }],
    ['snapshot.bubbleSnapshotExportScale', { min: 0.5, max: 3 }],
  ];
  for (const [key, expected] of constraints) {
    const field = fields.get(key);
    for (const [constraint, value] of Object.entries(expected)) assert.equal(field[constraint], value, `${key}.${constraint}`);
  }
  assert.equal(fields.get('style.scale').affectsRender, false);
  assert.equal(fields.get('style.scale').deprecated, true);
  assert.equal(fields.get('speaker.theme').affectsRender, false);
  assert.equal(fields.get('layout.showMeta').affectsRender, false);
  assert.equal(fields.get('slide.fit').affectsRender, false);
  assert.equal(fields.get('slide.position').affectsRender, false);
  assert.equal(fields.get('background.renderStartsAtZero').affectsRender, true);
  assert.equal(fields.get('slide.audioVizBars').type, 'integer');
  assert.equal(fields.get('style.bubbleShadow').default, true);
  assert.equal(fields.get('style.textShadow').default, true);
  for (const key of ['bubbleSnapshotBackgroundMode', 'bubbleSnapshotBackgroundColor', 'bubbleSnapshotCustomBackgroundImage', 'bubbleSnapshotBackgroundImageSizing', 'bubbleSnapshotTileAlign', 'bubbleSnapshotBackgroundBlur', 'bubbleSnapshotBackgroundBrightness', 'bubbleSnapshotSidePadding', 'bubbleSnapshotBubbleWidthPercent', 'bubbleSnapshotExportScale']) {
    const field = fields.get(`snapshot.${key}`);
    assert.ok(field, `catalog missing snapshot.${key}`);
    assert.equal(field.path, `ui.${key}`, `snapshot.${key} path`);
    assert.equal(field.affectsRender, true, `snapshot.${key} affectsRender`);
    assert.match(field.scopeNotes || '', /snapshot|长图/i, `snapshot.${key} scopeNotes`);
  }
});

check('schema (pomchat schema --json) matches catalog field sets, types, ranges, enums and non-null defaults', () => {
  const { json } = runJson(['schema', '--json']);
  schema = json.schema;
  assert.equal(json.ok, true);
  assert.equal(Object.keys(schema.properties).length, 24);
  assert.equal(Object.keys(schema.$defs).length, 11);
  assert.ok(schema.$defs.speakerPresetMap || schema.properties.ui.properties.presets, 'ui.presets schema expected');
  assert.ok(schema.properties.ui.properties.annotationPresets, 'ui.annotationPresets schema expected');
  const checked = [];
  for (const [domain, defInfo] of Object.entries(domainDefs)) {
    const catalogKeys = catalog.domains[domain].fields.map((field) => field.key).sort();
    let defProps;
    let schemaKeys;
    if (defInfo.ui) {
      const uiProps = schema.properties.ui.properties;
      for (const key of catalogKeys) assert.ok(uiProps[key], `ui.${key}: missing schema property`);
      defProps = uiProps;
      schemaKeys = Object.keys(uiProps).filter((key) => key.startsWith(defInfo.prefix)).sort();
    } else {
      defProps = schema.$defs[defInfo.def].properties;
      schemaKeys = Object.keys(defProps).filter((key) => !defInfo.exclude.includes(key)).sort();
    }
    assert.deepEqual(catalogKeys, schemaKeys, `${domain}: catalog vs schema keys differ`);
    for (const field of catalog.domains[domain].fields) {
      const prop = defProps[field.key];
      assert.ok(prop, `${domain}.${field.key}: missing schema property`);
      if (field.type === 'enum') {
        assert.ok(prop.enum, `${domain}.${field.key}: schema enum missing`);
        assert.deepEqual(prop.enum, field.enum, `${domain}.${field.key}: enum mismatch`);
      }
      if (field.type === 'color') assert.equal(typeof prop.pattern, 'string', `${domain}.${field.key}: color pattern missing`);
      if (field.type === 'colorArray') {
        assert.equal(prop.type, 'array', `${domain}.${field.key}: colorArray schema type`);
        assert.ok(prop.items && prop.items.pattern, `${domain}.${field.key}: colorArray item pattern missing`);
      }
      if (field.type === 'string' || field.type === 'enum' || field.type === 'color') assert.equal(prop.type, 'string', `${domain}.${field.key}: schema type`);
      if (field.type === 'boolean') assert.equal(prop.type, 'boolean', `${domain}.${field.key}: schema type`);
      if (field.type === 'number' || field.type === 'integer') {
        assert.equal(prop.type, field.type, `${domain}.${field.key}: schema numeric type`);
      }
      for (const [catKey, schemaKey] of [['min', 'minimum'], ['max', 'maximum'], ['exclusiveMin', 'exclusiveMinimum'], ['exclusiveMax', 'exclusiveMaximum'], ['minItems', 'minItems'], ['maxItems', 'maxItems']]) {
        if (field[catKey] !== undefined) assert.equal(prop[schemaKey], field[catKey], `${domain}.${field.key}: ${schemaKey}`);
      }
      if (field.default !== null && field.default !== undefined) {
        assert.deepEqual(prop.default, field.default, `${domain}.${field.key}: schema default vs catalog`);
      }
      checked.push(`${domain}.${field.key}`);
    }
  }
  assert.equal(checked.length, 141);
  // spot check than the schema's $ref structure remains self contained
  const refs = [];
  const walk = (node) => {
    if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) {
        if (k === '$ref') refs.push(v);
        walk(v);
      }
    }
  };
  walk(schema);
  for (const ref of refs) {
    assert.ok(ref.startsWith('#/$defs/'), `non-local $ref ${ref}`);
    assert.ok(schema.$defs[ref.slice('#/$defs/'.length)], `unresolved $ref ${ref}`);
  }
  return `141 fields + ${refs.length} local refs`;
});

check('docs/STYLE_REFERENCE.md matches a fresh generation from the catalog/presets (no docs modified)', () => {
  const src = fs.readFileSync(path.join(root, 'scripts', 'generate-style-reference.mjs'), 'utf8');
  const tempScript = path.join(runDir, 'generate-style-reference.temp.mjs');
  const tempOut = path.join(runDir, 'STYLE_REFERENCE.generated.md');
  const patched = src
    .replace(/const root = path\.resolve\([^\n]+\);/, `const root = ${JSON.stringify(root)};`)
    .replace(/const outFile = path\.join\(root, 'docs', 'STYLE_REFERENCE\.md'\);/, `const outFile = ${JSON.stringify(tempOut)};`);
  assert.ok(patched.includes('STYLE_REFERENCE.generated.md'), 'failed to patch generator outFile');
  fs.writeFileSync(tempScript, patched, 'utf8');
  const res = spawnSync(process.execPath, [tempScript], { cwd: root, encoding: 'utf8', timeout: 60000, env: { ...process.env, POMCHAT_CACHE_DIR: cacheDir } });
  assert.equal(res.status, 0, `generator failed: ${res.stderr || res.stdout}`);
  const generated = fs.readFileSync(tempOut, 'utf8');
  const actual = fs.readFileSync(path.join(root, 'docs', 'STYLE_REFERENCE.md'), 'utf8');
  if (generated !== actual) {
    const g = generated.split(/\r?\n/);
    const a = actual.split(/\r?\n/);
    let line = 0;
    while (line < Math.max(g.length, a.length) && g[line] === a[line]) line += 1;
    assert.fail(`STYLE_REFERENCE.md differs from generated output at line ${line + 1}:\nactual:    ${(a[line] || '').slice(0, 200)}\ngenerated: ${(g[line] || '').slice(0, 200)}`);
  }
  return `${generated.length} bytes identical`;
});

// ---------- 2. style list / get ----------
startSection('2. style list / get on the synthetic project');
check('base project validates clean (0 errors / 0 warnings)', () => {
  const { json } = runJson(['validate', baseFile, '--json']);
  assert.equal(json.valid, true, JSON.stringify(json.errors));
  assert.deepEqual(json.errors, []);
  assert.deepEqual(json.warnings, []);
});

check('style list <project> expands 275 items (incl. 10 snapshot) with explicit/value/default/effective/source and annotation defaults', () => {
  const { res, json } = runJson(['style', 'list', baseFile, '--json']);
  metrics.styleListProject = res.durationMs;
  assert.equal(json.ok, true);
  assert.equal(json.command, 'style');
  assert.equal(json.action, 'list');
  assert.equal(json.project, baseFile);
  assert.equal(json.fieldCount, 141);
  assert.equal(json.markdownCount, 7);
  assert.equal(json.items.length, 3 * 43 + 27 + 7 + 2 * 48 + 6 + 10);
  for (const item of json.items) {
    for (const key of ['path', 'templatePath', 'domain', 'key', 'type', 'explicit', 'value', 'default', 'effective', 'source', 'affectsRender', 'scopeNotes']) {
      assert.ok(Object.prototype.hasOwnProperty.call(item, key), `item ${item.path} missing ${key}`);
    }
    assert.ok(item.source === 'explicit' || item.source === 'default');
    assert.equal(item.explicit, item.source === 'explicit');
    if (!item.explicit) assert.equal(item.value, null);
  }
  const bg = findItem(json.items, 'speakers.A.style.bgColor');
  assert.deepEqual({ explicit: bg.explicit, value: bg.value, default: bg.default, effective: bg.effective, source: bg.source }, { explicit: true, value: '#2563eb', default: '#2563eb', effective: '#2563eb', source: 'explicit' });
  const shadow = findItem(json.items, 'speakers.A.style.bubbleShadow');
  assert.deepEqual({ explicit: shadow.explicit, value: shadow.value, default: shadow.default, effective: shadow.effective, source: shadow.source }, { explicit: false, value: null, default: true, effective: true, source: 'default' });
  const ann = findItem(json.items, 'speakers.ANNOTATION.style.bgColor');
  assert.deepEqual({ explicit: ann.explicit, value: ann.value, default: ann.default, effective: ann.effective, source: ann.source }, { explicit: false, value: null, default: '#111827', effective: '#111827', source: 'default' });
  assert.equal(findItem(json.items, 'speakers.ANNOTATION.style.fontSize').default, 24);
  assert.equal(findItem(json.items, 'speakers.ANNOTATION.style.paddingX').default, 24);
  assert.equal(findItem(json.items, 'speakers.ANNOTATION.style.maxWidth').default, 720);
  assert.equal(findItem(json.items, 'speakers.ANNOTATION.style.annotationBorderRadius').default, 28);
  assert.equal(findItem(json.items, 'speakers.ANNOTATION.style.annotationPosition').default, 'bottom');
  assert.equal(findItem(json.items, 'background.renderStartsAtZero').effective, false);
  assert.equal(findItem(json.items, 'background.renderStartsAtZero').default, false);
  assert.equal(findItem(json.items, 'fontPresets.qaFont.family').value, 'PomChat_Font_Disabled');
  assert.equal(findItem(json.items, 'fontPresets.qaFont.id').value, 'qaFont');
  assert.equal(findItem(json.items, 'background.slides[0].audioVizBars').value, 24);
  assert.equal(findItem(json.items, 'background.slides[1].fontSize').value, 24);
  const snapMode = findItem(json.items, 'ui.bubbleSnapshotBackgroundMode');
  assert.deepEqual({ explicit: snapMode.explicit, value: snapMode.value, default: snapMode.default, effective: snapMode.effective, source: snapMode.source, affectsRender: snapMode.affectsRender }, { explicit: false, value: null, default: 'project', effective: 'project', source: 'default', affectsRender: true });
  assert.equal(findItem(json.items, 'ui.bubbleSnapshotBackgroundColor').default, '#0F172A');
  assert.equal(findItem(json.items, 'ui.bubbleSnapshotExportScale').default, 1);
  assert.equal(json.items.filter((item) => item.domain === 'snapshot').length, 10);
  return `${res.durationMs}ms`;
});

check('style list filters (--domain / --speaker / --slide) and dynamic defaults behave as documented', () => {
  const styleOnly = runJson(['style', 'list', baseFile, '--domain', 'style', '--speaker', 'A', '--json']).json;
  assert.equal(styleOnly.items.length, 35);
  assert.ok(styleOnly.items.every((item) => item.domain === 'style' && item.path.startsWith('speakers.A.style.')));
  assert.deepEqual(Object.keys(styleOnly.domains), ['style']);
  assert.ok(styleOnly.annotationDefaults && styleOnly.annotationDefaults.style.bgColor === '#111827');
  const speakerAll = runJson(['style', 'list', baseFile, '--speaker', 'A', '--json']).json;
  assert.equal(speakerAll.items.length, 43);
  assert.ok(speakerAll.items.every((item) => item.path.startsWith('speakers.A.')));
  const slide1 = runJson(['style', 'list', baseFile, '--slide', '1', '--json']).json;
  assert.equal(slide1.items.length, 48);
  assert.ok(slide1.items.every((item) => item.path.startsWith('background.slides[1].')));
  const snapshotOnly = runJson(['style', 'list', baseFile, '--domain', 'snapshot', '--json']).json;
  assert.equal(snapshotOnly.items.length, 10);
  assert.ok(snapshotOnly.items.every((item) => item.domain === 'snapshot' && item.path.startsWith('ui.bubbleSnapshot') && item.affectsRender === true));
  const md = runJson(['style', 'list', baseFile, '--domain', 'markdown', '--json']).json;
  assert.equal(md.domains.markdown.syntax.length, 7);
  assert.deepEqual(md.items, []);

  // paddingX fallback + dynamic slide/font defaults in a copy
  const dynamicFile = copyBase('list-dynamic', (d) => {
    delete d.chatLayout.paddingLeft;
    delete d.chatLayout.paddingRight;
    d.chatLayout.paddingX = 30;
    d.background.slides = [
      { type: 'audio-viz', start: 0, end: 1.2 },
      { type: 'text', start: 0, end: 1.2, text: 'x' },
    ];
    delete d.fontPresets.qaFont.family;
    delete d.fontPresets.qaFont.id;
    delete d.fontPresets.qaFont.name;
  });
  const dyn = runJson(['style', 'list', dynamicFile, '--json']).json;
  const left = findItem(dyn.items, 'chatLayout.paddingLeft');
  // Catalog default stays 48; effective falls back to paddingX=30 (documented alias fallback).
  assert.deepEqual({ explicit: left.explicit, value: left.value, default: left.default, effective: left.effective }, { explicit: false, value: null, default: 48, effective: 30 });
  const slide0 = (p) => findItem(dyn.items, p);
  assert.equal(slide0('background.slides[0].id').effective, 'slide-1');
  assert.equal(slide0('background.slides[0].id').default, 'slide-1');
  assert.equal(slide0('background.slides[0].backgroundOrder').effective, 0);
  assert.equal(slide0('background.slides[1].backgroundOrder').effective, 1);
  assert.equal(slide0('background.slides[0].audioVizWidth').effective, 198);
  assert.equal(slide0('background.slides[0].audioVizHeight').effective, 26);
  assert.equal(slide0('fontPresets.qaFont.id').effective, 'qaFont');
  assert.equal(slide0('fontPresets.qaFont.name').effective, 'qaFont');
  assert.equal(slide0('fontPresets.qaFont.family').effective, 'PomChat_Font_qaFont');
  assert.equal(slide0('fontPresets.qaFont.family').default, 'PomChat_Font_qaFont');
});

check('style list invalid filters/errors use exit 1/2, single JSON envelope, didYouMean, and never mutate files', () => {
  const before = projectBytes(baseFile);
  const badDomain = runJson(['style', 'list', '--domain', 'bogus', '--json'], 2).json;
  assert.equal(badDomain.error.code, 'CLI_USAGE');
  assert.equal(badDomain.command, 'style');
  const noProject = runJson(['style', 'list', '--speaker', 'A', '--json'], 2).json;
  assert.equal(noProject.error.code, 'CLI_USAGE');
  const badSlide = runJson(['style', 'list', baseFile, '--slide', '-1', '--json'], 2).json;
  assert.equal(badSlide.error.code, 'CLI_USAGE');
  const slideOut = runJson(['style', 'list', baseFile, '--slide', '9', '--json'], 1);
  assert.equal(slideOut.json.error.code, 'STYLE_INVALID_PATH');
  assert.equal(slideOut.json.error.path, 'background.slides[9]');
  const speakerOut = runJson(['style', 'list', baseFile, '--speaker', 'Z', '--json'], 1);
  assert.ok(['STYLE_UNKNOWN_FIELD', 'STYLE_INVALID_PATH'].includes(speakerOut.json.error.code));
  assert.equal(speakerOut.json.error.didYouMean, 'A');
  const extra = runJson(['style', 'list', baseFile, 'extra', '--json'], 2).json;
  assert.equal(extra.error.code, 'CLI_USAGE');
  assert.deepEqual(projectBytes(baseFile), before);
});

check('style get returns explicit/default/effective/source; --effective exposes explicitValue; human output is readable', () => {
  const explicit = runJson(['style', 'get', baseFile, 'speakers.A.style.bgColor', '--json']).json;
  assert.equal(explicit.ok, true);
  assert.equal(explicit.command, 'style');
  assert.equal(explicit.action, 'get');
  assert.equal(explicit.path, 'speakers.A.style.bgColor');
  assert.equal(explicit.exists, true);
  assert.equal(explicit.explicit, true);
  assert.equal(explicit.value, '#2563eb');
  assert.equal(explicit.defaultValue, '#2563eb');
  assert.equal(explicit.effectiveValue, '#2563eb');
  assert.equal(explicit.source, 'explicit');
  assert.equal(explicit.field.key, 'bgColor');
  assert.equal(explicit.field.affectsRender, true);
  assert.equal(Object.prototype.hasOwnProperty.call(explicit, 'explicitValue'), false);

  const dflt = runJson(['style', 'get', baseFile, 'speakers.A.style.bubbleShadow', '--json']).json;
  assert.equal(dflt.explicit, false);
  assert.equal(dflt.value, null);
  assert.equal(dflt.defaultValue, true);
  assert.equal(dflt.effectiveValue, true);
  assert.equal(dflt.source, 'default');
  const eff = runJson(['style', 'get', baseFile, 'speakers.A.style.bubbleShadow', '--effective', '--json']).json;
  assert.equal(eff.value, true);
  assert.equal(eff.explicitValue, null);
  assert.equal(eff.requestedEffective, true);

  for (const [field, expected] of Object.entries({
    'speakers.ANNOTATION.style.bgColor': '#111827',
    'speakers.ANNOTATION.style.fontSize': 24,
    'speakers.ANNOTATION.style.paddingX': 24,
    'speakers.ANNOTATION.style.maxWidth': 720,
    'speakers.ANNOTATION.style.annotationBorderRadius': 28,
    'speakers.ANNOTATION.style.annotationPosition': 'bottom',
    'speakers.ANNOTATION.style.annotationAlign': 'center',
    'speakers.ANNOTATION.style.annotationFollowGlobalPadding': true,
  })) {
    const got = runJson(['style', 'get', baseFile, field, '--effective', '--json']).json;
    assert.deepEqual(got.value, expected, `${field}: effective`);
    assert.deepEqual(got.defaultValue, expected, `${field}: default`);
    assert.equal(got.explicitValue, null, `${field}: explicitValue`);
  }

  const human = runCli(['style', 'get', baseFile, 'speakers.A.style.bgColor']);
  assertExit(human, 0, 'style get human');
  assert.match(human.stdout, /speakers\.A\.style\.bgColor/);
  assert.match(human.stdout, /value:\s+"#2563eb"/);
  assert.match(human.stdout, /effective:\s+"#2563eb"/);
  assert.match(human.stdout, /affects render:\s+yes/);
  assert.equal(human.stderr, '');
});

check('style get unknown/malformed paths give STYLE_UNKNOWN_FIELD + didYouMean or STYLE_INVALID_PATH (exit 1, read-only)', () => {
  const before = projectBytes(baseFile);
  const cases = [
    ['speakers.A.style.borderRadiu', 'STYLE_UNKNOWN_FIELD', 'speakers.A.style.borderRadius'],
    ['speakers.A.bgColor', 'STYLE_UNKNOWN_FIELD', 'speakers.A.style.bgColor'],
    ['chatLayout.bubbleScal', 'STYLE_UNKNOWN_FIELD', 'chatLayout.bubbleScale'],
    ['background.slides[0].audioVizColour', 'STYLE_UNKNOWN_FIELD', 'background.slides[0].audioVizColor'],
  ];
  for (const [fieldPath, code, suggestion] of cases) {
    const res = runJson(['style', 'get', baseFile, fieldPath, '--json'], 1);
    assert.equal(res.json.ok, false);
    assert.equal(res.json.command, 'style');
    assert.equal(res.json.error.code, code, fieldPath);
    assert.equal(res.json.error.path, fieldPath, fieldPath);
    assert.equal(res.json.error.didYouMean, suggestion, fieldPath);
    assert.match(res.json.error.message, /Did you mean/i, fieldPath);
    assert.equal(res.res.stderr, '', fieldPath);
  }
  const malformed = runJson(['style', 'get', baseFile, 'speakers..style', '--json'], 1);
  assert.ok(['STYLE_INVALID_PATH', 'STYLE_UNKNOWN_FIELD'].includes(malformed.json.error.code));
  const badRoot = runJson(['style', 'get', baseFile, 'bogusRoot.field', '--json'], 1);
  assert.ok(['STYLE_UNKNOWN_FIELD', 'STYLE_INVALID_PATH'].includes(badRoot.json.error.code));
  for (const [fieldPath, code] of [
    ['speakers.Z.style.bgColor', 'STYLE_INVALID_PATH'],
    ['background.slides[9].audioVizColor', 'STYLE_INVALID_PATH'],
    ['fontPresets.missing.family', 'STYLE_INVALID_PATH'],
  ]) {
    const res = runJson(['style', 'get', baseFile, fieldPath, '--json'], 1);
    assert.equal(res.json.error.code, code, fieldPath);
    assert.equal(res.json.error.path, fieldPath, fieldPath);
  }
  const missing = runJson(['style', 'get', path.join(runDir, 'does-not-exist.pomchat'), 'speakers.A.style.bgColor', '--json'], 1);
  assert.equal(missing.json.error.code, 'PROJECT_NOT_FOUND');
  assert.deepEqual(projectBytes(baseFile), before);
});

// ---------- 3. style set / set-batch / reset / format ----------
startSection('3. style set / set-batch / reset / format preservation');
check('style set accepts bare strings, quoted strings, JSON numbers/booleans/arrays/enums and negative positionals', () => {
  const file = copyBase('set-values');
  const cases = [
    ['speakers.A.style.bgColor', '#e11d48', '#e11d48', '#2563eb'],
    ['speakers.A.style.fontFamily', '"Segoe UI", sans-serif', '"Segoe UI", sans-serif', '"PomChat_Font_qaFont", sans-serif'],
    ['chatLayout.bubbleScale', '1.25', 1.25, 0.55],
    ['chatLayout.topFadeEnabled', 'true', true, false ? true : undefined],
    ['background.slides[0].audioVizBars', '32', 32, 24],
    ['background.slides[0].audioVizColors', '["#111111","#222222"]', ['#111111', '#222222'], ['#ED7E96', '#C3A6F3', '#70C9DC']],
    ['chatLayout.animationStyle', 'pop', 'pop', 'none'],
    ['background.slides[0].offsetY', '-12', -12, 50],
  ];
  for (const [fieldPath, raw, expectedValue] of cases) {
    const { res, json } = runJson(['style', 'set', file, fieldPath, raw, '--json']);
    assert.equal(json.ok, true, fieldPath);
    assert.equal(json.command, 'style', fieldPath);
    assert.equal(json.action, 'set', fieldPath);
    assert.equal(json.path, fieldPath, fieldPath);
    assert.deepEqual(json.value, expectedValue, `${fieldPath}: value`);
    assert.equal(json.changed, true, fieldPath);
    assert.equal(json.dryRun, false, fieldPath);
    assert.equal(json.valid, true, fieldPath);
    assert.deepEqual(json.errors, [], fieldPath);
    assert.deepEqual(json.warnings, [], fieldPath);
    assert.equal(json.affectedRender, true, fieldPath);
    assert.equal(res.stderr, '', fieldPath);
    const got = runJson(['style', 'get', file, fieldPath, '--json']).json;
    assert.deepEqual(got.value, expectedValue, `${fieldPath}: persisted`);
  }
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(parsed.chatLayout.bubbleScale, 1.25);
  assert.equal(parsed.chatLayout.topFadeEnabled, true);
  assert.equal(parsed.chatLayout.animationStyle, 'pop');
  assert.equal(parsed.background.slides[0].audioVizBars, 32);
  assert.equal(parsed.background.slides[0].offsetY, -12);
  assert.deepEqual(parsed.background.slides[0].audioVizColors, ['#111111', '#222222']);
  assert.equal(parsed.speakers.A.style.bgColor, '#e11d48');
  assert.equal(parsed.customUnknownTopField.keep.length, 3);
  const val = runJson(['validate', file, '--json']).json;
  assert.equal(val.valid, true, JSON.stringify(val.errors));
  assert.deepEqual(val.warnings, []);
});

check('style set same value is changed:false without rewriting; --dry-run validates but leaves bytes untouched', () => {
  const file = copyBase('set-dry');
  const before = projectBytes(file);
  const dry = runJson(['style', 'set', file, 'speakers.A.style.bgColor', '#123456', '--dry-run', '--json']).json;
  assert.equal(dry.ok, true);
  assert.equal(dry.changed, true);
  assert.equal(dry.dryRun, true);
  assert.equal(dry.value, '#123456');
  assert.equal(dry.valid, true);
  assert.deepEqual(projectBytes(file), before, 'dry-run must not write');
  const dryInvalid = runJson(['style', 'set', file, 'speakers.A.style.opacity', '2', '--dry-run', '--json'], 1).json;
  assert.equal(dryInvalid.error.code, 'PROJECT_INVALID_VALUE');
  assert.deepEqual(projectBytes(file), before, 'failed dry-run must not write');

  const first = runJson(['style', 'set', file, 'speakers.A.style.bgColor', '#123456', '--json']).json;
  assert.equal(first.changed, true);
  const afterFirst = projectBytes(file);
  const same = runJson(['style', 'set', file, 'speakers.A.style.bgColor', '#123456', '--json']).json;
  assert.equal(same.ok, true);
  assert.equal(same.changed, false);
  assert.equal(same.previousValue, '#123456');
  assert.equal(same.value, '#123456');
  assert.deepEqual(projectBytes(file), afterFirst, 'unchanged set should not rewrite');
});

check('style set invalid path/value/type/range/enum/color fails exit 1 with correct json path/errors and no file change', () => {
  const file = copyBase('set-invalid');
  const before = projectBytes(file);
  const cases = [
    { label: 'unknown-field', p: 'speakers.A.style.borderRadiu', v: '10', code: 'STYLE_UNKNOWN_FIELD', path: 'speakers.A.style.borderRadiu', didYouMean: 'speakers.A.style.borderRadius' },
    { label: 'unknown-speaker', p: 'speakers.Z.style.bgColor', v: '#ffffff', code: 'STYLE_INVALID_PATH', path: 'speakers.Z.style.bgColor' },
    { label: 'missing-slide', p: 'background.slides[9].audioVizColor', v: '#ffffff', code: 'STYLE_INVALID_PATH', path: 'background.slides[9].audioVizColor' },
    { label: 'number-not-json', p: 'chatLayout.bubbleScale', v: 'abc', code: 'PROJECT_INVALID_TYPE', path: 'chatLayout.bubbleScale' },
    { label: 'number-wrong-json-type', p: 'chatLayout.bubbleScale', v: '"1.5"', code: 'PROJECT_INVALID_TYPE', path: 'chatLayout.bubbleScale' },
    { label: 'range-opacity', p: 'speakers.A.style.opacity', v: '2', code: 'PROJECT_INVALID_VALUE', path: 'speakers.A.style.opacity', extra: true, msg: /0.*1/ },
    { label: 'enum-bad', p: 'chatLayout.animationStyle', v: 'spin', code: 'PROJECT_INVALID_VALUE', path: 'chatLayout.animationStyle', msg: /pop/ },
    { label: 'color-bad', p: 'speakers.A.style.bgColor', v: 'notacolor', code: 'PROJECT_INVALID_VALUE', path: 'speakers.A.style.bgColor', msg: /Invalid color/ },
    { label: 'color-array-len', p: 'background.slides[0].audioVizColors', v: '["#ffffff"]', code: 'PROJECT_INVALID_VALUE', path: 'background.slides[0].audioVizColors' },
    { label: 'color-array-bad-json', p: 'background.slides[0].audioVizColors', v: '["#ffffff"', code: 'PROJECT_INVALID_TYPE', path: 'background.slides[0].audioVizColors' },
    { label: 'audio-bars-out', p: 'background.slides[0].audioVizBars', v: '7', code: 'PROJECT_INVALID_VALUE', path: 'background.slides[0].audioVizBars' },
    { label: 'smoothing-ms', p: 'background.slides[0].audioVizSmoothing', v: '40', code: 'PROJECT_INVALID_VALUE', path: 'background.slides[0].audioVizSmoothing' },
    { label: 'boolean-bad', p: 'chatLayout.topFadeEnabled', v: '1', code: 'PROJECT_INVALID_TYPE', path: 'chatLayout.topFadeEnabled' },
  ];
  for (const item of cases) {
    const res = runJson(['style', 'set', file, item.p, item.v, '--json'], 1);
    assert.equal(res.json.ok, false, item.label);
    assert.equal(res.json.command, 'style', item.label);
    assert.equal(res.json.error.code, item.code, `${item.label}: ${esc(res.res)}`);
    assert.equal(res.json.error.path, item.path, `${item.label}: path`);
    if (item.didYouMean) assert.equal(res.json.error.didYouMean, item.didYouMean, item.label);
    if (item.msg) assert.match(res.json.error.message, item.msg, item.label);
    if (item.extra) {
      assert.ok(Array.isArray(res.json.error.errors) && res.json.error.errors.length >= 1, `${item.label}: error.errors`);
      assert.ok(res.json.error.errors.some((e) => e.path === item.path), `${item.label}: error.errors path`);
    }
    assert.equal(res.res.stderr, '', `${item.label}: stderr in json mode`);
    assert.deepEqual(projectBytes(file), before, `${item.label}: file must remain byte-identical`);
  }
});

check('style set warns (but writes) on no-op/limited-scope/UI-ish fields with correct codes and paths', () => {
  const cases = [
    ['scale', 'speakers.A.style.scale', '1.2', 'PROJECT_STYLE_FIELD_NO_EFFECT', 'speakers.A.style.scale'],
    ['normal-margin', 'speakers.A.style.margin', '22', 'PROJECT_STYLE_FIELD_LIMITED_SCOPE', 'speakers.A.style.margin'],
    ['normal-maxWidth', 'speakers.A.style.maxWidth', '600', 'PROJECT_STYLE_FIELD_LIMITED_SCOPE', 'speakers.A.style.maxWidth'],
    ['normal-animationStyle', 'speakers.A.style.animationStyle', 'pop', 'PROJECT_STYLE_FIELD_LIMITED_SCOPE', 'speakers.A.style.animationStyle'],
    ['speaker-theme', 'speakers.A.theme', 'dark', 'PROJECT_STYLE_FIELD_NO_EFFECT', 'speakers.A.theme'],
    ['showMeta-false', 'chatLayout.showMeta', 'false', 'PROJECT_STYLE_FIELD_NO_EFFECT', 'chatLayout.showMeta'],
    ['text-slide-fit', 'background.slides[1].fit', 'contain', 'PROJECT_STYLE_FIELD_NO_EFFECT', 'background.slides[1].fit'],
    ['audio-viz-smoothing-ms', 'background.slides[0].audioVizSmoothing', '40', null, null],
  ];
  for (const [label, fieldPath, raw, expectedCode, expectedPath] of cases) {
    const file = copyBase(`set-warn-${label}`);
    const before = projectBytes(file);
    const res = runCli(['style', 'set', file, fieldPath, raw, '--json']);
    if (expectedCode === null) {
      assertExit(res, 1, label);
      const json = parseSingleJson(res, label);
      assert.equal(json.error.code, 'PROJECT_INVALID_VALUE', `${label}: ${esc(res)}`);
      assert.equal(json.error.path, fieldPath, label);
      assert.match(json.error.message, /0\.18|range|Must be/i, label);
      assert.deepEqual(projectBytes(file), before, label);
    } else {
      assertExit(res, 0, label);
      const json = parseSingleJson(res, label);
      assert.equal(json.ok, true, label);
      assert.equal(json.changed, true, label);
      assert.equal(json.valid, true, label);
      assert.deepEqual(json.errors, [], label);
      issueAt(json.warnings, expectedCode, expectedPath);
      assert.notDeepEqual(projectBytes(file), before, label);
    }
  }
  const scaleFile = path.join(projectDir, fs.readdirSync(projectDir).find((n) => n.includes('set-warn-scale')));
  const scaleItem = runJson(['style', 'get', scaleFile, 'speakers.A.style.scale', '--json']).json;
  assert.equal(scaleItem.value, 1.2);
});

check('style set-batch succeeds for path-map and nested patch (atomically) and rejects mixed failures without writing', () => {
  const file = copyBase('batch-ok');
  const patch1 = JSON.stringify({ 'speakers.A.style.bgColor': '#112233', 'chatLayout.bubbleScale': 1.33 });
  const first = runJson(['style', 'set-batch', file, '--json-patch', patch1, '--json']).json;
  assert.equal(first.ok, true);
  assert.equal(first.command, 'style');
  assert.equal(first.action, 'set-batch');
  assert.equal(first.changed, true);
  assert.equal(first.dryRun, false);
  assert.equal(first.valid, true);
  assert.deepEqual(first.errors, []);
  assert.deepEqual(first.warnings, []);
  assert.equal(first.affectedRender, true);
  assert.equal(first.changes.length, 2);
  assert.equal(first.changes[0].path, 'speakers.A.style.bgColor');
  assert.equal(first.changes[0].previousValue, '#2563eb');
  assert.equal(first.changes[0].value, '#112233');
  assert.equal(first.changes[0].changed, true);
  assert.equal(first.changes[0].affectedRender, true);
  assert.equal(first.changes[1].value, 1.33);
  let doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(doc.speakers.A.style.bgColor, '#112233');
  assert.equal(doc.chatLayout.bubbleScale, 1.33);

  const nestedPatch = JSON.stringify({
    chatLayout: { compactMode: true, compactSpacing: 10 },
    speakers: { A: { style: { bgColor: '#445566', fontSize: 22 } } },
    fontPresets: { qaFont: { family: 'PomChat_Font_qaFont' } },
  });
  const second = runJson(['style', 'set-batch', file, '--json-patch', nestedPatch, '--json']).json;
  assert.equal(second.ok, true);
  assert.equal(second.changes.length, 5);
  doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(doc.chatLayout.compactMode, true);
  assert.equal(doc.chatLayout.compactSpacing, 10);
  assert.equal(doc.speakers.A.style.bgColor, '#445566');
  assert.equal(doc.speakers.A.style.fontSize, 22);
  assert.equal(doc.fontPresets.qaFont.family, 'PomChat_Font_qaFont');

  // dry-run
  const beforeDry = projectBytes(file);
  const dry = runJson(['style', 'set-batch', file, '--json-patch', JSON.stringify({ chatLayout: { bubbleScale: 1.5 } }), '--dry-run', '--json']).json;
  assert.equal(dry.ok, true);
  assert.equal(dry.dryRun, true);
  assert.equal(dry.changed, true);
  assert.deepEqual(projectBytes(file), beforeDry);

  // atomic failures
  const failFile = copyBase('batch-atomic');
  const beforeFail = projectBytes(failFile);
  const badRange = runJson(['style', 'set-batch', failFile, '--json-patch', JSON.stringify({ 'chatLayout.bubbleScale': 1.4, 'speakers.A.style.opacity': 2 }), '--json'], 1);
  assert.equal(badRange.json.error.code, 'PROJECT_INVALID_VALUE');
  assert.equal(badRange.json.error.path, 'speakers.A.style.opacity');
  assert.ok(Array.isArray(badRange.json.error.errors));
  assert.deepEqual(projectBytes(failFile), beforeFail, 'valid sibling must not be written on batch failure');
  const badPath = runJson(['style', 'set-batch', failFile, '--json-patch', JSON.stringify({ 'chatLayout.bubbleScale': 1.4, 'speakers.A.style.borderRadiu': 4 }), '--json'], 1);
  assert.equal(badPath.json.error.code, 'STYLE_UNKNOWN_FIELD');
  assert.equal(badPath.json.error.didYouMean, 'speakers.A.style.borderRadius');
  assert.deepEqual(projectBytes(failFile), beforeFail);
  const badNested = runJson(['style', 'set-batch', failFile, '--json-patch', JSON.stringify({ chatLayout: { bubbleScale: 1.4 }, speakers: { A: { style: { bgColor: 'notacolor' } } } }), '--json'], 1);
  assert.equal(badNested.json.error.code, 'PROJECT_INVALID_VALUE');
  assert.equal(badNested.json.error.path, 'speakers.A.style.bgColor');
  assert.deepEqual(projectBytes(failFile), beforeFail);

  // usage errors
  for (const [label, args] of [
    ['missing-patch', ['style', 'set-batch', failFile, '--json']],
    ['invalid-json', ['style', 'set-batch', failFile, '--json-patch', '{bad', '--json']],
    ['array-json', ['style', 'set-batch', failFile, '--json-patch', '[]', '--json']],
  ]) {
    const res = runJson(args, 2);
    assert.equal(res.json.error.code, 'CLI_USAGE', label);
    assert.equal(res.json.command, 'style', label);
    assert.equal(res.res.stderr, '', label);
    assert.deepEqual(projectBytes(failFile), beforeFail, label);
  }
  const empty = runJson(['style', 'set-batch', failFile, '--json-patch', '{}', '--json'], 1);
  assert.equal(empty.json.error.code, 'STYLE_INVALID_PATH');
  assert.deepEqual(projectBytes(failFile), beforeFail);
});

check('style set can create chatLayout/background and a missing style object for an existing speaker (but not speakers)', () => {
  const file = copyBase('set-create', (d) => {
    delete d.chatLayout;
    delete d.background;
    delete d.speakers.B.style;
  });
  const created = runJson(['style', 'set', file, 'chatLayout.bubbleScale', '1.2', '--json']).json;
  assert.equal(created.ok, true);
  assert.equal(created.changed, true);
  assert.equal(created.valid, true);
  const bg = runJson(['style', 'set', file, 'background.blur', '2', '--json']).json;
  assert.equal(bg.ok, true);
  assert.equal(bg.changed, true);
  const styleObj = runJson(['style', 'set', file, 'speakers.B.style.bgColor', '#f8fafc', '--json']).json;
  assert.equal(styleObj.ok, true);
  assert.equal(styleObj.changed, true);
  assert.equal(styleObj.valid, true);
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(doc.chatLayout.bubbleScale, 1.2);
  assert.equal(doc.background.blur, 2);
  assert.equal(doc.speakers.B.style.bgColor, '#f8fafc');
  const noSpeaker = runCli(['style', 'set', file, 'speakers.Z.style.bgColor', '#fff', '--json']);
  assertExit(noSpeaker, 1, 'cannot create speaker');
  assert.equal(parseSingleJson(noSpeaker, 'no new speaker').error.code, 'STYLE_INVALID_PATH');
  const val = runJson(['validate', file, '--json']).json;
  assert.equal(val.valid, true, JSON.stringify(val.errors));
});

check('style reset removes explicit value to default; repeat reset is a no-op; unknown reset is rejected', () => {
  const file = copyBase('reset');
  const before = projectBytes(file);
  const reset = runJson(['style', 'reset', file, 'speakers.A.style.bgColor', '--json']).json;
  assert.equal(reset.ok, true);
  assert.equal(reset.command, 'style');
  assert.equal(reset.action, 'reset');
  assert.equal(reset.previousValue, '#2563eb');
  assert.equal(reset.removed, true);
  assert.equal(reset.changed, true);
  assert.equal(reset.explicit, false);
  assert.equal(reset.value, null);
  assert.equal(reset.defaultValue, '#2563eb');
  assert.equal(reset.effectiveValue, '#2563eb');
  assert.equal(reset.valid, true);
  assert.deepEqual(reset.errors, []);
  assert.deepEqual(reset.warnings, []);
  assert.equal(reset.affectedRender, true);
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(Object.prototype.hasOwnProperty.call(doc.speakers.A.style, 'bgColor'), false);
  const afterReset = projectBytes(file);
  const again = runJson(['style', 'reset', file, 'speakers.A.style.bgColor', '--json']).json;
  assert.equal(again.ok, true);
  assert.equal(again.changed, false);
  assert.equal(again.removed, false);
  assert.equal(again.previousValue, null);
  assert.equal(again.value, null);
  assert.equal(again.explicit, false);
  assert.deepEqual(projectBytes(file), afterReset, 'no-op reset should not rewrite');
  const bad = runJson(['style', 'reset', file, 'speakers.A.style.borderRadiu', '--json'], 1);
  assert.equal(bad.json.error.code, 'STYLE_UNKNOWN_FIELD');
  assert.equal(bad.json.error.didYouMean, 'speakers.A.style.borderRadius');
  assert.deepEqual(projectBytes(file), afterReset);
  const missingParent = runJson(['style', 'reset', file, 'speakers.Z.style.bgColor', '--json'], 1);
  assert.equal(missingParent.json.error.code, 'STYLE_INVALID_PATH');
  assert.ok(before.length > 0);
});

check('atomic write preserves 4-space indentation, CRLF, trailing newline and unknown top-level/ui fields', () => {
  const doc = baseDoc();
  doc.ui = { someDesktopState: { keep: true, n: 7 } };
  doc.customTop = { nested: [1, 2, { a: true }] };
  const raw = `${JSON.stringify(doc, null, 4).replace(/\n/g, '\r\n')}\r\n`;
  const file = writeProject('format-crlf', doc, { raw });
  const { json } = runJson(['style', 'set', file, 'speakers.A.style.bgColor', '#0a0b0c', '--json']);
  assert.equal(json.ok, true);
  assert.equal(json.changed, true);
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.includes('\r\n'), 'CRLF preserved');
  assert.equal(text.replace(/\r\n/g, '').includes('\n'), false, 'no bare LF introduced');
  assert.ok(text.replace(/\r\n/g, '\n').includes('\n    "projectId"\t') || text.replace(/\r\n/g, '\n').includes('\n    "projectId"'), '4-space indentation preserved');
  assert.ok(text.endsWith('\r\n'), 'trailing newline preserved');
  const parsed = JSON.parse(text);
  assert.equal(parsed.speakers.A.style.bgColor, '#0a0b0c');
  assert.deepEqual(parsed.customTop, { nested: [1, 2, { a: true }] });
  assert.deepEqual(parsed.ui, { someDesktopState: { keep: true, n: 7 } });
});

check('atomic write preserves tab indentation and absence of trailing newline', () => {
  const doc = baseDoc();
  const raw = JSON.stringify(doc, null, '\t');
  const file = writeProject('format-tab', doc, { raw });
  const { json } = runJson(['style', 'set', file, 'chatLayout.bubbleScale', '0.7', '--json']);
  assert.equal(json.ok, true);
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.startsWith('{\n\t"projectId":'), 'tab indentation preserved');
  assert.equal(text.endsWith('\n'), false, 'missing trailing newline preserved');
  assert.equal(JSON.parse(text).chatLayout.bubbleScale, 0.7);
});

check('STYLE-QA-01 BOM-prefixed project is accepted and its BOM preserved by style set', () => {
  const doc = baseDoc();
  const raw = `\uFEFF${JSON.stringify(doc, null, 2)}\r\n`;
  const file = writeProject('format-bom', doc, { raw });
  const res = runCli(['style', 'set', file, 'speakers.A.style.bgColor', '#0a0b0c', '--json']);
  assertExit(res, 0, 'BOM project style set');
  const json = parseSingleJson(res, 'BOM project style set');
  assert.equal(json.ok, true);
  const text = fs.readFileSync(file, 'utf8');
  assert.equal(text.charCodeAt(0), 0xfeff, 'BOM must be preserved');
  assert.equal(JSON.parse(text.slice(1)).speakers.A.style.bgColor, '#0a0b0c');
});

// ---------- 4. presets ----------
startSection('4. Presets: list / show / apply / save / export / import');
check('preset list exposes 6 built-ins with Chinese descriptions, scope, full styles and layout suggestions', () => {
  const { res, json } = runJson(['style', 'preset', 'list', '--json']);
  metrics.presetList = res.durationMs;
  assert.equal(json.ok, true);
  assert.equal(json.command, 'style');
  assert.equal(json.action, 'preset.list');
  assert.equal(json.presets.length, 6);
  assert.deepEqual(json.presets.map((p) => p.name), ['default', 'default-light', 'dark-glass', 'neon', 'minimal-mono', 'top-annotation']);
  for (const preset of json.presets) {
    assert.equal(preset.source, 'builtin');
    assert.ok(['both', 'annotation', 'speaker'].includes(preset.scope));
    assert.match(preset.description, /[\u4e00-\u9fff]/, `${preset.name}: Chinese description`);
    assert.ok(preset.layout && typeof preset.layout === 'object');
  }
  const table = Object.fromEntries(json.presets.map((p) => [p.name, p]));
  assert.equal(table['top-annotation'].scope, 'annotation');
  assert.equal(table['top-annotation'].style, null);
  assert.equal(table['top-annotation'].annotationStyle.annotationPosition, 'top');
  assert.equal(table['top-annotation'].annotationStyle.maxWidth, 840);
  assert.deepEqual(table['dark-glass'].layout, { topFadeEnabled: true, topFadeHeight: 100 });
  assert.deepEqual(table['neon'].layout, { animationStyle: 'pop', animationDuration: 0.25 });
  assert.deepEqual(table['minimal-mono'].layout, { compactMode: true, compactSpacing: 8 });
  assert.equal(table['default'].style.bgColor, '#2563eb');
  assert.equal(table['default'].style.bubbleShadow, true);
  assert.equal(table['default'].style.textShadow, true);
  assert.equal(table['default'].style.nameFontWeight, '700');
  assert.equal(table['default-light'].style.bgColor, '#f8fafc');
  assert.equal(table['dark-glass'].style.opacity, 0.82);
  assert.equal(table['neon'].style.borderWidth, 2);
  assert.equal(table['minimal-mono'].style.shadowSize, 0);
});

check('preset show returns full data and unknown names give STYLE_UNKNOWN_PRESET + didYouMean (exit 1)', () => {
  const { json } = runJson(['style', 'preset', 'show', 'dark-glass', '--json']);
  assert.equal(json.ok, true);
  assert.equal(json.action, 'preset.show');
  assert.equal(json.preset.name, 'dark-glass');
  assert.equal(json.preset.source, 'builtin');
  assert.equal(json.preset.scope, 'both');
  assert.equal(typeof json.preset.description, 'string');
  assert.ok(json.preset.description.length > 10);
  assert.equal(Object.keys(json.preset.style).length, 26);
  assert.equal(Object.keys(json.preset.annotationStyle).length, 31);
  assert.deepEqual(json.preset.layout, { topFadeEnabled: true, topFadeHeight: 100 });
  const bad = runJson(['style', 'preset', 'show', 'dark-glas', '--json'], 1);
  assert.equal(bad.json.error.code, 'STYLE_UNKNOWN_PRESET');
  assert.equal(bad.json.error.didYouMean, 'dark-glass');
  assert.match(bad.json.error.message, /Did you mean "dark-glass"/);
  const human = runCli(['style', 'preset', 'list']);
  assertExit(human, 0, 'preset list human');
  assert.match(human.stdout, /6 presets/);
  assert.match(human.stdout, /dark-glass/);
  assert.match(human.stdout, /\[builtin\]/);
});

check('preset apply dark-glass --speaker A --with-layout writes concrete style + layout + lock; validate clean', () => {
  const file = copyBase('preset-apply');
  const { res, json } = runJson(['style', 'preset', 'apply', file, 'dark-glass', '--speaker', 'A', '--with-layout', '--json']);
  assert.equal(json.ok, true);
  assert.equal(json.command, 'style');
  assert.equal(json.action, 'preset.apply');
  assert.equal(json.preset, 'dark-glass');
  assert.equal(json.source, 'builtin');
  assert.deepEqual(json.target, { kind: 'speaker', id: 'A' });
  assert.equal(json.changed, true);
  assert.equal(json.valid, true);
  assert.deepEqual(json.errors, []);
  assert.deepEqual(json.warnings, []);
  assert.ok(json.appliedPaths.includes('speakers.A.style.bgColor'));
  assert.ok(json.appliedPaths.includes('speakers.A.preset'));
  assert.ok(json.appliedPaths.includes('speakers.A.lockPreset'));
  assert.deepEqual(json.appliedLayoutPaths, ['chatLayout.topFadeEnabled', 'chatLayout.topFadeHeight']);
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(doc.speakers.A.style.bgColor, '#0f172a');
  assert.equal(doc.speakers.A.style.opacity, 0.82);
  assert.equal(doc.speakers.A.style.bubbleShadow, true);
  assert.equal(doc.speakers.A.preset, 'dark-glass');
  assert.equal(doc.speakers.A.lockPreset, true);
  assert.equal(doc.chatLayout.topFadeEnabled, true);
  assert.equal(doc.chatLayout.topFadeHeight, 100);
  assert.equal(doc.speakers.A.style.textColor, '#f8fafc');
  const val = runJson(['validate', file, '--json']).json;
  assert.equal(val.valid, true, JSON.stringify(val.errors));
  assert.deepEqual(val.warnings, []);
  return `${res.durationMs}ms`;
});

check('preset apply --no-lock, --annotation (create/update ANNOTATION), scope/target/usage errors leave file safe', () => {
  const file = copyBase('preset-nolock');
  const noLock = runJson(['style', 'preset', 'apply', file, 'neon', '--speaker', 'B', '--no-lock', '--json']).json;
  assert.equal(noLock.ok, true);
  assert.equal(noLock.source, 'builtin');
  assert.equal(noLock.changed, true);
  fromDoc: {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(doc.speakers.B.preset, 'neon');
    assert.equal(doc.speakers.B.lockPreset, false);
    assert.equal(doc.speakers.B.style.bgColor, '#1e1b4b');
    assert.equal(doc.speakers.B.style.borderWidth, 2);
    assert.deepEqual(noLock.appliedLayoutPaths, []);
    assert.equal(doc.chatLayout.topFadeEnabled, undefined);
    assert.equal(doc.chatLayout.topFadeHeight, undefined);
  }

  const annoFile = copyBase('preset-annotation', (d) => { delete d.speakers.ANNOTATION; });
  const anno = runJson(['style', 'preset', 'apply', annoFile, 'top-annotation', '--annotation', '--json']).json;
  assert.equal(anno.ok, true);
  assert.equal(anno.source, 'builtin');
  assert.deepEqual(anno.target, { kind: 'annotation', id: 'ANNOTATION' });
  assert.equal(anno.changed, true);
  assert.equal(anno.valid, true);
  const annoDoc = JSON.parse(fs.readFileSync(annoFile, 'utf8'));
  assert.equal(annoDoc.speakers.ANNOTATION.type, 'annotation');
  assert.equal(annoDoc.speakers.ANNOTATION.showAvatar, false);
  assert.equal(annoDoc.speakers.ANNOTATION.preset, 'top-annotation');
  assert.equal(annoDoc.speakers.ANNOTATION.lockPreset, true);
  assert.equal(annoDoc.speakers.ANNOTATION.style.annotationPosition, 'top');
  assert.equal(annoDoc.speakers.ANNOTATION.style.maxWidth, 840);
  assert.equal(annoDoc.speakers.ANNOTATION.style.bgColor, '#111827');
  assert.equal(annoDoc.speakers.ANNOTATION.style.bubbleShadow, true);
  const annoVal = runJson(['validate', annoFile, '--json']).json;
  assert.equal(annoVal.valid, true, JSON.stringify(annoVal.errors));
  assert.deepEqual(annoVal.warnings, []);

  const scopeFile = copyBase('preset-scope');
  const beforeScope = projectBytes(scopeFile);
  const scope = runJson(['style', 'preset', 'apply', scopeFile, 'top-annotation', '--speaker', 'A', '--json'], 1);
  assert.equal(scope.json.error.code, 'STYLE_PRESET_SCOPE');
  assert.equal(scope.json.error.path, 'top-annotation');
  assert.deepEqual(projectBytes(scopeFile), beforeScope);

  const badPreset = runJson(['style', 'preset', 'apply', scopeFile, 'dark-glas', '--speaker', 'A', '--json'], 1);
  assert.equal(badPreset.json.error.code, 'STYLE_UNKNOWN_PRESET');
  assert.equal(badPreset.json.error.didYouMean, 'dark-glass');
  assert.deepEqual(projectBytes(scopeFile), beforeScope);
  const badTarget = runJson(['style', 'preset', 'apply', scopeFile, 'dark-glass', '--speaker', 'Z', '--json'], 1);
  assert.equal(badTarget.json.error.code, 'STYLE_INVALID_TARGET');
  assert.equal(badTarget.json.error.didYouMean, 'A');
  assert.deepEqual(projectBytes(scopeFile), beforeScope);

  for (const [label, args] of [
    ['missing-target', ['style', 'preset', 'apply', scopeFile, 'dark-glass', '--json']],
    ['both-targets', ['style', 'preset', 'apply', scopeFile, 'dark-glass', '--speaker', 'A', '--annotation', '--json']],
    ['bad-option', ['style', 'preset', 'apply', scopeFile, 'dark-glass', '--speaker', 'A', '--force', '--json']],
  ]) {
    const res = runJson(args, 2);
    assert.equal(res.json.error.code, 'CLI_USAGE', label);
    assert.equal(res.json.command, 'style', label);
    assert.deepEqual(projectBytes(scopeFile), beforeScope, label);
  }
});

check('preset save writes ui.presets/ui.annotationPresets; list(project) exposes them; export/import round-trips desktop format', () => {
  const file = copyBase('preset-save');
  const save = runJson(['style', 'preset', 'save', file, 'my-style', '--speaker', 'A', '--json']).json;
  assert.equal(save.ok, true);
  assert.equal(save.action, 'preset.save');
  assert.equal(save.preset, 'my-style');
  assert.equal(save.scope, 'speaker');
  assert.equal(save.collection, 'ui.presets');
  assert.equal(save.overwritten, false);
  assert.equal(save.valid, true);
  assert.deepEqual(save.errors, []);
  let doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(doc.ui && doc.ui.presets && doc.ui.presets['my-style'], 'ui.presets entry missing');
  assert.equal(doc.ui.presets['my-style'].style.bgColor, '#2563eb');
  assert.equal(doc.ui.presets['my-style'].avatar, '');
  assert.equal(doc.ui.presets['my-style'].side, 'left');
  const saveAgain = runJson(['style', 'preset', 'save', file, 'my-style', '--speaker', 'A', '--json']).json;
  assert.equal(saveAgain.overwritten, true);
  const saveAnno = runJson(['style', 'preset', 'save', file, 'my-anno', '--annotation', '--json']).json;
  assert.equal(saveAnno.ok, true);
  assert.equal(saveAnno.scope, 'annotation');
  assert.equal(saveAnno.collection, 'ui.annotationPresets');
  doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(doc.ui.annotationPresets['my-anno'].style.bgColor, '#111827');
  assert.equal(doc.ui.annotationPresets['my-anno'].side, 'center');
  assert.equal(doc.ui.presets['my-anno'], undefined, 'annotation save must not write ui.presets');

  // apply a built-in on B so export also includes a referenced builtin
  runJson(['style', 'preset', 'apply', file, 'dark-glass', '--speaker', 'B', '--json']);
  const list = runJson(['style', 'preset', 'list', file, '--json']).json;
  assert.equal(list.ok, true);
  assert.equal(list.project, file);
  assert.ok(list.presets.length >= 8);
  const myStyle = list.presets.find((p) => p.name === 'my-style');
  assert.ok(myStyle, 'project preset my-style should be listed');
  assert.equal(myStyle.source, 'project');
  assert.equal(myStyle.scope, 'speaker');
  assert.equal(myStyle.style.bgColor, '#2563eb');
  assert.match(myStyle.description, /项目预设/);
  const myAnno = list.presets.find((p) => p.name === 'my-anno');
  assert.equal(myAnno.source, 'project');
  assert.equal(myAnno.scope, 'annotation');
  assert.equal(myAnno.annotationStyle.bgColor, '#111827');
  assert.equal(myAnno.style, null);

  const exportPath = path.join(outDir, 'presets-export.json');
  const exp = runJson(['style', 'preset', 'export', file, '-o', exportPath, '--json']).json;
  assert.equal(exp.ok, true);
  assert.equal(exp.action, 'preset.export');
  assert.equal(exp.output, exportPath);
  assert.ok(exp.speakers.includes('my-style'));
  assert.ok(exp.speakers.includes('dark-glass'));
  assert.ok(exp.annotations.includes('my-anno'));
  const exported = JSON.parse(fs.readFileSync(exportPath, 'utf8'));
  assert.deepEqual(Object.keys(exported).sort(), ['annotations', 'speakers']);
  assert.ok(exported.speakers['my-style'].style && exported.speakers['my-style'].style.bgColor === '#2563eb');
  assert.ok(exported.speakers['dark-glass'].style && exported.speakers['dark-glass'].style.bgColor === '#0f172a');
  assert.ok(exported.annotations['my-anno'].style && exported.annotations['my-anno'].style.bgColor === '#111827');

  // round trip into a fresh project
  const fresh = copyBase('preset-roundtrip', (d) => { delete d.ui; });
  const imp = runJson(['style', 'preset', 'import', fresh, exportPath, '--json']).json;
  assert.equal(imp.ok, true);
  assert.equal(imp.action, 'preset.import');
  assert.ok(imp.imported.speakers.includes('my-style'));
  assert.ok(imp.imported.speakers.includes('dark-glass'));
  assert.ok(imp.imported.annotations.includes('my-anno'));
  assert.equal(imp.valid, true);
  const freshDoc = JSON.parse(fs.readFileSync(fresh, 'utf8'));
  assert.equal(freshDoc.ui.presets['my-style'].style.bgColor, '#2563eb');
  assert.equal(freshDoc.ui.annotationPresets['my-anno'].style.bgColor, '#111827');
  const freshList = runJson(['style', 'preset', 'list', fresh, '--json']).json;
  assert.ok(freshList.presets.some((p) => p.name === 'my-style' && p.source === 'project'));
  assert.ok(freshList.presets.some((p) => p.name === 'my-anno' && p.source === 'project'));
  const applyProject = runJson(['style', 'preset', 'apply', fresh, 'my-style', '--speaker', 'A', '--json']).json;
  assert.equal(applyProject.ok, true);
  assert.equal(applyProject.source, 'project');
  assert.equal(applyProject.valid, true);
  const afterApply = JSON.parse(fs.readFileSync(fresh, 'utf8'));
  assert.equal(afterApply.speakers.A.preset, 'my-style');
  assert.equal(afterApply.speakers.A.style.bgColor, '#2563eb');
  const applyAnno = runJson(['style', 'preset', 'apply', fresh, 'my-anno', '--annotation', '--json']).json;
  assert.equal(applyAnno.ok, true);
  assert.equal(applyAnno.source, 'project');
  const afterAnno = JSON.parse(fs.readFileSync(fresh, 'utf8'));
  assert.equal(afterAnno.speakers.ANNOTATION.style.bgColor, '#111827');
});

check('preset import supports desktop {speakers,annotations}, ui.presets project format, dedupe, and rejects bad files', () => {
  const file = copyBase('preset-import-formats');
  const desktopPath = path.join(outDir, 'desktop-presets.json');
  fs.writeFileSync(desktopPath, JSON.stringify({
    speakers: { desk: { style: { bgColor: '#123456', textColor: '#ffffff' }, avatar: '', side: 'left' } },
    annotations: { ann: { style: { bgColor: '#654321', textColor: '#ffffff' }, avatar: '', side: 'center' } },
  }, null, 2));
  const imp1 = runJson(['style', 'preset', 'import', file, desktopPath, '--json']).json;
  assert.equal(imp1.ok, true);
  assert.deepEqual(imp1.imported, { speakers: ['desk'], annotations: ['ann'] });
  assert.equal(imp1.valid, true);
  let doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(doc.ui.presets.desk.style.bgColor, '#123456');
  assert.equal(doc.ui.annotationPresets.ann.style.bgColor, '#654321');
  let list = runJson(['style', 'preset', 'list', file, '--json']).json;
  assert.ok(list.presets.some((p) => p.name === 'desk' && p.source === 'project' && p.scope === 'speaker' && p.style.bgColor === '#123456'));
  assert.ok(list.presets.some((p) => p.name === 'ann' && p.source === 'project' && p.scope === 'annotation' && p.annotationStyle.bgColor === '#654321'));
  const applyDesk = runJson(['style', 'preset', 'apply', file, 'desk', '--speaker', 'B', '--json']).json;
  assert.equal(applyDesk.ok, true);
  assert.equal(applyDesk.source, 'project');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).speakers.B.style.bgColor, '#123456');
  const applyAnn = runJson(['style', 'preset', 'apply', file, 'ann', '--annotation', '--json']).json;
  assert.equal(applyAnn.ok, true);
  assert.equal(applyAnn.source, 'project');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).speakers.ANNOTATION.style.bgColor, '#654321');

  // duplicate import adds " (2)"
  const dup = runJson(['style', 'preset', 'import', file, desktopPath, '--json']).json;
  assert.deepEqual(dup.imported, { speakers: ['desk (2)'], annotations: ['ann (2)'] });
  list = runJson(['style', 'preset', 'list', file, '--json']).json;
  assert.ok(list.presets.some((p) => p.name === 'desk (2)' && p.source === 'project'));

  // ui.presets project format
  const projectPresetPath = path.join(outDir, 'project-with-ui-presets.pomchat');
  fs.writeFileSync(projectPresetPath, JSON.stringify({
    projectTitle: 'Donor',
    ui: {
      presets: { up: { style: { bgColor: '#abcdef' }, avatar: 'assets/avatar.png', side: 'right' } },
      annotationPresets: { ua: { style: { bgColor: '#fedcba' }, avatar: '', side: 'center' } },
    },
  }, null, 2));
  const imp2 = runJson(['style', 'preset', 'import', file, projectPresetPath, '--json']).json;
  assert.equal(imp2.ok, true);
  assert.deepEqual(imp2.imported, { speakers: ['up'], annotations: ['ua'] });
  const list2 = runJson(['style', 'preset', 'list', file, '--json']).json;
  assert.ok(list2.presets.some((p) => p.name === 'up' && p.source === 'project' && p.style.bgColor === '#abcdef'));
  assert.ok(list2.presets.some((p) => p.name === 'ua' && p.source === 'project' && p.annotationStyle.bgColor === '#fedcba'));
  const applyUp = runJson(['style', 'preset', 'apply', file, 'up', '--speaker', 'A', '--json']).json;
  assert.equal(applyUp.ok, true);
  assert.equal(applyUp.source, 'project');
  const docAfterUp = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(docAfterUp.speakers.A.style.bgColor, '#abcdef');
  assert.equal(docAfterUp.speakers.A.side, 'right');

  // bad imports
  const beforeBad = projectBytes(file);
  const missing = runJson(['style', 'preset', 'import', file, path.join(outDir, 'nope-presets.json'), '--json'], 1);
  assert.equal(missing.json.error.code, 'PROJECT_NOT_FOUND');
  const invalidJsonPath = path.join(outDir, 'invalid-presets.json');
  fs.writeFileSync(invalidJsonPath, '{bad');
  assert.equal(runJson(['style', 'preset', 'import', file, invalidJsonPath, '--json'], 1).json.error.code, 'PROJECT_INVALID_JSON');
  const arrayPath = path.join(outDir, 'array-presets.json');
  fs.writeFileSync(arrayPath, '[]');
  assert.equal(runJson(['style', 'preset', 'import', file, arrayPath, '--json'], 1).json.error.code, 'STYLE_PRESET_FILE_INVALID');
  const emptyPath = path.join(outDir, 'empty-presets.json');
  fs.writeFileSync(emptyPath, '{}');
  assert.equal(runJson(['style', 'preset', 'import', file, emptyPath, '--json'], 1).json.error.code, 'STYLE_PRESET_FILE_INVALID');
  const badStylePath = path.join(outDir, 'bad-style-presets.json');
  fs.writeFileSync(badStylePath, JSON.stringify({ speakers: { bad: { style: { bgColor: 'notacolor' }, avatar: '', side: 'left' } } }));
  const badStyle = runJson(['style', 'preset', 'import', file, badStylePath, '--json'], 1);
  assert.equal(badStyle.json.error.code, 'PROJECT_INVALID_VALUE');
  assert.match(badStyle.json.error.path, /ui\.presets\.bad\.style\.bgColor/);
  assert.deepEqual(projectBytes(file), beforeBad, 'failed imports must not change the project');

  const noOut = runJson(['style', 'preset', 'export', file, '--json'], 2);
  assert.equal(noOut.json.error.code, 'CLI_USAGE');
});

check('STYLE-QA-02 preset save/apply merges catalog style defaults (bubbleShadow/textShadow/nameFontWeight/nameFontFamily) into the saved style', () => {
  const file = copyBase('preset-default-guard', (d) => {
    delete d.speakers.A.style.nameFontFamily;
    delete d.speakers.A.style.bubbleShadow;
    delete d.speakers.A.style.textShadow;
  });
  const save = runJson(['style', 'preset', 'save', file, 'guard', '--speaker', 'A', '--json']).json;
  assert.equal(save.ok, true);
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  const savedStyle = doc.ui.presets.guard.style;
  for (const [key, expected] of Object.entries({ bubbleShadow: true, textShadow: true, nameFontWeight: '700', nameFontFamily: 'system-ui' })) {
    assert.deepEqual(savedStyle[key], expected, `ui.presets.guard.style.${key} (catalog default ${JSON.stringify(expected)})`);
  }
});

// ---------- 5. validate enhancements + fixes ----------
startSection('5. validate warnings, noise control, and rendering fixes');
check('validate reports unknown style keys + didYouMean, no-op/limited-scope/UI-only warnings with exact paths (exit 0, valid)', () => {
  const file = copyBase('validate-warnings', (d) => {
    d.speakers.A.style.borderRadiu = 10;
    d.chatLayout.bubbleScal = 1.1;
    d.speakers.A.theme = 'dark';
    d.speakers.A.style.scale = 1.1;
    d.chatLayout.showMeta = false;
    d.speakers.A.style.maxWidth = 500;
    d.speakers.A.style.animationStyle = 'pop';
    d.speakers.A.style.annotationPosition = 'top';
    d.background.slides.push({ id: 'img', type: 'image', layer: 'background', start: 0, end: 1.2, image: 'assets/bg.png', fit: 'contain', position: 'center' });
    d.background.slides[1].position = 'center';
    d.ui = { themeColor: '#ff0000', secondaryThemeColor: '#00ff00', isDarkMode: true, uiFontScale: 1.1, someUiState: { ignored: true } };
    d.anotherUnknownTop = { ignored: true };
  });
  const { res, json } = runJson(['validate', file, '--json']);
  assert.equal(json.ok, true);
  assert.equal(json.valid, true, JSON.stringify(json.errors));
  assert.deepEqual(json.errors, []);
  const w = json.warnings;
  issueAt(w, 'PROJECT_UNKNOWN_STYLE_FIELD', 'speakers.A.style.borderRadiu', /Did you mean "borderRadius"\?/);
  issueAt(w, 'PROJECT_UNKNOWN_STYLE_FIELD', 'chatLayout.bubbleScal', /Did you mean "bubbleScale"\?/);
  issueAt(w, 'PROJECT_STYLE_FIELD_NO_EFFECT', 'speakers.A.theme');
  issueAt(w, 'PROJECT_STYLE_FIELD_NO_EFFECT', 'speakers.A.style.scale');
  issueAt(w, 'PROJECT_STYLE_FIELD_NO_EFFECT', 'chatLayout.showMeta');
  issueAt(w, 'PROJECT_STYLE_FIELD_LIMITED_SCOPE', 'speakers.A.style.maxWidth');
  issueAt(w, 'PROJECT_STYLE_FIELD_LIMITED_SCOPE', 'speakers.A.style.animationStyle');
  issueAt(w, 'PROJECT_STYLE_FIELD_LIMITED_SCOPE', 'speakers.A.style.annotationPosition');
  issueAt(w, 'PROJECT_STYLE_FIELD_NO_EFFECT', 'background.slides[2].fit');
  issueAt(w, 'PROJECT_STYLE_FIELD_NO_EFFECT', 'background.slides[2].position');
  // noise control: normal speaker margin and overlay text position are not warned in validate
  noIssueAt(w, 'PROJECT_STYLE_FIELD_LIMITED_SCOPE', 'speakers.A.style.margin');
  noIssueAt(w, 'PROJECT_STYLE_FIELD_NO_EFFECT', 'background.slides[1].position');
  // UI-only known keys; unknown ui/top-level keys stay quiet
  issueAt(w, 'PROJECT_UI_ONLY_FIELD', 'ui.themeColor');
  issueAt(w, 'PROJECT_UI_ONLY_FIELD', 'ui.secondaryThemeColor');
  issueAt(w, 'PROJECT_UI_ONLY_FIELD', 'ui.isDarkMode');
  issueAt(w, 'PROJECT_UI_ONLY_FIELD', 'ui.uiFontScale');
  assert.equal(w.some((x) => x.path.includes('someUiState')), false, 'unknown ui key should not warn');
  assert.equal(w.some((x) => x.path.includes('anotherUnknownTop')), false, 'top-level unknown field should not warn');
  assert.equal(res.stderr, '');
  return `${res.durationMs}ms, ${w.length} warnings`;
});

check('validate warns suspected-ms audioVizSmoothing alongside range error; style set rejects 40 without writing', () => {
  const file = copyBase('validate-smoothing', (d) => { d.background.slides[0].audioVizSmoothing = 40; });
  const { json } = runJson(['validate', file, '--json'], 1);
  assert.equal(json.valid, false);
  const err = issueAt(json.errors, 'PROJECT_INVALID_VALUE', 'background.slides[0].audioVizSmoothing');
  assert.match(err.message, /0\.18|1/);
  const warned = issueAt(json.warnings, 'PROJECT_AUDIO_VIZ_SMOOTHING_SUSPECTED_MS', 'background.slides[0].audioVizSmoothing');
  assert.match(warned.message, /seconds|milliseconds|ms/i);
  const setRes = runJson(['style', 'set', copyBase('set-smoothing-ms'), 'background.slides[0].audioVizSmoothing', '40', '--json'], 1);
  assert.equal(setRes.json.error.code, 'PROJECT_INVALID_VALUE');
  assert.equal(setRes.json.error.path, 'background.slides[0].audioVizSmoothing');
  assert.ok(Array.isArray(setRes.json.error.errors) && setRes.json.error.errors.length > 0);
});

check('validate handles missing font family warning, derived family, and suppresses it when the font file is also missing', () => {
  const file = copyBase('font-family-missing', (d) => { delete d.fontPresets.qaFont.family; });
  const val = runJson(['validate', file, '--json']);
  assert.equal(val.json.valid, true);
  assert.deepEqual(val.json.errors, []);
  const warning = issueAt(val.json.warnings, 'PROJECT_FONT_FAMILY_MISSING', 'fontPresets.qaFont.family');
  assert.match(warning.message, /PomChat_Font_qaFont|family/i);
  const eff = runJson(['style', 'get', file, 'fontPresets.qaFont.family', '--effective', '--json']).json;
  assert.equal(eff.value, 'PomChat_Font_qaFont');
  assert.equal(eff.defaultValue, 'PomChat_Font_qaFont');
  assert.equal(eff.explicitValue, null);
  const list = runJson(['style', 'list', file, '--domain', 'font', '--json']).json;
  const item = findItem(list.items, 'fontPresets.qaFont.family');
  assert.equal(item.source, 'default');
  assert.equal(item.effective, 'PomChat_Font_qaFont');

  const missingFile = copyBase('font-file-missing', (d) => {
    delete d.fontPresets.qaFont.family;
    d.fontPresets.qaFont.filePath = 'assets/does-not-exist.ttf';
  });
  const valMissing = runJson(['validate', missingFile, '--json']).json;
  assert.equal(valMissing.valid, true);
  issueAt(valMissing.warnings, 'PROJECT_MISSING_ASSET', 'fontPresets.qaFont.filePath');
  assert.equal(valMissing.warnings.some((x) => x.code === 'PROJECT_FONT_FAMILY_MISSING'), false, 'must not stack family warning when font file is missing');
});

check('validate checks ui.presets/ui.annotationPresets shape and style fields (unknown key warning, bad type error)', () => {
  const file = copyBase('ui-presets-validate', (d) => {
    d.ui = {
      presets: {
        good: { style: { bgColor: '#ffffff', borderRadiu: 4 }, avatar: '', side: 'left' },
        bare: { bgColor: '#000000', textColor: '#ffffff' },
        bad: { style: 'nope' },
      },
      annotationPresets: {
        a: { style: { annotationPosition: 'top' }, avatar: '', side: 'center' },
      },
    };
  });
  const { json } = runJson(['validate', file, '--json'], 1);
  assert.equal(json.valid, false);
  issueAt(json.errors, 'PROJECT_INVALID_TYPE', 'ui.presets.bad.style');
  issueAt(json.warnings, 'PROJECT_UNKNOWN_STYLE_FIELD', 'ui.presets.good.style.borderRadiu', /Did you mean "borderRadius"\?/);
  assert.equal(json.warnings.some((x) => x.path.includes('bare')), false, 'bare style object should validate cleanly');
});

check('examples/demo, examples/parity and fixtures validate without new errors or unreasonable warnings', () => {
  const expectClean = [
    path.join(root, 'examples', 'demo', 'demo.pomchat'),
    path.join(root, 'examples', 'parity', 'font.pomchat'),
    path.join(root, 'examples', 'parity', 'background-video.pomchat'),
    path.join(root, 'examples', 'parity', 'gif.pomchat'),
    path.join(root, 'examples', 'parity', 'multitrack.pomchat'),
    path.join(root, 'examples', 'parity', 'markdown-image.pomchat'),
    path.join(root, 'fixtures', 'valid', 'minimal.pomchat'),
    path.join(root, 'fixtures', 'render', 'tiny.pomchat'),
  ];
  for (const file of expectClean) {
    const { json } = runJson(['validate', file, '--json']);
    assert.equal(json.valid, true, `${path.relative(root, file)}: ${JSON.stringify(json.errors)}`);
    assert.deepEqual(json.errors, [], `${path.relative(root, file)}: errors`);
    assert.deepEqual(json.warnings, [], `${path.relative(root, file)}: unexpected warnings ${JSON.stringify(json.warnings)}`);
  }
  const missingAssets = runJson(['validate', path.join(root, 'fixtures', 'invalid', 'missing-assets.pomchat'), '--json']).json;
  assert.equal(missingAssets.valid, true);
  assert.equal(missingAssets.errors.length, 0);
  assert.equal(missingAssets.warnings.length, 4, JSON.stringify(missingAssets.warnings));
  assert.ok(missingAssets.warnings.every((w) => w.code === 'PROJECT_MISSING_ASSET'));
  const noAudio = runJson(['validate', path.join(root, 'fixtures', 'invalid', 'audio-viz-no-audio.pomchat'), '--json']).json;
  assert.equal(noAudio.valid, true);
  assert.deepEqual(noAudio.errors, []);
  assert.equal(noAudio.warnings.length, 1);
  assert.equal(noAudio.warnings[0].code, 'PROJECT_AUDIO_VIZ_NO_AUDIO');
  for (const name of ['missing-fields', 'bad-types', 'inverted-times', 'unknown-speaker', 'missing-audio']) {
    const res = runJson(['validate', path.join(root, 'fixtures', 'invalid', `${name}.pomchat`), '--json'], 1);
    assert.ok(res.json.errors.length > 0, `${name}: expected errors`);
  }
  const initDir = path.join(runDir, 'init-check');
  const init = runJson(['init', initDir, '--json']).json;
  assert.equal(init.valid, true);
  assert.deepEqual(init.warnings, []);
});

let baselineMd5 = null;
const baselinePng = path.join(outDir, 'baseline.png');
let explicitAnnoMd5 = null;
check('explicit type=annotation merges annotation defaults and renders identically to implicit ANNOTATION', () => {
  const explicit = runJson(['still', baseFile, '-o', baselinePng, '--frame', '6', '--json']);
  metrics.stillBase = explicit.res.durationMs;
  assert.equal(explicit.json.ok, true);
  assert.deepEqual(readPngSize(baselinePng), { width: 320, height: 180 });
  baselineMd5 = md5File(baselinePng);
  explicitAnnoMd5 = baselineMd5;

  const implicitFile = copyBase('anno-implicit', (d) => { delete d.speakers.ANNOTATION; });
  const valImplicit = runJson(['validate', implicitFile, '--json']).json;
  assert.equal(valImplicit.valid, true, JSON.stringify(valImplicit.errors));
  const implicitPng = path.join(outDir, 'anno-implicit.png');
  const implicit = runJson(['still', implicitFile, '-o', implicitPng, '--frame', '6', '--json']);
  assert.equal(implicit.json.ok, true);
  metrics.stillAnnoImplicit = implicit.res.durationMs;
  assert.equal(md5File(implicitPng), explicitAnnoMd5, 'explicit annotation with only textColor must match implicit annotation defaults');
  return `md5=${explicitAnnoMd5.slice(0, 12)}… (${explicit.res.durationMs}ms)`;
});

check('background.renderStartsAtZero false/true are preserved, set-able, and change background-video still frame', () => {
  const videoDoc = {
    projectTitle: 'QA Video Background',
    fps: 5,
    dimensions: { width: 160, height: 90 },
    exportRange: { start: 1, end: 2 },
    audioPath: '',
    background: {
      image: 'assets/bg-video.mp4',
      blur: 0,
      brightness: 1,
      fit: 'cover',
      position: 'center',
      duration: 2.5,
      renderStartsAtZero: false,
      slides: [],
    },
    chatLayout: {
      paddingTop: 0, paddingBottom: 4, paddingX: 4, paddingLeft: 4, paddingRight: 4,
      bubbleScale: 0.4, bubbleMaxWidthPercent: 70, bubbleLineHeight: 1.2, avatarSize: 12,
      speakerNameSize: 8, timestampSize: 8, animationStyle: 'none', animationDuration: 0,
      maxVisibleBubbles: 1, showAvatar: false, showSpeakerName: false, showTimestamp: false,
      interruptionEnabled: false, showMeta: true, compactMode: false, compactSpacing: 4,
      independentTracksEnabled: false, trackCount: 1,
    },
    speakers: { A: { name: 'A', avatar: '', side: 'left', type: 'speaker', showAvatar: false } },
    content: [{ start: 0, end: 3, speaker: 'A', type: 'text', text: 'bg', visible: false }],
  };
  const videoFile = writeProject('bgvideo', videoDoc);
  const val = runJson(['validate', videoFile, '--json']).json;
  assert.equal(val.valid, true, JSON.stringify(val.errors));
  assert.deepEqual(val.warnings, []);
  const getFalse = runJson(['style', 'get', videoFile, 'background.renderStartsAtZero', '--effective', '--json']).json;
  assert.equal(getFalse.value, false);
  assert.equal(getFalse.explicit, true);
  const falsePng = path.join(outDir, 'bgvideo-false.png');
  const falseStill = runJson(['still', videoFile, '-o', falsePng, '--frame', '0', '--json']);
  assert.equal(falseStill.json.ok, true);
  metrics.stillBgFalse = falseStill.res.durationMs;
  const falseMd5 = md5File(falsePng);
  const setTrue = runJson(['style', 'set', videoFile, 'background.renderStartsAtZero', 'true', '--json']).json;
  assert.equal(setTrue.ok, true);
  assert.equal(setTrue.value, true);
  assert.equal(setTrue.changed, true);
  assert.equal(setTrue.valid, true);
  assert.deepEqual(setTrue.warnings, []);
  const getTrue = runJson(['style', 'get', videoFile, 'background.renderStartsAtZero', '--effective', '--json']).json;
  assert.equal(getTrue.value, true);
  assert.equal(getTrue.explicit, true);
  const truePng = path.join(outDir, 'bgvideo-true.png');
  const trueStill = runJson(['still', videoFile, '-o', truePng, '--frame', '0', '--json']);
  assert.equal(trueStill.json.ok, true);
  metrics.stillBgTrue = trueStill.res.durationMs;
  const trueMd5 = md5File(truePng);
  assert.notEqual(trueMd5, falseMd5, `renderStartsAtZero false=${falseMd5} true=${trueMd5} should differ`);
  return `false=${falseMd5.slice(0, 12)}… true=${trueMd5.slice(0, 12)}…`;
});

// ---------- 6. rendering domain frame diffs + preset still ----------
startSection('6. Independent still frame diffs (5 style domains + preset apply)');
let matchingFontMd5 = null;
const domainCases = [
  { name: 'style-bgColor', domain: 'speakers.A.style', path: 'speakers.A.style.bgColor', value: '#e11d48', expectedValue: '#e11d48' },
  { name: 'layout-bubbleScale', domain: 'chatLayout', path: 'chatLayout.bubbleScale', value: '0.9', expectedValue: 0.9 },
  { name: 'background-blur', domain: 'background', path: 'background.blur', value: '12', expectedValue: 12 },
  { name: 'slide-audioVizColor', domain: 'background.slides[0]', path: 'background.slides[0].audioVizColor', value: '#22c55e', expectedValue: '#22c55e' },
  { name: 'fontPresets-family', domain: 'fontPresets.qaFont', path: 'fontPresets.qaFont.family', value: 'PomChat_Font_qaFont', expectedValue: 'PomChat_Font_qaFont' },
];
for (const item of domainCases) {
  check(`style set ${item.path} + still frame 6 changes PNG md5 (${item.domain})`, () => {
    const file = path.join(projectDir, `${item.name}.pomchat`);
    fs.copyFileSync(baseFile, file);
    const set = runJson(['style', 'set', file, item.path, item.value, '--json']);
    assert.equal(set.json.ok, true);
    assert.equal(set.json.changed, true);
    assert.equal(set.json.valid, true);
    assert.equal(set.json.affectedRender, true);
    assert.deepEqual(set.json.warnings, [], JSON.stringify(set.json.warnings));
    assert.deepEqual(set.json.value, item.expectedValue);
    const png = path.join(outDir, `${item.name}.png`);
    const still = runJson(['still', file, '-o', png, '--frame', '6', '--json']);
    assert.equal(still.json.ok, true);
    assert.equal(still.json.frame, 6);
    const md5 = md5File(png);
    assert.equal(readPngSize(png).width, 320);
    assert.notEqual(md5, baselineMd5, `${item.path}: expected frame md5 to change`);
    if (item.name === 'fontPresets-family') matchingFontMd5 = md5;
    metrics[`still-${item.name}`] = still.res.durationMs;
    return `md5 ${baselineMd5.slice(0, 8)} -> ${md5.slice(0, 8)} (set ${set.res.durationMs}ms, still ${still.res.durationMs}ms)`;
  });
}

check('apply built-in preset dark-glass (--speaker A --with-layout) leaves validate clean and changes still output', () => {
  const file = copyBase('preset-render');
  const apply = runJson(['style', 'preset', 'apply', file, 'dark-glass', '--speaker', 'A', '--with-layout', '--json']);
  assert.equal(apply.json.ok, true);
  assert.equal(apply.json.valid, true);
  assert.equal(apply.json.changed, true);
  const val = runJson(['validate', file, '--json']);
  assert.equal(val.json.valid, true, JSON.stringify(val.json.errors));
  assert.equal(val.json.errors.length, 0);
  const png = path.join(outDir, 'preset-dark-glass.png');
  const still = runJson(['still', file, '-o', png, '--frame', '6', '--json']);
  assert.equal(still.json.ok, true);
  assert.equal(readPngSize(png).width, 320);
  const md5 = md5File(png);
  assert.notEqual(md5, baselineMd5);
  metrics['still-preset'] = still.res.durationMs;
  return `md5 ${baselineMd5.slice(0, 8)} -> ${md5.slice(0, 8)} (${apply.res.durationMs}ms + ${still.res.durationMs}ms)`;
});

check('missing font family: reset -> derived family warning/effective value and still uses derived font (matches explicit match)', () => {
  const file = copyBase('font-reset');
  const reset = runJson(['style', 'reset', file, 'fontPresets.qaFont.family', '--json']);
  assert.equal(reset.json.ok, true);
  assert.equal(reset.json.removed, true);
  assert.equal(reset.json.defaultValue, 'PomChat_Font_qaFont');
  assert.equal(reset.json.effectiveValue, 'PomChat_Font_qaFont');
  const val = runJson(['validate', file, '--json']);
  assert.equal(val.json.valid, true);
  assert.deepEqual(val.json.errors, []);
  issueAt(val.json.warnings, 'PROJECT_FONT_FAMILY_MISSING', 'fontPresets.qaFont.family');
  const eff = runJson(['style', 'get', file, 'fontPresets.qaFont.family', '--effective', '--json']).json;
  assert.equal(eff.value, 'PomChat_Font_qaFont');
  const png = path.join(outDir, 'font-derived.png');
  const still = runJson(['still', file, '-o', png, '--frame', '6', '--json']);
  assert.equal(still.json.ok, true);
  const md5 = md5File(png);
  assert.ok(matchingFontMd5, 'font-family domain still should have run');
  assert.equal(md5, matchingFontMd5, 'derived PomChat_Font_qaFont must render same as explicit family PomChat_Font_qaFont');
  assert.notEqual(md5, baselineMd5, 'derived font must differ from fallback (disabled family) baseline');
  metrics['still-font-derived'] = still.res.durationMs;
  return `md5=${md5.slice(0, 12)}… matches explicit family`;
});

// ---------- 7. CLI envelopes / usage ----------
startSection('7. CLI envelopes, usage errors and exit codes');
check('style CLI rejects bad usage with exit 2 CLI_USAGE, single JSON envelope, command=style (also --json before command)', () => {
  const cases = [
    ['no-action', ['style', '--json']],
    ['unknown-action', ['style', 'bogus', '--json']],
    ['list-bad-option', ['style', 'list', '--bogus', '--json']],
    ['get-missing-args', ['style', 'get', baseFile, '--json']],
    ['set-missing-value', ['style', 'set', baseFile, 'speakers.A.style.bgColor', '--json']],
    ['reset-missing-path', ['style', 'reset', baseFile, '--json']],
    ['set-bad-option', ['style', 'set', baseFile, 'speakers.A.style.bgColor', '#fff', '--force', '--json']],
    ['preset-no-action', ['style', 'preset', '--json']],
    ['preset-unknown-action', ['style', 'preset', 'bogus', '--json']],
    ['preset-list-bad-option', ['style', 'preset', 'list', '--speaker', 'A', '--json']],
    ['preset-show-missing-name', ['style', 'preset', 'show', '--json']],
    ['preset-save-missing-target', ['style', 'preset', 'save', baseFile, 'x', '--json']],
    ['json-before-command', ['--json', 'style', 'bogus']],
  ];
  for (const [label, args] of cases) {
    const res = runCli(args);
    assertExit(res, 2, label);
    const json = parseSingleJson(res, label);
    assert.equal(json.ok, false, label);
    assert.equal(json.command, 'style', label);
    assert.equal(json.error.code, 'CLI_USAGE', label);
    assert.equal(typeof json.error.message, 'string', label);
    assert.equal(res.stderr, '', label);
  }
  const humanBad = runCli(['style', 'bogus']);
  assertExit(humanBad, 2, 'style unknown action human');
  assert.equal(humanBad.stdout, '');
  assert.match(humanBad.stderr, /pomchat: Unknown style action "bogus"/);
  assert.match(humanBad.stderr, /pomchat --help/);
});

check('style list/get/set human-readable outputs are readable', () => {
  const listHuman = runCli(['style', 'list']);
  assertExit(listHuman, 0, 'style list human');
  assert.match(listHuman.stdout, /Style catalog 1\.0\.0: 141 fields \+ 7 markdown syntax entries/);
  assert.match(listHuman.stdout, /style: 35 fields/);
  assert.match(listHuman.stdout, /snapshot: 10 fields/);
  assert.match(listHuman.stdout, /Notes:/);
  const setHuman = runCli(['style', 'set', copyBase('human-set'), 'speakers.A.style.bgColor', '#abcdef']);
  assertExit(setHuman, 0, 'style set human');
  assert.match(setHuman.stdout, /Set .*pomchat/);
  assert.match(setHuman.stdout, /speakers\.A\.style\.bgColor: "#2563eb" -> "#abcdef"/);
  assert.match(setHuman.stdout, /Changed: yes; valid: yes/);
  const resetHuman = runCli(['style', 'reset', copyBase('human-reset'), 'speakers.A.style.bgColor']);
  assertExit(resetHuman, 0, 'style reset human');
  assert.match(resetHuman.stdout, /Reset .*pomchat/);
  assert.match(resetHuman.stdout, /previous "#2563eb" -> default "#2563eb" \(effective "#2563eb"\)/);
});

// ---------- 8. docs cross-check ----------
startSection('8. Documentation cross-check');
check('README / AGENT_GUIDE / decision 10 / DEVELOPMENT mention style contracts consistently', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
  const readme = read('README.md');
  const guide = read('docs/AGENT_GUIDE.md');
  const decision = read('docs/decisions/10-style-control.md');
  const dev = read('docs/DEVELOPMENT.md');
  const ref = read('docs/STYLE_REFERENCE.md');
  for (const text of [readme, guide, decision, dev, ref]) {
    assert.ok(text.length > 1000);
  }
  for (const preset of ['default', 'default-light', 'dark-glass', 'neon', 'minimal-mono', 'top-annotation']) {
    assert.ok(ref.includes(preset), `STYLE_REFERENCE missing ${preset}`);
    assert.ok(decision.includes(preset), `decision 10 missing ${preset}`);
  }
  for (const cmd of ['style list', 'style get', 'style set', 'style set-batch', 'style reset', 'style preset']) {
    assert.ok(readme.includes(cmd.replace(' ', ' ')) || readme.includes(cmd), `README missing ${cmd}`);
    assert.ok(guide.includes(cmd), `AGENT_GUIDE missing ${cmd}`);
  }
  for (const code of ['STYLE_UNKNOWN_FIELD', 'STYLE_INVALID_PATH', 'STYLE_UNKNOWN_PRESET', 'STYLE_PRESET_SCOPE', 'PROJECT_STYLE_FIELD_NO_EFFECT', 'PROJECT_STYLE_FIELD_LIMITED_SCOPE', 'PROJECT_AUDIO_VIZ_SMOOTHING_SUSPECTED_MS', 'PROJECT_UI_ONLY_FIELD', 'PROJECT_UNKNOWN_STYLE_FIELD', 'PROJECT_FONT_FAMILY_MISSING']) {
    assert.ok(decision.includes(code), `decision 10 missing ${code}`);
    assert.ok(guide.includes(code), `AGENT_GUIDE missing ${code}`);
  }
  for (const phrase of ['141', '7 条', 'snapshot', 'ASS']) {
    assert.ok(decision.includes(phrase), `decision 10 missing ${phrase}`);
  }
  assert.match(readme, /141/);
  assert.match(guide, /141/);
  assert.match(ref, /141 项 \+ Markdown 语法 7 条/);
  assert.match(ref, /目录版本：`1\.0\.0`/);
  assert.match(readme, /pomchat snapshot/);
  assert.match(readme, /export-ass/);
  assert.match(guide, /pomchat snapshot/);
  assert.match(guide, /export-ass/);
  assert.match(ref, /气泡长图 \(ui\.bubbleSnapshot\*\)/);
  assert.equal(/明确排除.*气泡长图/.test(ref), false, 'STYLE_REFERENCE must not still claim snapshot is excluded');
  assert.equal(/明确排除.*气泡长图/.test(decision), false, 'decision 10 must not still claim snapshot is excluded');
});

check('STYLE_REFERENCE field rows and counts match catalog (independent textual spot checks)', () => {
  const ref = fs.readFileSync(path.join(root, 'docs', 'STYLE_REFERENCE.md'), 'utf8');
  for (const field of ['speakers.<id>.style.bubbleShadow', 'speakers.<id>.style.textShadow', 'background.renderStartsAtZero', 'background.slides[i].audioVizBars', 'chatLayout.topFadeHeight', 'fontPresets.<id>.family', 'ui.bubbleSnapshotBackgroundMode', 'ui.bubbleSnapshotExportScale']) {
    assert.ok(ref.includes(`\`${field}\``), `STYLE_REFERENCE missing field row ${field}`);
  }
  assert.ok(ref.includes('`"#ED7E96"`'));
  assert.ok(ref.includes('`48`'));
  assert.ok(ref.includes('`0.04`'));
  assert.ok(ref.includes('`720`'));
  assert.ok(ref.includes('"700"'));
  assert.ok(ref.includes('`**text**`'));
  assert.ok(ref.includes('`![alt](path-or-url)`'));
  // Count table rows in each field section equals the catalog domain counts.
  const expectedCounts = { '角色/说话人': 8, '角色气泡样式 \\(speaker\\.style\\.\\*\\)': 35, '全局布局 \\(chatLayout\\.\\*\\)': 27, '背景基础 \\(background\\.\\*\\)': 7, '背景图层 \\(background\\.slides\\[i\\]\\.\\*\\)': 48, '字体预设 \\(fontPresets\\.<id>\\.\\*\\)': 6, '气泡长图 \\(ui\\.bubbleSnapshot\\*\\)': 10 };
  for (const [titlePattern, count] of Object.entries(expectedCounts)) {
    const re = new RegExp(`## ${titlePattern}\\r?\\n\\r?\\n\\| 路径模板[^\\n]*\\n\\| ---[^\\n]*\\n((?:\\|[^\\n]*\\n)+)`);
    const match = re.exec(ref);
    assert.ok(match, `section not found: ${titlePattern}`);
    const rows = match[1].trim().split(/\r?\n/);
    assert.equal(rows.length, count, `${titlePattern}: rows`);
  }
});

// ---------- summary ----------
fs.writeFileSync(path.join(runDir, 'results.json'), `${JSON.stringify({ metrics, results }, null, 2)}\n`, 'utf8');
const counts = { PASS: 0, FAIL: 0, KNOWN: 0 };
for (const r of results) counts[r.status] += 1;
console.log('\n== Summary ==');
console.log(`PASS ${counts.PASS}, FAIL ${counts.FAIL}, KNOWN ${counts.KNOWN}`);
if (counts.KNOWN) {
  console.log('Known issues reproduced:');
  for (const r of results.filter((x) => x.status === 'KNOWN')) console.log(`  - ${r.id}: ${r.name}`);
}
if (counts.FAIL) {
  console.log('Unexpected failures:');
  for (const r of results.filter((x) => x.status === 'FAIL')) console.log(`  - [${r.section}] ${r.name}: ${firstLines(r.error, 3)}`);
}
console.log('Metrics (ms):', JSON.stringify(metrics));
console.log(`Results: ${path.join(runDir, 'results.json')}`);
process.exitCode = counts.FAIL > 0 ? 1 : 0;
