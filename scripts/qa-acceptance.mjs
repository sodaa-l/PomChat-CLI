#!/usr/bin/env node
// Independent QA acceptance for the agent-facing CLI/Schema surface and README quickstart.
// Run: node scripts/qa-acceptance.mjs
//
// Scope: schema / validate / info / init / still --time|--frame / short render / error envelopes /
// schema-vs-validate consistency. It builds a fresh synthetic project (never copies examples or
// fixtures), synthesizes its own media with system ffmpeg, and uses an isolated cache under
// .tmp/qa/acceptance. It writes only under .tmp/qa/acceptance. Runtime target: well under 2 minutes.
//
// Previously known contract issues (QA-01~04) were fixed by the CLI/Schema colleague; they are
// now normal assertions so any regression fails the suite.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'bin', 'pomchat.mjs');
const qaDir = path.join(root, '.tmp', 'qa', 'acceptance');
const cacheDir = path.join(qaDir, 'cache');
const projectDir = path.join(qaDir, 'project');
const assetsDir = path.join(projectDir, 'assets');
const outDir = path.join(qaDir, 'out');
fs.rmSync(qaDir, { recursive: true, force: true });
for (const dir of [cacheDir, projectDir, assetsDir, outDir]) fs.mkdirSync(dir, { recursive: true });

const results = [];
let sectionName = '';
const metrics = {};

const firstLines = (text, n = 2) => String(text || '').split('\n').slice(0, n).join(' | ');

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
  console.log(`  FAIL  ${name}\n        ${firstLines(message, 6)}`);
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

const known = (id, name, fn) => {
  try {
    fn();
    pass(`${id} ${name}`, 'expected defect no longer reproduces; remove known marker');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    results.push({ section: sectionName, status: 'KNOWN', id, name, error: message });
    console.log(`  KNOWN ${id} ${name}\n        ${firstLines(message, 4)}`);
  }
};

const runCli = (args, { cwd = root, env = {}, timeout = 240000 } = {}) => {
  const started = Date.now();
  const res = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: 'utf8',
    timeout,
    env: { ...process.env, POMCHAT_CACHE_DIR: cacheDir, ...env },
  });
  if (res.error) throw res.error;
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '', durationMs: Date.now() - started, args };
};

const runTool = (command, args) => {
  const res = spawnSync(command, args, { encoding: 'utf8', timeout: 120000 });
  if (res.error) throw new Error(`${command} failed to start: ${res.error.message}`);
  if (res.status !== 0) throw new Error(`${command} exited ${res.status}: ${res.stderr}`);
  return res;
};

const esc = (res) => `pomchat ${res.args.join(' ')} -> exit ${res.status}\nstdout: ${firstLines(res.stdout, 3)}\nstderr: ${firstLines(res.stderr, 2)}`;

const assertExit = (res, expected, label) => {
  assert.equal(res.status, expected, `${label}: expected exit ${expected}, got ${res.status}\n${esc(res)}`);
};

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

const assertIssueShape = (issues, label) => {
  assert.ok(Array.isArray(issues), `${label}: issues must be an array`);
  for (const issue of issues) {
    assert.equal(typeof issue.code, 'string', `${label}: code must be a string`);
    assert.equal(typeof issue.path, 'string', `${label}: path must be a string`);
    assert.equal(typeof issue.message, 'string', `${label}: message must be a string`);
    assert.ok(issue.message.length > 0, `${label}: message must not be empty`);
  }
};

const md5 = (file) => crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex');

const readPngSize = (file) => {
  const buffer = fs.readFileSync(file);
  assert.equal(buffer.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${file}: not a PNG`);
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
};

const probe = (file) => {
  const res = runTool('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  return JSON.parse(res.stdout);
};

// ---------- media + synthetic project ----------
startSection('0. Generate synthetic assets (ffmpeg)');
const voicePath = path.join(assetsDir, 'voice.m4a');
check('ffmpeg synthesizes background PNG, avatar PNG and 2.4s AAC audio', () => {
  runTool('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'gradients=s=320x180:c0=0x1d4ed8:c1=0x0f172a:d=1', '-frames:v', '1', path.join(assetsDir, 'bg.png')]);
  runTool('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0xf59e0b:s=64x64:d=1', '-frames:v', '1', path.join(assetsDir, 'avatar-a.png')]);
  runTool('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2.4,volume=0.3', '-c:a', 'aac', '-b:a', '64k', voicePath]);
  const info = probe(voicePath);
  assert.ok(Math.abs(Number(info.format.duration) - 2.4) < 0.05, `audio duration ${info.format.duration}`);
  return `${fs.statSync(voicePath).size} bytes audio`;
});

const baseProject = () => ({
  projectId: 'qa-acceptance-workflow',
  projectTitle: 'QA Acceptance Workflow',
  fps: 10,
  dimensions: { width: 320, height: 180 },
  chatLayout: {
    paddingTop: 0, paddingBottom: 10, paddingX: 12, paddingLeft: 12, paddingRight: 12,
    bubbleScale: 0.5, bubbleMaxWidthPercent: 66, bubbleLineHeight: 1.2,
    avatarSize: 28, speakerNameSize: 10, timestampSize: 8,
    animationStyle: 'none', animationDuration: 0, maxVisibleBubbles: 2,
    showAvatar: true, showSpeakerName: true, showTimestamp: false,
    interruptionEnabled: false, showMeta: true, compactMode: false, compactSpacing: 6,
    independentTracksEnabled: false, trackCount: 1,
  },
  background: {
    image: 'assets/bg.png', blur: 0, brightness: 1, fit: 'cover', position: 'center',
    slides: [
      {
        id: 'overlay-title', type: 'text', layer: 'overlay', text: 'QA', start: 0, end: 2.4,
        position: 'top', fontSize: 28, textColor: '#f8fafc', textAlign: 'center',
      },
      {
        id: 'audio-bars', type: 'audio-viz', layer: 'overlay', start: 0, end: 2.4,
        position: 'bottom', audioVizMode: 'spectrum', audioVizColorMode: 'gradient',
        audioVizColors: ['#38bdf8', '#818cf8', '#c084fc'], audioVizBars: 24,
        audioVizGain: 2, audioVizSmoothing: 0.05, audioVizWidth: 220,
        audioVizHeight: 36, audioVizAlignment: 'bottom',
      },
    ],
  },
  audioPath: 'assets/voice.m4a',
  assPath: '',
  subtitleFormat: 'ass',
  exportRange: { start: 0, end: 2.4 },
  exportRangeCustomized: false,
  exportQuality: 'fast',
  exportHardware: 'cpu',
  exportFormat: 'mp4',
  exportParallelSegments: false,
  exportConcurrency: 2,
  exportLogEnabled: false,
  fontPresets: {},
  speakers: {
    A: {
      name: 'Ada', avatar: 'assets/avatar-a.png', side: 'left', type: 'speaker', showAvatar: true,
      style: { bgColor: '#2563eb', textColor: '#ffffff', borderRadius: 10, fontSize: 11, paddingX: 8, paddingY: 4, margin: 4 },
    },
    B: {
      name: 'Bob', avatar: '', side: 'right', type: 'speaker', showAvatar: false,
      style: { bgColor: '#f8fafc', textColor: '#0f172a', nameColor: '#e2e8f0', borderRadius: 10, fontSize: 11, paddingX: 8, paddingY: 4, margin: 4 },
    },
    ANNOTATION: {
      name: 'Note', side: 'center', type: 'annotation',
      style: { annotationPosition: 'top', annotationAlign: 'center', annotationTextAlign: 'center', fontSize: 10, paddingX: 8, paddingY: 3, maxWidth: 180 },
    },
  },
  content: [
    { start: 0.1, end: 0.9, speaker: 'A', type: 'text', text: '**QA** workflow start', visible: true, clearBubblesBefore: false },
    { start: 1.2, end: 1.6, speaker: 'ANNOTATION', type: 'text', text: 'note', visible: true, clearBubblesBefore: false },
    { start: 0.9, end: 1.7, speaker: 'B', type: 'text', text: 'Second bubble on the right', visible: true, clearBubblesBefore: false },
    { start: 1.7, end: 2.3, speaker: 'A', type: 'text', text: 'Final **check**', visible: true, clearBubblesBefore: false },
  ],
});

const projectFile = path.join(projectDir, 'qa-demo.pomchat');
fs.writeFileSync(projectFile, `${JSON.stringify(baseProject(), null, 2)}\n`, 'utf8');
let caseCounter = 0;
const writeCase = (name, doc) => {
  const safe = name.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 60);
  const file = path.join(projectDir, `case-${String(caseCounter++).padStart(3, '0')}-${safe}.pomchat`);
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
  return file;
};
const mutated = (fn) => {
  const doc = structuredClone(baseProject());
  fn(doc);
  return doc;
};

// ---------- mini draft 2020-12 evaluator (subset used by the generated schema) ----------
const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

const evaluateSchema = (schema, value) => {
  const errors = [];
  const walk = (node, val, curPath) => {
    if (node === true || node === undefined) return;
    if (node === false) {
      errors.push({ path: curPath, message: 'schema is false' });
      return;
    }
    if (node.$ref) {
      const match = /^#\/\$defs\/(.+)$/.exec(node.$ref);
      if (!match) throw new Error(`non-local $ref cannot be evaluated: ${node.$ref}`);
      walk(schema.$defs[match[1]], val, curPath);
      if (Object.keys(node).length === 1) return;
    }
    const types = Array.isArray(node.type) ? node.type : node.type ? [node.type] : [];
    const jsonType = val === null ? 'null' : Array.isArray(val) ? 'array' : typeof val;
    const typeOk = (want) => {
      if (want === 'integer') return typeof val === 'number' && Number.isInteger(val);
      if (want === 'number') return typeof val === 'number' && Number.isFinite(val);
      if (want === 'object') return val !== null && typeof val === 'object' && !Array.isArray(val);
      return jsonType === want;
    };
    if (types.length && !types.some(typeOk)) {
      errors.push({ path: curPath, message: `type ${jsonType} not in ${types.join('|')}` });
      return;
    }
    if (hasOwn(node, 'const') && val !== node.const) errors.push({ path: curPath, message: `const ${node.const}` });
    if (node.enum && !node.enum.includes(val)) errors.push({ path: curPath, message: `not in enum ${node.enum.join(',')}` });
    if (typeof val === 'string') {
      if (node.minLength !== undefined && val.length < node.minLength) errors.push({ path: curPath, message: `minLength ${node.minLength}` });
      if (node.pattern && !new RegExp(node.pattern).test(val)) errors.push({ path: curPath, message: `pattern ${node.pattern}` });
    }
    if (typeof val === 'number') {
      if (node.minimum !== undefined && val < node.minimum) errors.push({ path: curPath, message: `minimum ${node.minimum}` });
      if (node.maximum !== undefined && val > node.maximum) errors.push({ path: curPath, message: `maximum ${node.maximum}` });
      if (node.exclusiveMinimum !== undefined && !(val > node.exclusiveMinimum)) errors.push({ path: curPath, message: `exclusiveMinimum ${node.exclusiveMinimum}` });
      if (node.exclusiveMaximum !== undefined && !(val < node.exclusiveMaximum)) errors.push({ path: curPath, message: `exclusiveMaximum ${node.exclusiveMaximum}` });
    }
    if (Array.isArray(val)) {
      if (node.minItems !== undefined && val.length < node.minItems) errors.push({ path: curPath, message: `minItems ${node.minItems}` });
      if (node.maxItems !== undefined && val.length > node.maxItems) errors.push({ path: curPath, message: `maxItems ${node.maxItems}` });
      if (node.items) val.forEach((item, i) => walk(node.items, item, `${curPath}[${i}]`));
    }
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      for (const req of node.required || []) {
        if (!hasOwn(val, req)) errors.push({ path: curPath ? `${curPath}.${req}` : req, message: 'required' });
      }
      const props = node.properties || {};
      for (const [key, child] of Object.entries(val)) {
        const p = curPath ? `${curPath}.${key}` : key;
        if (hasOwn(props, key)) walk(props[key], child, p);
        else if (node.additionalProperties === false) errors.push({ path: p, message: 'additionalProperties false' });
        else if (node.additionalProperties && typeof node.additionalProperties === 'object') walk(node.additionalProperties, child, p);
      }
    }
  };
  walk(schema, value, '');
  return errors;
};

const pathCovered = (schemaPath, validatePaths) => validatePaths.some((vp) =>
  vp === schemaPath
  || schemaPath.startsWith(`${vp}.`)
  || schemaPath.startsWith(`${vp}[`)
  || vp.startsWith(`${schemaPath}.`)
  || vp.startsWith(`${schemaPath}[`)
  || (schemaPath === '' && vp === ''));

// ---------- 1. schema ----------
startSection('1. schema');
let plainSchema = null;
check('schema default stdout is a single parseable draft 2020-12 JSON Schema', () => {
  const res = runCli(['schema']);
  metrics.schema = res.durationMs;
  assertExit(res, 0, 'schema');
  const schema = parseSingleJson(res, 'schema');
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.equal(schema.$id, 'urn:pomchat:schema:project:0.2.0');
  assert.equal(schema.type, 'object');
  assert.equal(schema.additionalProperties, true);
  assert.deepEqual(schema.required, ['fps', 'dimensions', 'exportRange', 'speakers', 'content']);
  assert.equal(Object.keys(schema.properties).length, 24);
  assert.equal(Object.keys(schema.$defs).length, 11);
  plainSchema = schema;
  return `${res.durationMs}ms, ${Object.keys(schema.properties).length} properties`;
});

check('schema --json wraps {ok,command,schema} with the same schema and stdout has only one JSON object', () => {
  const { res, json } = runJson(['schema', '--json']);
  metrics.schemaJson = res.durationMs;
  assert.equal(json.ok, true);
  assert.equal(json.command, 'schema');
  assert.deepEqual(json.schema, plainSchema);
  assert.equal(parseSingleJson(runCli(['schema']), 'schema').$id, json.schema.$id);
});

check('schema $ref values are all local, resolve into $defs, and required/limits are present', () => {
  const refs = [];
  const walk = (node) => {
    if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node === 'object') {
      for (const [key, value] of Object.entries(node)) {
        if (key === '$ref') refs.push(value);
        walk(value);
      }
    }
  };
  walk(plainSchema);
  assert.ok(refs.length > 10, `expected many $refs, got ${refs.length}`);
  for (const ref of refs) {
    assert.ok(ref.startsWith('#/$defs/'), `external or non-defs $ref not allowed: ${ref}`);
    assert.ok(hasOwn(plainSchema.$defs, ref.slice('#/$defs/'.length)), `unresolved $ref: ${ref}`);
  }
  assert.equal(plainSchema.properties.fps.exclusiveMinimum, 0);
  assert.equal(plainSchema.properties.dimensions.$ref, '#/$defs/dimensions');
  assert.equal(plainSchema.$defs.dimensions.properties.width.minimum, 16);
  assert.equal(plainSchema.$defs.exportRange.properties.start.minimum, 0);
  assert.equal(plainSchema.$defs.exportRange.properties.end.exclusiveMinimum, 0);
  assert.deepEqual(plainSchema.$defs.contentItem.required, ['start', 'end', 'speaker', 'text']);
  assert.equal(plainSchema.$defs.contentItem.properties.type.const, 'text');
  assert.equal(plainSchema.$defs.speakerStyle.properties.opacity.maximum, 1);
  assert.equal(plainSchema.$defs.chatLayout.properties.bubbleMaxWidthPercent.minimum, 15);
  assert.equal(plainSchema.$defs.chatLayout.properties.bubbleMaxWidthPercent.maximum, 95);
  assert.ok(plainSchema.$defs.slide.properties.audioVizBars.minimum >= 8);
  assert.equal(plainSchema.$defs.fontPreset.required.includes('filePath'), true);
  assert.ok(plainSchema.properties.ui.properties.fontPresets.$ref === '#/$defs/fontPresetMap');
  return `${refs.length} local refs`;
});

check('schema --out writes nested file with trailing newline; --json + --out emits JSON envelope and same file', () => {
  const out1 = path.join(outDir, 'nested', 'pomchat.schema.json');
  const res1 = runCli(['schema', '--out', out1]);
  assertExit(res1, 0, 'schema --out');
  assert.match(res1.stdout, /Wrote project schema/);
  const raw = fs.readFileSync(out1, 'utf8');
  assert.ok(raw.endsWith('\n'), 'schema file should end with newline');
  assert.deepEqual(JSON.parse(raw), plainSchema);
  const out2 = path.join(outDir, 'nested', 'pomchat2.schema.json');
  const { json } = runJson(['schema', '--out', out2, '--json']);
  assert.equal(json.ok, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(out2, 'utf8')), plainSchema);
});

check('schema --out to an existing directory fails with CLI_OUTPUT_WRITE_FAILED (exit 1, JSON envelope)', () => {
  const { json } = runJson(['schema', '--out', outDir, '--json'], 1);
  assert.equal(json.ok, false);
  assert.equal(json.command, 'schema');
  assert.equal(json.error.code, 'CLI_OUTPUT_WRITE_FAILED');
  assert.ok(json.error.message.length > 0);
});

// ---------- 2. validate / info on the new synthetic project ----------
startSection('2. validate + info (new synthetic project)');
check('validate accepts the freshly written project with accurate summary', () => {
  const { res, json } = runJson(['validate', projectFile, '--json']);
  metrics.validate = res.durationMs;
  assert.equal(json.ok, true);
  assert.equal(json.command, 'validate');
  assert.equal(json.project, projectFile);
  assert.equal(json.valid, true);
  assert.deepEqual(json.errors, []);
  assert.deepEqual(json.warnings, []);
  assert.deepEqual(json.summary, {
    errorCount: 0, warningCount: 0, contentCount: 4, speakerCount: 3, slideCount: 2,
    layers: { total: 2, image: 0, text: 1, audioViz: 1 }, durationInFrames: 24, durationSeconds: 2.4,
  });
  assert.equal(evaluateSchema(plainSchema, baseProject()).length, 0, 'project accepted by validate must satisfy schema');
  const human = runCli(['validate', projectFile]);
  assertExit(human, 0, 'validate human');
  assert.match(human.stdout, /Validation: OK \(0 errors, 0 warnings\)/);
  assert.match(human.stdout, /24 frames \(2\.4s\)/);
  return `${res.durationMs}ms`;
});

check('info reports the same shape/values as validate and does not start rendering', () => {
  const { res, json } = runJson(['info', projectFile, '--json']);
  metrics.info = res.durationMs;
  assert.equal(json.ok, true);
  assert.equal(json.command, 'info');
  assert.equal(json.project, projectFile);
  assert.equal(json.projectId, 'qa-acceptance-workflow');
  assert.equal(json.title, 'QA Acceptance Workflow');
  assert.equal(json.fps, 10);
  assert.equal(json.width, 320);
  assert.equal(json.height, 180);
  assert.deepEqual(json.dimensions, { width: 320, height: 180 });
  assert.deepEqual(json.exportRange, { start: 0, end: 2.4 });
  assert.equal(json.durationInFrames, 24);
  assert.equal(json.durationSeconds, 2.4);
  assert.equal(json.contentCount, 4);
  assert.equal(json.speakers.count, 3);
  assert.deepEqual(json.speakers.list.map((s) => [s.id, s.name, s.type]), [
    ['A', 'Ada', 'speaker'], ['B', 'Bob', 'speaker'], ['ANNOTATION', 'Note', 'annotation'],
  ]);
  assert.deepEqual(json.layers, { total: 2, image: 0, text: 1, audioViz: 1 });
  assert.deepEqual(json.background, { type: 'image', image: 'assets/bg.png', slideCount: 2 });
  assert.equal(json.hasAudio, true);
  assert.equal(json.audioPath, 'assets/voice.m4a');
  assert.equal(json.hasAudioViz, true);
  assert.equal(json.subtitleFormat, 'ass');
  assert.deepEqual(json.export, {
    format: 'mp4', quality: 'fast', hardware: 'cpu', rangeCustomized: false,
    parallelSegments: false, concurrency: 2, logEnabled: false,
  });
  assert.equal(json.valid, true);
  assert.deepEqual(json.errors, []);
  assert.deepEqual(json.warnings, []);
  const human = runCli(['info', projectFile]);
  assertExit(human, 0, 'info human');
  for (const pattern of [/Title: QA Acceptance Workflow/, /320x180 @ 10 fps/, /Audio: assets\/voice\.m4a/, /Export: mp4 \/ fast \/ cpu/]) {
    assert.match(human.stdout, pattern);
  }
  assert.equal(human.stderr, '');
  return `${res.durationMs}ms`;
});

// ---------- 3. still --time / --frame + md5 alignment ----------
startSection('3. still --time / --frame (real renders, 320x180)');
const stillTime = path.join(outDir, 'still-time-0.8.png');
const stillFrame8 = path.join(outDir, 'still-frame-8.png');
const stillFrame12 = path.join(outDir, 'still-frame-12.png');
const stillRangeFrame5 = path.join(outDir, 'still-range-frame5.png');
const stillRangeTime05 = path.join(outDir, 'still-range-time05.png');
let stillTimeJson = null;
let stillFrame8Json = null;
check('still --time 0.8 renders frame 8 with matching JSON and real PNG dimensions', () => {
  const { res, json } = runJson(['still', projectFile, '-o', stillTime, '--time', '0.8', '--json']);
  metrics.stillTime = res.durationMs;
  stillTimeJson = json;
  for (const key of ['command', 'ok', 'project', 'success', 'outputPath', 'width', 'height', 'fps', 'frame', 'durationInFrames', 'requestedTimeSeconds', 'compositionTimeSeconds', 'elapsedMs', 'browserGl', 'message', 'warnings']) {
    assert.ok(hasOwn(json, key), `still JSON missing ${key}`);
  }
  assert.equal(json.command, 'still');
  assert.equal(json.ok, true);
  assert.equal(json.success, true);
  assert.equal(json.project, projectFile);
  assert.equal(json.outputPath, stillTime);
  assert.equal(json.width, 320);
  assert.equal(json.height, 180);
  assert.equal(json.fps, 10);
  assert.equal(json.frame, 8);
  assert.equal(json.durationInFrames, 24);
  assert.equal(json.requestedTimeSeconds, 0.8);
  assert.equal(json.compositionTimeSeconds, 0.8);
  assert.ok(json.elapsedMs > 0);
  assert.equal(typeof json.browserGl, 'string');
  assert.deepEqual(json.warnings, []);
  assert.equal(hasOwn(json, 'requestedFrame'), false);
  assert.ok(fs.existsSync(stillTime));
  assert.deepEqual(readPngSize(stillTime), { width: 320, height: 180 });
  return `${res.durationMs}ms`;
});

check('still --frame 8 is pixel-identical to --time 0.8 and carries requestedFrame', () => {
  const { res, json } = runJson(['still', projectFile, '-o', stillFrame8, '--frame', '8', '--json']);
  metrics.stillFrame = res.durationMs;
  stillFrame8Json = json;
  assert.equal(json.frame, 8);
  assert.equal(json.requestedFrame, 8);
  assert.equal(json.requestedTimeSeconds, 0.8);
  assert.equal(json.compositionTimeSeconds, 0.8);
  assert.equal(json.width, 320);
  assert.equal(json.height, 180);
  assert.equal(json.durationInFrames, 24);
  assert.deepEqual(readPngSize(stillFrame8), { width: 320, height: 180 });
  assert.equal(md5(stillFrame8), md5(stillTime), '--frame 8 and --time 0.8 must produce the same frame');
  return `${res.durationMs}ms`;
});

check('still --frame 12 differs from frame 8 (content actually changes over time)', () => {
  const { res, json } = runJson(['still', projectFile, '-o', stillFrame12, '--frame', '12', '--json']);
  metrics.stillFrame12 = res.durationMs;
  assert.equal(json.requestedFrame, 12);
  assert.equal(json.frame, 12);
  assert.equal(json.compositionTimeSeconds, 1.2);
  assert.notEqual(md5(stillFrame12), md5(stillFrame8));
  assert.deepEqual(readPngSize(stillFrame12), { width: 320, height: 180 });
  return `${res.durationMs}ms`;
});

check('still --range 0.5-1.5 aligns --frame 5 with --time 0.5 and reports composition time 1.0s', () => {
  const a = runJson(['still', projectFile, '-o', stillRangeFrame5, '--range', '0.5-1.5', '--frame', '5', '--json']);
  const b = runJson(['still', projectFile, '-o', stillRangeTime05, '--range', '0.5-1.5', '--time', '0.5', '--json']);
  metrics.stillRange = a.res.durationMs + b.res.durationMs;
  for (const { json } of [a, b]) {
    assert.equal(json.frame, 5);
    assert.equal(json.requestedTimeSeconds, 0.5);
    assert.equal(json.compositionTimeSeconds, 1);
    assert.equal(json.durationInFrames, 10);
    assert.equal(json.fps, 10);
  }
  assert.equal(a.json.requestedFrame, 5);
  assert.equal(hasOwn(b.json, 'requestedFrame'), false);
  assert.equal(md5(stillRangeFrame5), md5(stillRangeTime05));
  return `${metrics.stillRange}ms`;
});

// ---------- 4. short render + ffprobe verification ----------
startSection('4. render short clip + verify with ffprobe');
const clipPath = path.join(outDir, 'clip.mp4');
check('render 320x180/10fps/2.4s with audio succeeds; JSON matches ffprobe and file size', () => {
  const { res, json } = runJson(['render', projectFile, '-o', clipPath, '--quality', 'fast', '--hardware', 'cpu', '--concurrency', '2', '--json']);
  metrics.render = res.durationMs;
  assert.equal(json.command, 'render');
  assert.equal(json.ok, true);
  assert.equal(json.success, true);
  assert.equal(json.project, projectFile);
  assert.equal(json.outputPath, clipPath);
  assert.ok(json.elapsedMs > 0);
  assert.ok(json.realTimeFactor > 0);
  assert.equal(typeof json.message, 'string');
  assert.deepEqual(json.warnings, []);
  const diag = json.renderDiagnostics;
  assert.equal(diag.requestedHardware, 'cpu');
  assert.equal(diag.codec, 'h264');
  assert.equal(diag.exportFormat, 'mp4');
  assert.deepEqual(diag.dimensions, { width: 320, height: 180 });
  assert.equal(diag.fps, 10);
  assert.equal(diag.renderConcurrency, 2);
  assert.equal(diag.audioSource, 'local');
  assert.equal(diag.audioPipeline, 'ffmpeg-postmux');
  assert.equal(diag.audioMuxMode, 'copy');
  assert.ok(Array.isArray(diag.outputMedia.streams));
  const videoJson = diag.outputMedia.streams.find((s) => s.codecType === 'video');
  const audioJson = diag.outputMedia.streams.find((s) => s.codecType === 'audio');
  assert.equal(videoJson.codecName, 'h264');
  assert.equal(audioJson.codecName, 'aac');

  const info = probe(clipPath);
  const video = info.streams.find((s) => s.codec_type === 'video');
  const audio = info.streams.find((s) => s.codec_type === 'audio');
  assert.ok(video && audio, 'ffprobe must find video and audio streams');
  assert.equal(video.codec_name, 'h264');
  assert.equal(Number(video.width), 320);
  assert.equal(Number(video.height), 180);
  assert.equal(video.avg_frame_rate, '10/1');
  assert.equal(video.nb_frames, '24');
  assert.match(video.pix_fmt, /^yuv/);
  assert.equal(audio.codec_name, 'aac');
  assert.ok(Number(audio.sample_rate) > 0);
  const duration = Number(info.format.duration);
  assert.ok(duration >= 2.35 && duration <= 2.46, `unexpected container duration ${duration}`);
  assert.ok(Math.abs(duration - diag.outputMedia.durationSeconds) < 0.01, `JSON outputMedia.durationSeconds ${diag.outputMedia.durationSeconds} vs ffprobe ${duration}`);
  assert.equal(Number(info.format.size), fs.statSync(clipPath).size, 'ffprobe size must equal actual file size');
  return `${res.durationMs}ms, ${fs.statSync(clipPath).size} bytes`;
});

check('rendered clip changes over time (first vs mid frame md5 differ)', () => {
  const f1 = path.join(outDir, 'mp4-frame-2.png');
  const f2 = path.join(outDir, 'mp4-frame-12.png');
  runTool('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', clipPath, '-vf', 'select=eq(n\\,2)', '-frames:v', '1', f1]);
  runTool('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', clipPath, '-vf', 'select=eq(n\\,12)', '-frames:v', '1', f2]);
  assert.equal(md5(f1).length, 32);
  assert.notEqual(md5(f1), md5(f2));
});

// ---------- 5. validate negative/boundary matrix ----------
startSection('5. validate negative/boundary cases');
const validateDoc = (name, doc, expectedExit = 1) => {
  const file = writeCase(name, doc);
  const { res, json } = runJson(['validate', file, '--json'], expectedExit);
  assert.equal(json.command, 'validate');
  assert.equal(json.project, file);
  assertIssueShape(json.errors, name);
  assertIssueShape(json.warnings, name);
  assert.equal(json.summary.errorCount, json.errors.length);
  assert.equal(json.summary.warningCount, json.warnings.length);
  assert.equal(json.valid, json.errors.length === 0);
  assert.equal(json.ok, json.valid);
  return { file, res, json };
};
const findIssue = (issues, code, issuePath) => {
  const issue = issues.find((item) => item.code === code && (issuePath === undefined || item.path === issuePath));
  assert.ok(issue, `expected ${code} at ${issuePath}, got ${JSON.stringify(issues.map((i) => `${i.code}@${i.path}`))}`);
  return issue;
};

check('missing required fields and wrong field types are all collected in one pass', () => {
  const doc = mutated((d) => {
    delete d.fps; delete d.dimensions.width; delete d.dimensions.height;
    delete d.exportRange; delete d.speakers; delete d.content;
    d.projectTitle = 42;
  });
  const { json } = validateDoc('missing-fields', doc);
  assert.equal(json.errors.length >= 7, true);
  for (const p of ['fps', 'dimensions.width', 'dimensions.height', 'exportRange', 'speakers', 'content']) {
    findIssue(json.errors, 'PROJECT_MISSING_FIELD', p);
  }
  findIssue(json.errors, 'PROJECT_INVALID_TYPE', 'projectTitle');
  const itemDoc = mutated((d) => { d.content = [{ type: 'text' }]; });
  const item = validateDoc('missing-item-fields', itemDoc).json;
  for (const p of ['content[0].start', 'content[0].end', 'content[0].speaker', 'content[0].text']) {
    findIssue(item.errors, 'PROJECT_MISSING_FIELD', p);
  }
});

check('type/enum/range errors carry agent-actionable messages (expected type/allowed values/bounds)', () => {
  const doc = mutated((d) => {
    d.fps = '10';
    d.dimensions.width = '320';
    d.exportFormat = 'gif';
    d.background.blur = -1;
    d.chatLayout.bubbleMaxWidthPercent = 10;
    d.speakers.A.side = 'up';
    d.speakers.A.style.opacity = 2;
    d.content[0].visible = 'yes';
  });
  const { json } = validateDoc('bad-types', doc);
  const fps = findIssue(json.errors, 'PROJECT_INVALID_TYPE', 'fps');
  assert.match(fps.message, /number/i);
  findIssue(json.errors, 'PROJECT_INVALID_TYPE', 'dimensions.width');
  const format = findIssue(json.errors, 'PROJECT_INVALID_VALUE', 'exportFormat');
  assert.match(format.message, /mp4/);
  assert.match(format.message, /webm-alpha/);
  findIssue(json.errors, 'PROJECT_INVALID_VALUE', 'background.blur');
  const width = findIssue(json.errors, 'PROJECT_INVALID_VALUE', 'chatLayout.bubbleMaxWidthPercent');
  assert.match(width.message, /15/);
  assert.match(width.message, /95/);
  findIssue(json.errors, 'PROJECT_INVALID_VALUE', 'speakers.A.side');
  const opacity = findIssue(json.errors, 'PROJECT_INVALID_VALUE', 'speakers.A.style.opacity');
  assert.match(opacity.message, /0/);
  assert.match(opacity.message, /1/);
  findIssue(json.errors, 'PROJECT_INVALID_TYPE', 'content[0].visible');
});

check('inverted exportRange/content/slide times are all reported as PROJECT_INVALID_RANGE', () => {
  const doc = mutated((d) => {
    d.exportRange = { start: 2, end: 1 };
    d.content[0].start = 2; d.content[0].end = 1;
    d.background.slides[0].start = 2; d.background.slides[0].end = 1;
  });
  const { json } = validateDoc('inverted-times', doc);
  const ranges = json.errors.filter((e) => e.code === 'PROJECT_INVALID_RANGE');
  assert.deepEqual(ranges.map((e) => e.path).sort(), ['background.slides[0].end', 'content[0].end', 'exportRange'].sort());
  assert.match(ranges.find((e) => e.path === 'exportRange').message, /greater than/i);
});

check('unknown speaker is an error; implicit ANNOTATION is accepted when a non-annotation speaker exists', () => {
  const unknown = mutated((d) => { d.content[0].speaker = 'GHOST'; });
  const { json } = validateDoc('unknown-speaker', unknown);
  assert.equal(json.errors.length, 1);
  const issue = findIssue(json.errors, 'PROJECT_UNKNOWN_SPEAKER', 'content[0].speaker');
  assert.match(issue.message, /Unknown speaker/i);

  const implicit = mutated((d) => { delete d.speakers.ANNOTATION; });
  const ok = validateDoc('implicit-annotation', implicit, 0);
  assert.equal(ok.json.errors.length, 0);
  assert.equal(ok.json.valid, true);
});

check('missing local audio is an error while missing avatar is only a warning (and both collect together)', () => {
  const missingAudio = mutated((d) => { d.audioPath = 'assets/missing-voice.m4a'; });
  const audio = validateDoc('missing-audio', missingAudio);
  assert.equal(audio.json.errors.length, 1);
  findIssue(audio.json.errors, 'PROJECT_MISSING_AUDIO', 'audioPath');
  assert.equal(audio.json.warnings.length, 0);

  const missingAvatar = mutated((d) => { d.speakers.A.avatar = 'assets/missing-avatar.png'; });
  const avatar = validateDoc('missing-avatar', missingAvatar, 0);
  assert.equal(avatar.json.valid, true);
  assert.equal(avatar.json.errors.length, 0);
  assert.equal(avatar.json.warnings.length, 1);
  findIssue(avatar.json.warnings, 'PROJECT_MISSING_ASSET', 'speakers.A.avatar');

  const bothDoc = mutated((d) => {
    d.audioPath = 'assets/missing-voice.m4a';
    d.speakers.A.avatar = 'assets/missing-avatar.png';
  });
  const both = validateDoc('missing-audio-and-avatar', bothDoc);
  findIssue(both.json.errors, 'PROJECT_MISSING_AUDIO', 'audioPath');
  findIssue(both.json.warnings, 'PROJECT_MISSING_ASSET', 'speakers.A.avatar');
});

check('exportRange anomalies produce expected codes/paths', () => {
  const cases = [
    ['range-start-neg', (d) => { d.exportRange = { start: -1, end: 2 }; }, 'PROJECT_INVALID_VALUE', 'exportRange.start'],
    ['range-end-type', (d) => { d.exportRange = { start: 0, end: '2' }; }, 'PROJECT_INVALID_TYPE', 'exportRange.end'],
    ['range-end-missing', (d) => { d.exportRange = { start: 0 }; }, 'PROJECT_MISSING_FIELD', 'exportRange.end'],
    ['range-not-object', (d) => { d.exportRange = '0-2'; }, 'PROJECT_INVALID_TYPE', 'exportRange'],
    ['range-inverted', (d) => { d.exportRange = { start: 2, end: 1 }; }, 'PROJECT_INVALID_RANGE', 'exportRange'],
    ['range-equal', (d) => { d.exportRange = { start: 2, end: 2 }; }, 'PROJECT_INVALID_RANGE', 'exportRange'],
  ];
  for (const [name, fn, code, issuePath] of cases) {
    const { json } = validateDoc(name, mutated(fn));
    findIssue(json.errors, code, issuePath);
  }
});

check('empty content (and empty speakers with empty content) is valid per schema/docs', () => {
  const empty = validateDoc('empty-content', mutated((d) => { d.content = []; }), 0);
  assert.equal(empty.json.valid, true);
  assert.equal(empty.json.errors.length, 0);
  assert.equal(empty.json.summary.contentCount, 0);
  assert.equal(empty.json.summary.durationInFrames, 24);
  const emptyBoth = validateDoc('empty-speakers-content', mutated((d) => { d.speakers = {}; d.content = []; }), 0);
  assert.equal(emptyBoth.json.valid, true);
  assert.equal(emptyBoth.json.summary.speakerCount, 0);
  assert.equal(evaluateSchema(plainSchema, mutated((d) => { d.content = []; })).length, 0);
  assert.equal(evaluateSchema(plainSchema, mutated((d) => { d.speakers = {}; d.content = []; })).length, 0);
});

check('audio-viz layer without audioPath warns PROJECT_AUDIO_VIZ_NO_AUDIO and still exits 0', () => {
  const { json } = validateDoc('audio-viz-no-audio', mutated((d) => { d.audioPath = ''; }), 0);
  assert.equal(json.valid, true);
  assert.equal(json.errors.length, 0);
  const warning = findIssue(json.warnings, 'PROJECT_AUDIO_VIZ_NO_AUDIO');
  assert.match(warning.message, /audio/i);
});

check('missing background/slide/font assets are warnings (valid=true, exit 0); bad font style is error', () => {
  const missing = mutated((d) => {
    d.background.image = 'assets/no-bg.png';
    d.background.slides[0] = { ...d.background.slides[0], type: 'image', image: 'assets/no-slide.png' };
    d.fontPresets = { f1: { filePath: 'assets/no-font.ttf' } };
    d.ui = { fontPresets: { f2: { filePath: 'assets/no-ui-font.ttf' } } };
  });
  const { json } = validateDoc('missing-assets', missing, 0);
  assert.equal(json.valid, true);
  assert.deepEqual(json.warnings.map((w) => w.path).sort(), [
    'background.image', 'background.slides[0].image', 'fontPresets.f1.filePath', 'ui.fontPresets.f2.filePath',
  ].sort());
  assert.ok(json.warnings.every((w) => w.code === 'PROJECT_MISSING_ASSET'));

  const badFont = mutated((d) => { d.fontPresets = { f1: { filePath: 'assets/no-font.ttf', style: 'oblique' } }; });
  const bad = validateDoc('bad-font-style', badFont);
  findIssue(bad.json.errors, 'PROJECT_INVALID_VALUE', 'fontPresets.f1.style');
  findIssue(bad.json.warnings, 'PROJECT_MISSING_ASSET', 'fontPresets.f1.filePath');
});

check('unreadable/invalid JSON/non-object project returns validate report shape; info uses error envelope', () => {
  const missingFile = path.join(outDir, 'does-not-exist.pomchat');
  const missing = runJson(['validate', missingFile, '--json'], 1).json;
  assert.equal(missing.ok, false);
  assert.equal(missing.command, 'validate');
  assert.equal(missing.valid, false);
  assert.equal(missing.errors.length, 1);
  assert.equal(missing.errors[0].code, 'PROJECT_NOT_FOUND');
  assert.equal(missing.errors[0].path, '');

  const badJsonFile = path.join(outDir, 'bad.json.pomchat');
  fs.writeFileSync(badJsonFile, '{ not json', 'utf8');
  const badJson = runJson(['validate', badJsonFile, '--json'], 1).json;
  assert.equal(badJson.errors[0].code, 'PROJECT_INVALID_JSON');
  const humanBad = runCli(['validate', badJsonFile]);
  assertExit(humanBad, 1, 'validate invalid json human');
  assert.match(humanBad.stdout, /Validation: FAILED/);
  assert.match(humanBad.stdout, /Error \[PROJECT_INVALID_JSON\]/);

  const arrayFile = path.join(outDir, 'array.pomchat');
  fs.writeFileSync(arrayFile, '[1,2,3]', 'utf8');
  const array = runJson(['validate', arrayFile, '--json'], 1).json;
  assert.equal(array.errors[0].code, 'PROJECT_INVALID_SHAPE');

  const infoBad = runJson(['info', badJsonFile, '--json'], 1);
  assert.equal(infoBad.json.ok, false);
  assert.equal(infoBad.json.command, 'info');
  assert.equal(infoBad.json.error.code, 'PROJECT_INVALID_JSON');
  const infoArray = runJson(['info', arrayFile, '--json'], 1);
  assert.equal(infoArray.json.error.code, 'PROJECT_INVALID_SHAPE');
});

check('info returns defaults and valid:false with exit 0 for field-level invalid project', () => {
  const file = writeCase('info-invalid-fields', mutated((d) => {
    d.fps = 'fast'; d.dimensions = null; d.exportFormat = 'gif'; d.exportQuality = 'ultra'; d.exportHardware = 'metal';
  }));
  const res = runCli(['info', file, '--json']);
  assertExit(res, 0, 'info field-invalid');
  const json = parseSingleJson(res, 'info field-invalid');
  assert.equal(json.ok, true);
  assert.equal(json.valid, false);
  assert.ok(json.errors.length >= 3);
  assert.equal(json.fps, 60);
  assert.equal(json.width, 1920);
  assert.equal(json.height, 1080);
  assert.equal(json.export.format, 'mp4');
  assert.equal(json.export.quality, 'balance');
  assert.equal(json.export.hardware, 'auto');
});

check('human-readable validate output prints warnings and exits 0 without polluting stderr', () => {
  const file = writeCase('human-warning', mutated((d) => { d.speakers.A.avatar = 'assets/no-avatar.png'; }));
  const res = runCli(['validate', file]);
  assertExit(res, 0, 'validate human warning');
  assert.match(res.stdout, /Validation: OK \(0 errors, 1 warning\)/);
  assert.match(res.stdout, /Warning \[PROJECT_MISSING_ASSET\] speakers\.A\.avatar:/);
  assert.equal(res.stderr, '');
});

// ---------- 6. schema <-> validate consistency probes ----------
startSection('6. schema <-> validate consistency probes');
const invalidProbes = [
  ['fps-string', (d) => { d.fps = '10'; }],
  ['fps-zero', (d) => { d.fps = 0; }],
  ['fps-negative', (d) => { d.fps = -5; }],
  ['dimensions-width-15', (d) => { d.dimensions.width = 15; }],
  ['dimensions-width-fraction', (d) => { d.dimensions.width = 16.5; }],
  ['dimensions-missing-height', (d) => { delete d.dimensions.height; }],
  ['range-start-string', (d) => { d.exportRange.start = '0'; }],
  ['range-end-zero', (d) => { d.exportRange.end = 0; }],
  ['export-format-bad', (d) => { d.exportFormat = 'gif'; }],
  ['export-quality-bad', (d) => { d.exportQuality = 'ultra'; }],
  ['export-hardware-bad', (d) => { d.exportHardware = 'metal'; }],
  ['export-concurrency-0', (d) => { d.exportConcurrency = 0; }],
  ['export-concurrency-fraction', (d) => { d.exportConcurrency = 1.5; }],
  ['export-parallel-string', (d) => { d.exportParallelSegments = 'yes'; }],
  ['transparent-background-string', (d) => { d.transparentBackground = 'yes'; }],
  ['background-blur-negative', (d) => { d.background.blur = -1; }],
  ['background-brightness-negative', (d) => { d.background.brightness = -0.5; }],
  ['background-fit-bad', (d) => { d.background.fit = 'stretch'; }],
  ['background-position-bad', (d) => { d.background.position = 'middle'; }],
  ['background-slides-not-array', (d) => { d.background.slides = {}; }],
  ['slide-opacity-1.1', (d) => { d.background.slides[0].opacity = 1.1; }],
  ['slide-audio-bars-7', (d) => { d.background.slides[1].audioVizBars = 7; }],
  ['slide-audio-bars-97', (d) => { d.background.slides[1].audioVizBars = 97; }],
  ['slide-audio-gain-0.4', (d) => { d.background.slides[1].audioVizGain = 0.4; }],
  ['slide-audio-colors-1', (d) => { d.background.slides[1].audioVizColors = ['#ffffff']; }],
  ['slide-audio-colors-6', (d) => { d.background.slides[1].audioVizColors = ['#1', '#2', '#3', '#4', '#5', '#6'].map((c) => `#${c[1] ? c[1].repeat(6).slice(0, 6) : 'ffffff'}`); }],
  ['slide-bad-color', (d) => { d.background.slides[0].textColor = '#12345'; }],
  ['slide-font-size-0', (d) => { d.background.slides[0].fontSize = 0; }],
  ['layout-bubble-max-width-14', (d) => { d.chatLayout.bubbleMaxWidthPercent = 14; }],
  ['layout-max-visible-2.5', (d) => { d.chatLayout.maxVisibleBubbles = 2.5; }],
  ['layout-timestamp-color-bad', (d) => { d.chatLayout.timestampColor = '#12345'; }],
  ['layout-animation-bad', (d) => { d.chatLayout.animationStyle = 'spin'; }],
  ['speaker-side-bad', (d) => { d.speakers.A.side = 'up'; }],
  ['speaker-style-opacity-2', (d) => { d.speakers.A.style.opacity = 2; }],
  ['speaker-style-bgcolor-bad', (d) => { d.speakers.A.style.bgColor = 'not-a-color'; }],
  ['speaker-style-track-index-0', (d) => { d.speakers.A.style.trackIndex = 0; }],
  ['content-text-number', (d) => { d.content[0].text = 123; }],
  ['content-type-image', (d) => { d.content[0].type = 'image'; }],
  ['content-visible-string', (d) => { d.content[0].visible = 'yes'; }],
  ['content-speaker-empty', (d) => { d.content[0].speaker = ''; }],
  ['font-presets-not-object', (d) => { d.fontPresets = []; }],
  ['font-preset-missing-file', (d) => { d.fontPresets = { f1: {} }; }],
  ['font-preset-bad-style', (d) => { d.fontPresets = { f1: { filePath: 'assets/avatar-a.png', style: 'oblique' } }; }],
  ['ui-not-object', (d) => { d.ui = []; }],
  ['ui-font-presets-not-object', (d) => { d.ui = { fontPresets: [] }; }],
];
check(`schema rejects ${invalidProbes.length} sampled invalid values and validate flags every same field path`, () => {
  let index = 0;
  for (const [name, fn] of invalidProbes) {
    const doc = mutated(fn);
    const schemaErrors = evaluateSchema(plainSchema, doc);
    assert.ok(schemaErrors.length > 0, `${name}: schema unexpectedly accepted value`);
    const file = writeCase(`probe-${name}`, doc);
    const res = runCli(['validate', file, '--json']);
    assertExit(res, 1, `probe ${name}`);
    const json = parseSingleJson(res, `probe ${name}`);
    assert.equal(json.valid, false, `${name}: validate accepted a schema-invalid project`);
    assert.ok(json.errors.length > 0, `${name}: no validate errors`);
    const validatePaths = json.errors.map((e) => e.path);
    for (const err of schemaErrors) {
      assert.ok(pathCovered(err.path, validatePaths), `${name}: schema error path "${err.path}" not covered by validate paths ${JSON.stringify(validatePaths)}`);
    }
    index += 1;
  }
  return `${index} probes`;
});

const validProbes = [
  ['fps-float-positive', (d) => { d.fps = 0.5; }],
  ['dimensions-16', (d) => { d.dimensions = { width: 16, height: 16 }; }],
  ['range-end-fraction', (d) => { d.exportRange = { start: 0, end: 0.01 }; }],
  ['concurrency-null', (d) => { d.exportConcurrency = null; }],
  ['concurrency-int', (d) => { d.exportConcurrency = 3; }],
  ['export-webm-alpha', (d) => { d.exportFormat = 'webm-alpha'; }],
  ['background-squares', (d) => { d.background.slides[1].audioVizBars = 8; d.background.slides[1].audioVizGain = 0.5; d.background.slides[1].audioVizSmoothing = 0; }],
  ['background-max-bounds', (d) => { d.background.slides[1].audioVizBars = 96; d.background.slides[1].audioVizGain = 12; d.background.slides[1].audioVizSmoothing = 0.18; d.background.slides[1].audioVizColors = ['#ffffff', '#000000', '#111111', '#222222', '#333333']; }],
  ['layout-bounds', (d) => { d.chatLayout.bubbleMaxWidthPercent = 15; d.chatLayout.maxVisibleBubbles = 1; d.chatLayout.trackCount = 1; }],
  ['layout-bounds-high', (d) => { d.chatLayout.bubbleMaxWidthPercent = 95; }],
  ['speaker-style-bounds', (d) => { d.speakers.A.style.opacity = 1; d.speakers.A.style.borderOpacity = 0; d.speakers.A.style.trackIndex = 1; d.speakers.A.style.scale = 1; }],
  ['slide-bounds', (d) => { d.background.slides[0].opacity = 1; d.background.slides[0].scale = 1; d.background.slides[0].rotation = 0; }],
  ['unknown-extra-fields', (d) => { d.customFutureField = { anything: [1, 2, 3] }; d.ui = { someUiState: true, fontPresets: {} }; }],
  ['implicit-annotation', (d) => { delete d.speakers.ANNOTATION; }],
];
check(`schema and validate both accept ${validProbes.length} sampled valid/boundary values`, () => {
  for (const [name, fn] of validProbes) {
    const doc = mutated(fn);
    const schemaErrors = evaluateSchema(plainSchema, doc);
    assert.deepEqual(schemaErrors, [], `${name}: schema rejected valid boundary value: ${JSON.stringify(schemaErrors)}`);
    const file = writeCase(`valid-${name}`, doc);
    const res = runCli(['validate', file, '--json']);
    assertExit(res, 0, `valid probe ${name}`);
    const json = parseSingleJson(res, `valid probe ${name}`);
    assert.equal(json.valid, true, `${name}: validate rejected documented-valid project: ${JSON.stringify(json.errors)}`);
  }
});

check('schema-only validation cannot express cross-field checks; validate reports them (documented difference)', () => {
  const inverted = mutated((d) => { d.exportRange = { start: 2, end: 1 }; });
  assert.equal(evaluateSchema(plainSchema, inverted).length, 0);
  const file = writeCase('range-check', inverted);
  const res = runCli(['validate', file, '--json']);
  assertExit(res, 1, 'range-check');
  findIssue(parseSingleJson(res, 'range-check').errors, 'PROJECT_INVALID_RANGE', 'exportRange');
  const unknown = mutated((d) => { d.content[0].speaker = 'GHOST'; });
  assert.equal(evaluateSchema(plainSchema, unknown).length, 0);
  const file2 = writeCase('speaker-check', unknown);
  const res2 = runCli(['validate', file2, '--json']);
  assertExit(res2, 1, 'speaker-check');
  findIssue(parseSingleJson(res2, 'speaker-check').errors, 'PROJECT_UNKNOWN_SPEAKER', 'content[0].speaker');
});

// ---------- 7. init ----------
startSection('7. init');
check('init default target in cwd creates ./pomchat-project/project.pomchat; generated project validates and satisfies schema', () => {
  const cwd = path.join(qaDir, 'init-default-cwd');
  fs.mkdirSync(cwd, { recursive: true });
  const { res, json } = runJson(['init', '--json'], 0, { cwd });
  const expected = path.join(cwd, 'pomchat-project', 'project.pomchat');
  assert.equal(json.ok, true);
  assert.equal(json.command, 'init');
  assert.equal(json.project, expected);
  assert.equal(json.title, 'pomchat-project');
  assert.equal(json.valid, true);
  assert.deepEqual(json.errors, []);
  assert.deepEqual(json.warnings, []);
  assert.equal(json.audio, null);
  assert.deepEqual(json.created, [expected]);
  assert.ok(fs.existsSync(expected));
  const next = json.nextSteps.join('\n');
  assert.match(next, /--audio/);
  assert.match(next, /validate/);
  assert.match(next, /still/);
  assert.match(next, /render/);
  const doc = JSON.parse(fs.readFileSync(expected, 'utf8'));
  assert.equal(doc.fps, 30);
  assert.equal(doc.exportFormat, 'mp4');
  assert.equal(doc.exportQuality, 'balance');
  assert.equal(doc.exportHardware, 'auto');
  assert.equal(doc.audioPath, '');
  assert.ok(doc.speakers.A && doc.speakers.B);
  assert.equal(doc.content.length, 2);
  assert.equal(evaluateSchema(plainSchema, doc).length, 0, 'init template must satisfy the project schema');
  const val = runJson(['validate', expected, '--json']);
  assert.equal(val.json.valid, true);
  assert.equal(val.json.summary.durationInFrames, 180);
  const human = runCli(['init', path.join(qaDir, 'init-human', 'h.pomchat')]);
  assertExit(human, 0, 'init human');
  assert.match(human.stdout, /Created project:/);
  assert.match(human.stdout, /Validation: OK/);
  assert.match(human.stdout, /Next steps:/);
});

check('init --audio copies asset relative to project dir and file targets use basename as default title', () => {
  const base = path.join(qaDir, 'init-file');
  const projectPath = path.join(base, 'custom.pomchat');
  const { json } = runJson(['init', projectPath, '--audio', voicePath, '--json']);
  assert.equal(json.project, projectPath);
  assert.equal(json.title, 'custom');
  assert.equal(json.valid, true);
  assert.equal(json.audio.path, 'assets/voice.m4a');
  assert.equal(json.audio.copied, true);
  assert.equal(json.audio.source, voicePath);
  const dest = path.join(base, 'assets', 'voice.m4a');
  assert.ok(fs.existsSync(dest));
  assert.equal(fs.statSync(dest).size, fs.statSync(voicePath).size);
  const doc = JSON.parse(fs.readFileSync(projectPath, 'utf8'));
  assert.equal(doc.audioPath, 'assets/voice.m4a');
  assert.ok(json.created.includes(projectPath));
  assert.ok(json.created.includes(dest));
  assert.equal(runJson(['validate', projectPath, '--json']).json.valid, true);
  const jsonTarget = path.join(qaDir, 'init-file', 'other.json');
  const second = runJson(['init', jsonTarget, '--name', 'JSON Target', '--json']);
  assert.equal(second.json.project, jsonTarget);
  assert.equal(second.json.title, 'JSON Target');
  assert.equal(second.json.valid, true);
});

check('init refuses existing project/asset without --force and leaves files untouched; --force overwrites', () => {
  const target = path.join(qaDir, 'init-force', 'project.pomchat');
  const first = runJson(['init', target, '--name', 'Original', '--audio', voicePath, '--json']);
  assert.equal(first.json.title, 'Original');
  const before = fs.readFileSync(target, 'utf8');
  const conflict = runJson(['init', target, '--name', 'Changed', '--audio', voicePath, '--json'], 1);
  assert.equal(conflict.json.ok, false);
  assert.equal(conflict.json.command, 'init');
  assert.equal(conflict.json.error.code, 'CLI_TARGET_EXISTS');
  assert.equal(fs.readFileSync(target, 'utf8'), before, 'existing project must not change without --force');
  const forced = runJson(['init', target, '--name', 'Forced', '--audio', voicePath, '--force', '--json']);
  assert.equal(forced.json.title, 'Forced');
  assert.equal(JSON.parse(fs.readFileSync(target, 'utf8')).projectTitle, 'Forced');
  assert.equal(runJson(['validate', target, '--json']).json.valid, true);

  const assetOnly = path.join(qaDir, 'init-asset-conflict');
  fs.mkdirSync(path.join(assetOnly, 'assets'), { recursive: true });
  const existingAsset = path.join(assetOnly, 'assets', 'voice.m4a');
  fs.writeFileSync(existingAsset, 'sentinel');
  const conflict2 = runJson(['init', path.join(assetOnly, 'p.pomchat'), '--audio', voicePath, '--json'], 1);
  assert.equal(conflict2.json.error.code, 'CLI_TARGET_EXISTS');
  assert.equal(fs.existsSync(path.join(assetOnly, 'p.pomchat')), false, 'no project file should be written on asset conflict');
  assert.equal(fs.readFileSync(existingAsset, 'utf8'), 'sentinel');
});

check('init error cases: missing audio source, target project path is a directory, blank --name', () => {
  const missingAudio = runJson(['init', path.join(qaDir, 'init-no-audio', 'p.pomchat'), '--audio', path.join(qaDir, 'no-such.m4a'), '--json'], 1);
  assert.equal(missingAudio.json.ok, false);
  assert.equal(missingAudio.json.error.code, 'PROJECT_NOT_FOUND');
  assert.equal(fs.existsSync(path.join(qaDir, 'init-no-audio', 'p.pomchat')), false);

  const dirTarget = path.join(qaDir, 'init-dir-conflict', 'foo.pomchat');
  fs.mkdirSync(dirTarget, { recursive: true });
  const dirConflict = runJson(['init', dirTarget, '--json'], 1);
  assert.equal(dirConflict.json.error.code, 'CLI_INVALID_OPTION');

  const blankName = runJson(['init', path.join(qaDir, 'init-blank-name', 'p.pomchat'), '--name', '   ', '--json'], 1);
  assert.equal(blankName.json.error.code, 'CLI_INVALID_OPTION');
  assert.equal(fs.existsSync(path.join(qaDir, 'init-blank-name', 'p.pomchat')), false);
});

check('README quickstart still preview (init template at 30fps, --frame 30) renders a 1280x720 PNG', () => {
  const quickDir = path.join(qaDir, 'quick-start');
  fs.mkdirSync(quickDir, { recursive: true });
  const init = runJson(['init', 'my-video', '--name', 'My Video', '--audio', voicePath, '--json'], 0, { cwd: quickDir });
  const project = init.json.project;
  const still = path.join(outDir, 'quick-frame-30.png');
  const { res, json } = runJson(['still', project, '-o', still, '--frame', '30', '--json'], 0, { cwd: quickDir });
  metrics.quickStill = res.durationMs;
  assert.equal(json.ok, true);
  assert.equal(json.frame, 30);
  assert.equal(json.requestedFrame, 30);
  assert.equal(json.fps, 30);
  assert.equal(json.width, 1280);
  assert.equal(json.height, 720);
  assert.equal(json.durationInFrames, 180);
  assert.equal(json.compositionTimeSeconds, 1);
  assert.deepEqual(readPngSize(still), { width: 1280, height: 720 });
  return `${res.durationMs}ms`;
});

// ---------- 8. usage errors / boundaries / JSON envelopes ----------
startSection('8. usage errors, boundaries and error envelopes');
check('still --frame rejects negative/fractional/out-of-range/mutually-exclusive and render rejects --frame', () => {
  const never = path.join(outDir, 'never.png');
  const outOfRange = runJson(['still', projectFile, '-o', never, '--frame', '24', '--json'], 1);
  assert.equal(outOfRange.json.error.code, 'CLI_TIME_OUT_OF_RANGE');
  assert.equal(outOfRange.json.command, 'still');
  assert.equal(fs.existsSync(never), false);
  const timeOutOfRange = runJson(['still', projectFile, '-o', never, '--time', '2.5', '--json'], 1);
  assert.equal(timeOutOfRange.json.error.code, 'CLI_TIME_OUT_OF_RANGE');
  assert.equal(fs.existsSync(never), false);
  const rangeTimeOut = runJson(['still', projectFile, '-o', never, '--range', '0.5-1.5', '--time', '1.1', '--json'], 1);
  assert.equal(rangeTimeOut.json.error.code, 'CLI_TIME_OUT_OF_RANGE');
  const rangeFrameOut = runJson(['still', projectFile, '-o', never, '--range', '0.5-1.5', '--frame', '10', '--json'], 1);
  assert.equal(rangeFrameOut.json.error.code, 'CLI_TIME_OUT_OF_RANGE');
  for (const [label, args] of [
    ['frame-negative', ['still', projectFile, '-o', never, '--frame', '-1', '--json']],
    ['frame-negative-eq', ['still', projectFile, '-o', never, '--frame=-1', '--json']],
    ['frame-fraction', ['still', projectFile, '-o', never, '--frame', '1.5', '--json']],
    ['both', ['still', projectFile, '-o', never, '--frame', '1', '--time', '0.1', '--json']],
    ['render-frame', ['render', projectFile, '-o', path.join(outDir, 'never.mp4'), '--frame', '1', '--json']],
  ]) {
    const { json } = runJson(args, 2);
    assert.equal(json.ok, false, label);
    assert.equal(json.error.code, 'CLI_USAGE', label);
    assert.equal(typeof json.error.message, 'string', label);
  }
  assert.equal(fs.existsSync(never), false);
  assert.equal(fs.existsSync(path.join(outDir, 'never.mp4')), false);

  // readable non-JSON runtime error on stderr
  const human = runCli(['still', projectFile, '-o', never, '--frame', '99']);
  assertExit(human, 1, 'still human out-of-range');
  assert.equal(human.stdout, '');
  assert.match(human.stderr, /^pomchat: --frame 99 is outside the rendered composition \(0-23\)\./);
});

check('unknown command/missing args/extra args/unknown options exit 2 with a single JSON error envelope', () => {
  const cases = [
    ['unknown-command', ['nope', '--json']],
    ['validate-no-file', ['validate', '--json']],
    ['info-no-file', ['info', '--json']],
    ['validate-extra-positional', ['validate', projectFile, 'extra', '--json']],
    ['validate-bad-option', ['validate', projectFile, '--name', 'x', '--json']],
    ['info-bad-option', ['info', projectFile, '--out', 'x', '--json']],
    ['schema-extra-positional', ['schema', 'extra', '--json']],
    ['init-too-many', ['init', 'a', 'b', '--json']],
    ['render-missing-output', ['render', projectFile, '--json']],
    ['still-missing-output', ['still', projectFile, '--json']],
    ['unknown-option', ['validate', projectFile, '--bogus', '--json']],
    ['bad-quality', ['render', projectFile, '-o', path.join(outDir, 'x.mp4'), '--quality', 'ultra', '--json']],
    ['bad-hardware', ['render', projectFile, '-o', path.join(outDir, 'x.mp4'), '--hardware', 'metal', '--json']],
    ['bad-concurrency', ['render', projectFile, '-o', path.join(outDir, 'x.mp4'), '--concurrency', '0', '--json']],
    ['bad-range', ['render', projectFile, '-o', path.join(outDir, 'x.mp4'), '--range', '2-1', '--json']],
    ['schema-empty-out', ['schema', '--out', '', '--json']],
  ];
  for (const [label, args] of cases) {
    const res = runCli(args);
    assertExit(res, 2, label);
    const json = parseSingleJson(res, label);
    assert.equal(json.ok, false, label);
    assert.equal(json.command, args[0], label);
    assert.equal(json.error.code, 'CLI_USAGE', label);
    assert.ok(typeof json.error.message === 'string' && json.error.message.length > 0, label);
    assert.equal(res.stderr, '', `${label}: JSON mode should not write to stderr`);
  }
  const humanUnknown = runCli(['nope']);
  assertExit(humanUnknown, 2, 'unknown command human');
  assert.equal(humanUnknown.stdout, '');
  assert.match(humanUnknown.stderr, /pomchat: Unknown command "nope"/);
  assert.match(humanUnknown.stderr, /pomchat --help/);
});

check('--version and --help exit 0; --version --json returns {ok,version}', () => {
  const version = runCli(['--version']);
  assertExit(version, 0, '--version');
  assert.match(version.stdout.trim(), /^\d+\.\d+\.\d+$/);
  const vj = parseSingleJson(runCli(['--version', '--json']), 'version json');
  assert.deepEqual(vj, { ok: true, version: version.stdout.trim() });
  const help = runCli(['--help']);
  assertExit(help, 0, '--help');
  assert.match(help.stdout, /Usage:/);
  assert.match(help.stdout, /pomchat validate/);
  assert.match(help.stdout, /--frame <n>/);
});

// ---------- 9. previously known contract issues (QA-01~04, fixed) ----------
startSection('9. Previously known contract issues (QA-01~04, fixed)');
check('QA-01 JSON error envelope command field keeps the real command when --json is placed before the command', () => {
  const missing = path.join(qaDir, 'missing-info.pomchat');
  const res = runCli(['--json', 'info', missing]);
  assertExit(res, 1, '--json info missing');
  const json = parseSingleJson(res, '--json info missing');
  assert.equal(json.ok, false);
  assert.equal(json.error.code, 'PROJECT_NOT_FOUND');
  assert.equal(json.command, 'info', `expected command "info", got ${JSON.stringify(json.command)}`);
  const usage = runCli(['--json', 'validate']);
  assertExit(usage, 2, '--json validate usage');
  assert.equal(parseSingleJson(usage, '--json validate usage').command, 'validate');
});

check('QA-02 schema and validate agree on whitespace-only strings for content.speaker / fontPresets filePath', () => {
  const doc = mutated((d) => {
    d.content[0].speaker = ' ';
    d.fontPresets = { f1: { filePath: ' ' } };
  });
  const schemaErrors = evaluateSchema(plainSchema, doc);
  const file = writeCase('whitespace-strings', doc);
  const res = runCli(['validate', file, '--json']);
  assertExit(res, 1, 'whitespace-strings');
  const json = parseSingleJson(res, 'whitespace-strings');
  assert.equal(schemaErrors.length === 0, json.valid, `schema valid=${schemaErrors.length === 0} but validate valid=${json.valid} (${JSON.stringify(json.errors.map((e) => `${e.code}@${e.path}`))})`);
});

check('QA-03 negative --time is classified as usage error (exit 2 + CLI_USAGE) like --frame', () => {
  const never = path.join(outDir, 'never-negative-time.png');
  const res = runCli(['still', projectFile, '-o', never, '--time=-1', '--json']);
  assertExit(res, 2, '--time=-1');
  const json = parseSingleJson(res, '--time=-1');
  assert.equal(json.error.code, 'CLI_USAGE', `expected CLI_USAGE, got ${json.error.code}`);
  assert.equal(fs.existsSync(never), false);
});

check('QA-04 --help --json prints a single JSON object', () => {
  const res = runCli(['--help', '--json']);
  assertExit(res, 0, '--help --json');
  parseSingleJson(res, '--help --json');
});

// ---------- summary ----------
fs.writeFileSync(path.join(qaDir, 'results.json'), `${JSON.stringify({ metrics, results }, null, 2)}\n`, 'utf8');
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
  for (const r of results.filter((x) => x.status === 'FAIL')) console.log(`  - [${r.section}] ${r.name}: ${firstLines(r.error, 2)}`);
}
console.log('Metrics (ms):', JSON.stringify(metrics));
console.log(`Results: ${path.join(qaDir, 'results.json')}`);
process.exitCode = counts.FAIL > 0 ? 1 : 0;
