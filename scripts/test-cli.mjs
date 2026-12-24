// CLI contract tests for validate / info / schema / init / still --frame and exit codes.
// Run: npm test   (node --test scripts/test-cli.mjs)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'bin', 'pomchat.mjs');
const tmpRoot = path.join(root, '.tmp', 'cli', 'tests');
const cacheDir = path.join(root, '.tmp', 'cli', 'cache');
fs.rmSync(tmpRoot, { recursive: true, force: true });
fs.mkdirSync(tmpRoot, { recursive: true });
fs.mkdirSync(cacheDir, { recursive: true });

const fixture = (...parts) => path.join(root, 'fixtures', ...parts);
const demo = path.join(root, 'examples', 'demo', 'demo.pomchat');

const runCli = (args, { expectStatus = 0, cwd = root, env = {} } = {}) => {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 5 * 60 * 1000,
    env: { ...process.env, POMCHAT_CACHE_DIR: cacheDir, ...env },
  });
  if (result.error) throw result.error;
  assert.equal(
    result.status,
    expectStatus,
    `pomchat ${args.join(' ')} exited with ${result.status} (expected ${expectStatus})\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
  );
  return result;
};

const parseSingleJson = (result, label) => {
  const text = result.stdout.trim();
  assert.ok(text.startsWith('{') && text.endsWith('}'), `${label}: --json stdout must be exactly one JSON object, got:\n${result.stdout}`);
  try {
    return JSON.parse(text);
  } catch (error) {
    assert.fail(`${label}: invalid JSON on stdout: ${error.message}\n${result.stdout}`);
  }
};

const runJson = (args, options = {}) => {
  const result = runCli(args, options);
  return parseSingleJson(result, `pomchat ${args.join(' ')}`);
};

const spawnNode = (args, { cwd = root, env = {}, timeoutMs = 60000 } = {}) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, args, {
    cwd,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, POMCHAT_CACHE_DIR: cacheDir, ...env },
  });
  let stdout = '';
  let stderr = '';
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, timeoutMs);
  child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  child.on('error', (error) => {
    clearTimeout(timer);
    reject(error);
  });
  child.on('exit', (code, signal) => {
    clearTimeout(timer);
    if (timedOut) {
      reject(new Error(`process timed out after ${timeoutMs}ms\nstdout:\n${stdout}\nstderr:\n${stderr}`));
      return;
    }
    resolve({ code, signal, stdout, stderr });
  });
});

const expectIssueShape = (issues, label) => {
  for (const issue of issues) {
    assert.equal(typeof issue.code, 'string', `${label}: code must be a string`);
    assert.equal(typeof issue.path, 'string', `${label}: path must be a string`);
    assert.equal(typeof issue.message, 'string', `${label}: message must be a string`);
  }
};

// ---------------- validate ----------------

test('validate accepts a minimal valid project (exit 0, no errors/warnings)', () => {
  const json = runJson(['validate', fixture('valid', 'minimal.pomchat'), '--json']);
  assert.equal(json.ok, true);
  assert.equal(json.command, 'validate');
  assert.equal(json.valid, true);
  assert.equal(json.project, fixture('valid', 'minimal.pomchat'));
  assert.deepEqual(json.errors, []);
  assert.deepEqual(json.warnings, []);
  assert.equal(json.summary.errorCount, 0);
  assert.equal(json.summary.contentCount, 1);
  assert.equal(json.summary.speakerCount, 1);
  assert.equal(json.summary.durationInFrames, 60);
  assert.equal(json.summary.durationSeconds, 2);

  const human = runCli(['validate', fixture('valid', 'minimal.pomchat')]);
  assert.match(human.stdout, /Validation: OK/);
});

test('validate collects all missing required fields in one pass', () => {
  const json = runJson(['validate', fixture('invalid', 'missing-fields.pomchat'), '--json'], { expectStatus: 1 });
  assert.equal(json.ok, false);
  assert.equal(json.command, 'validate');
  assert.equal(json.valid, false);
  expectIssueShape(json.errors, 'missing-fields');
  const missingPaths = json.errors.filter((issue) => issue.code === 'PROJECT_MISSING_FIELD').map((issue) => issue.path);
  for (const expected of [
    'fps', 'dimensions.width', 'dimensions.height', 'exportRange', 'speakers',
    'content[0].start', 'content[0].end', 'content[0].speaker', 'content[0].text',
  ]) {
    assert.ok(missingPaths.includes(expected), `expected PROJECT_MISSING_FIELD at ${expected}, got ${JSON.stringify(missingPaths)}`);
  }
  assert.ok(json.errors.some((issue) => issue.code === 'PROJECT_INVALID_TYPE' && issue.path === 'projectTitle'));
  assert.ok(json.errors.length >= 10, 'should collect every error, not stop at the first');
  assert.equal(json.summary.errorCount, json.errors.length);
});

test('validate reports wrong types, enums, colors and numeric ranges', () => {
  const json = runJson(['validate', fixture('invalid', 'bad-types.pomchat'), '--json'], { expectStatus: 1 });
  assert.equal(json.valid, false);
  expectIssueShape(json.errors, 'bad-types');
  const paths = new Set(json.errors.map((issue) => issue.path));
  for (const expected of [
    'fps', 'dimensions.width', 'dimensions.height', 'exportRange.start',
    'exportFormat', 'exportQuality', 'exportHardware',
    'background.image', 'background.blur', 'background.fit', 'background.slides',
    'chatLayout.maxVisibleBubbles', 'chatLayout.animationStyle', 'chatLayout.timestampColor',
    'speakers.A.side', 'speakers.A.style.opacity', 'speakers.A.style.fontSize',
    'speakers.A.style.bgColor', 'speakers.A.style.trackIndex',
    'content[0].text', 'content[0].type', 'content[0].visible',
  ]) {
    assert.ok(paths.has(expected), `expected an error at ${expected}, got ${JSON.stringify([...paths])}`);
  }
  assert.ok(json.errors.some((issue) => issue.code === 'PROJECT_INVALID_TYPE' && issue.path === 'fps'));
  assert.ok(json.errors.some((issue) => issue.code === 'PROJECT_INVALID_VALUE' && issue.path === 'exportFormat'));
  assert.ok(json.errors.some((issue) => issue.code === 'PROJECT_INVALID_VALUE' && issue.path === 'chatLayout.timestampColor'));
  assert.ok(json.errors.some((issue) => issue.code === 'PROJECT_INVALID_VALUE' && issue.path === 'speakers.A.style.opacity'));
});

test('validate rejects inverted time ranges in exportRange, content and slides', () => {
  const json = runJson(['validate', fixture('invalid', 'inverted-times.pomchat'), '--json'], { expectStatus: 1 });
  assert.equal(json.valid, false);
  const rangeIssues = json.errors.filter((issue) => issue.code === 'PROJECT_INVALID_RANGE');
  assert.deepEqual(rangeIssues.map((issue) => issue.path).sort(), ['background.slides[0].end', 'content[0].end', 'exportRange'].sort());
});

test('validate rejects unknown speakers but allows implicit ANNOTATION', () => {
  const json = runJson(['validate', fixture('invalid', 'unknown-speaker.pomchat'), '--json'], { expectStatus: 1 });
  assert.equal(json.valid, false);
  assert.equal(json.errors.length, 1, `expected only the unknown speaker error, got ${JSON.stringify(json.errors)}`);
  assert.equal(json.errors[0].code, 'PROJECT_UNKNOWN_SPEAKER');
  assert.equal(json.errors[0].path, 'content[0].speaker');
});

test('validate treats a missing local audio file as an error', () => {
  const json = runJson(['validate', fixture('invalid', 'missing-audio.pomchat'), '--json'], { expectStatus: 1 });
  assert.equal(json.valid, false);
  assert.ok(json.errors.some((issue) => issue.code === 'PROJECT_MISSING_AUDIO' && issue.path === 'audioPath'));
});

test('validate reports missing background/avatar/slide/font assets as warnings only', () => {
  const json = runJson(['validate', fixture('invalid', 'missing-assets.pomchat'), '--json']);
  assert.equal(json.valid, true);
  assert.deepEqual(json.errors, []);
  expectIssueShape(json.warnings, 'missing-assets');
  assert.equal(json.warnings.length, 4, JSON.stringify(json.warnings));
  assert.ok(json.warnings.every((issue) => issue.code === 'PROJECT_MISSING_ASSET'));
  assert.deepEqual(
    json.warnings.map((issue) => issue.path).sort(),
    ['background.image', 'background.slides[0].image', 'fontPresets.f1.filePath', 'speakers.A.avatar'].sort(),
  );
});

test('validate warns when an audio-viz layer has no audio', () => {
  const json = runJson(['validate', fixture('invalid', 'audio-viz-no-audio.pomchat'), '--json']);
  assert.equal(json.valid, true);
  assert.deepEqual(
    json.warnings.map((issue) => `${issue.code}@${issue.path}`),
    ['PROJECT_AUDIO_VIZ_NO_AUDIO@background.slides[0]'],
  );
});

test('validate returns structured report for missing files, invalid JSON and non-object JSON', () => {
  const missing = runJson(['validate', path.join(tmpRoot, 'does-not-exist.pomchat'), '--json'], { expectStatus: 1 });
  assert.equal(missing.valid, false);
  assert.equal(missing.errors[0].code, 'PROJECT_NOT_FOUND');

  const badJsonPath = path.join(tmpRoot, 'bad-json.pomchat');
  fs.writeFileSync(badJsonPath, '{ not json', 'utf8');
  const badJson = runJson(['validate', badJsonPath, '--json'], { expectStatus: 1 });
  assert.equal(badJson.errors[0].code, 'PROJECT_INVALID_JSON');

  const arrayPath = path.join(tmpRoot, 'array.pomchat');
  fs.writeFileSync(arrayPath, '[1, 2, 3]', 'utf8');
  const arrayJson = runJson(['validate', arrayPath, '--json'], { expectStatus: 1 });
  assert.equal(arrayJson.errors[0].code, 'PROJECT_INVALID_SHAPE');
});

// ---------------- info ----------------

test('info summarizes the demo project without rendering', () => {
  const info = runJson(['info', demo, '--json']);
  assert.equal(info.ok, true);
  assert.equal(info.command, 'info');
  assert.equal(info.title, 'PomChat CLI Demo');
  assert.equal(info.fps, 30);
  assert.equal(info.width, 1280);
  assert.equal(info.height, 720);
  assert.deepEqual(info.dimensions, { width: 1280, height: 720 });
  assert.deepEqual(info.exportRange, { start: 0, end: 8 });
  assert.equal(info.durationInFrames, 240);
  assert.equal(info.durationSeconds, 8);
  assert.equal(info.contentCount, 6);
  assert.equal(info.speakers.count, 3);
  assert.deepEqual(info.speakers.list.map((speaker) => speaker.id), ['A', 'B', 'ANNOTATION']);
  assert.deepEqual(info.layers, { total: 2, image: 0, text: 1, audioViz: 1 });
  assert.equal(info.background.type, 'image');
  assert.equal(info.background.image, 'assets/background.png');
  assert.equal(info.background.slideCount, 2);
  assert.equal(info.hasAudio, true);
  assert.equal(info.hasAudioViz, true);
  assert.equal(info.export.format, 'mp4');
  assert.equal(info.export.quality, 'balance');
  assert.equal(info.export.hardware, 'auto');
  assert.equal(info.valid, true);
  assert.deepEqual(info.errors, []);
  assert.deepEqual(info.warnings, []);

  const human = runCli(['info', demo]);
  assert.match(human.stdout, /Title: PomChat CLI Demo/);
  assert.match(human.stdout, /1280x720 @ 30 fps/);
});

test('info uses loadProject defaults and reports validation problems', () => {
  const info = runJson(['info', fixture('invalid', 'bad-types.pomchat'), '--json']);
  assert.equal(info.ok, true);
  assert.equal(info.valid, false);
  assert.ok(info.errors.length > 0);
  assert.equal(info.fps, 60);
  assert.equal(info.width, 1920);
  assert.equal(info.height, 1080);
});

test('info emits the standard error envelope for unreadable projects', () => {
  const json = runJson(['info', path.join(tmpRoot, 'nope.pomchat'), '--json'], { expectStatus: 1 });
  assert.equal(json.ok, false);
  assert.equal(json.command, 'info');
  assert.equal(json.error.code, 'PROJECT_NOT_FOUND');
});

// ---------------- schema ----------------

test('schema outputs a self-contained draft 2020-12 schema with the key fields', () => {
  const json = runJson(['schema', '--json']);
  assert.equal(json.ok, true);
  assert.equal(json.command, 'schema');
  const schema = json.schema;
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.equal(schema.type, 'object');
  assert.deepEqual(schema.required, ['fps', 'dimensions', 'exportRange', 'speakers', 'content']);
  for (const key of [
    'projectTitle', 'fps', 'dimensions', 'chatLayout', 'background', 'audioPath', 'assPath', 'subtitleFormat',
    'exportRange', 'exportRangeCustomized', 'exportQuality', 'exportHardware', 'exportFormat',
    'exportParallelSegments', 'exportConcurrency', 'exportLogEnabled', 'filenameTemplate', 'customFilename',
    'fontPresets', 'speakers', 'content',
  ]) {
    assert.ok(schema.properties[key], `schema.properties.${key} should exist`);
  }
  for (const def of ['dimensions', 'exportRange', 'contentItem', 'speaker', 'speakerStyle', 'chatLayout', 'background', 'slide', 'fontPreset']) {
    assert.ok(schema.$defs[def], `schema.$defs.${def} should exist`);
  }
  assert.equal(schema.$defs.exportRange.properties.start.minimum, 0);
  assert.ok(schema.$defs.contentItem.required.includes('speaker'));
  assert.ok(schema.$defs.slide.properties.audioVizBars.minimum > 0);
  // No external $refs: every $ref must be a local JSON-pointer into $defs.
  const walk = (node, visit) => {
    if (Array.isArray(node)) node.forEach((entry) => walk(entry, visit));
    else if (node && typeof node === 'object') {
      for (const [key, value] of Object.entries(node)) {
        visit(key, value);
        walk(value, visit);
      }
    }
  };
  walk(schema, (key, value) => {
    if (key === '$ref') {
      assert.equal(typeof value, 'string');
      assert.ok(value.startsWith('#/$defs/'), `external $ref is not allowed: ${value}`);
    }
  });
});

test('schema and validate agree that speaker/filePath strings must contain non-whitespace', () => {
  const schema = runJson(['schema', '--json']).schema;
  const speakerPattern = schema.$defs.contentItem.properties.speaker.pattern;
  const filePathPattern = schema.$defs.fontPreset.properties.filePath.pattern;
  assert.equal(typeof speakerPattern, 'string');
  assert.equal(typeof filePathPattern, 'string');
  assert.equal(new RegExp(speakerPattern).test(' '), false);
  assert.equal(new RegExp(speakerPattern).test('A'), true);
  assert.equal(new RegExp(filePathPattern).test('   '), false);
  assert.equal(new RegExp(filePathPattern).test('fonts/a.ttf'), true);

  const doc = JSON.parse(fs.readFileSync(fixture('valid', 'minimal.pomchat'), 'utf8'));
  doc.content[0].speaker = ' ';
  doc.fontPresets = { f1: { filePath: '   ' } };
  const file = path.join(tmpRoot, 'whitespace-strings.pomchat');
  fs.writeFileSync(file, JSON.stringify(doc, null, 2));
  const json = runJson(['validate', file, '--json'], { expectStatus: 1 });
  const invalidPaths = json.errors.filter((issue) => issue.code === 'PROJECT_INVALID_VALUE').map((issue) => issue.path);
  assert.ok(invalidPaths.includes('content[0].speaker'));
  assert.ok(invalidPaths.includes('fontPresets.f1.filePath'));
  assert.equal(new RegExp(speakerPattern).test(doc.content[0].speaker), false);
  assert.equal(new RegExp(filePathPattern).test(doc.fontPresets.f1.filePath), false);
});

test('schema default stdout is pure schema JSON and --out writes the same file', () => {
  const plain = runCli(['schema']);
  const parsedPlain = JSON.parse(plain.stdout);
  const viaJson = runJson(['schema', '--json']).schema;
  assert.deepEqual(parsedPlain, viaJson);

  const outPath = path.join(tmpRoot, 'nested', 'pomchat.schema.json');
  const out = runCli(['schema', '--out', outPath]);
  assert.match(out.stdout, /Wrote project schema/);
  assert.deepEqual(JSON.parse(fs.readFileSync(outPath, 'utf8')), viaJson);

  const outJson = runJson(['schema', '--out', outPath, '--json']);
  assert.equal(outJson.ok, true);
  assert.deepEqual(outJson.schema, viaJson);
});

// ---------------- init ----------------

test('init scaffolds a valid project and refuses to overwrite without --force', () => {
  const targetDir = path.join(tmpRoot, 'my-project');
  const json = runJson(['init', targetDir, '--json']);
  assert.equal(json.ok, true);
  assert.equal(json.command, 'init');
  const projectFile = path.join(targetDir, 'project.pomchat');
  assert.equal(json.project, projectFile);
  assert.equal(json.title, 'my-project');
  assert.equal(json.valid, true);
  assert.deepEqual(json.errors, []);
  assert.ok(json.created.includes(projectFile));
  assert.ok(fs.existsSync(projectFile));
  const document = JSON.parse(fs.readFileSync(projectFile, 'utf8'));
  assert.equal(document.fps, 30);
  assert.equal(document.exportFormat, 'mp4');
  assert.equal(document.exportQuality, 'balance');
  assert.equal(document.exportHardware, 'auto');
  assert.equal(document.audioPath, '');
  assert.ok(Array.isArray(document.content) && document.content.length >= 2);
  assert.ok(document.speakers.A && document.speakers.B);
  assert.ok(Array.isArray(json.nextSteps) && json.nextSteps.some((step) => /audio/i.test(step)));

  const validation = runJson(['validate', projectFile, '--json']);
  assert.equal(validation.valid, true);

  const conflict = runJson(['init', targetDir, '--json'], { expectStatus: 1 });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.command, 'init');
  assert.equal(conflict.error.code, 'CLI_TARGET_EXISTS');
  assert.equal(JSON.parse(fs.readFileSync(projectFile, 'utf8')).projectTitle, 'my-project', 'existing file must not change');

  const forced = runJson(['init', targetDir, '--name', 'Renamed Project', '--force', '--json']);
  assert.equal(forced.title, 'Renamed Project');
  assert.equal(JSON.parse(fs.readFileSync(projectFile, 'utf8')).projectTitle, 'Renamed Project');
  assert.equal(runJson(['validate', projectFile, '--json']).valid, true);

  const human = runCli(['init', path.join(tmpRoot, 'human-init')]);
  assert.match(human.stdout, /Created project:/);
  assert.match(human.stdout, /Validation: OK/);
});

test('init supports file targets, --audio copying, and default target in cwd', () => {
  const fileTarget = path.join(tmpRoot, 'custom.pomchat');
  const fileJson = runJson(['init', fileTarget, '--name', 'Custom Title', '--json']);
  assert.equal(fileJson.project, fileTarget);
  assert.equal(fileJson.title, 'Custom Title');
  assert.equal(runJson(['validate', fileTarget, '--json']).valid, true);

  const audioProject = path.join(tmpRoot, 'with-audio', 'clip.pomchat');
  const audioJson = runJson(['init', audioProject, '--audio', fixture('assets', 'sample.m4a'), '--json']);
  assert.equal(audioJson.valid, true);
  assert.equal(audioJson.audio.path, 'assets/sample.m4a');
  assert.equal(audioJson.audio.copied, true);
  const copiedPath = path.join(tmpRoot, 'with-audio', 'assets', 'sample.m4a');
  assert.ok(fs.existsSync(copiedPath));
  const audioDoc = JSON.parse(fs.readFileSync(audioProject, 'utf8'));
  assert.equal(audioDoc.audioPath, 'assets/sample.m4a');
  assert.equal(runJson(['validate', audioProject, '--json']).valid, true);

  const missingAudio = runJson(['init', path.join(tmpRoot, 'bad-audio', 'x.pomchat'), '--audio', path.join(tmpRoot, 'no-audio.m4a'), '--json'], { expectStatus: 1 });
  assert.equal(missingAudio.ok, false);
  assert.equal(missingAudio.error.code, 'PROJECT_NOT_FOUND');
  assert.ok(!fs.existsSync(path.join(tmpRoot, 'bad-audio', 'x.pomchat')));

  const cwd = path.join(tmpRoot, 'cwd-default');
  fs.mkdirSync(cwd, { recursive: true });
  const defaultJson = runJson(['init', '--json'], { cwd });
  assert.equal(defaultJson.project, path.join(cwd, 'pomchat-project', 'project.pomchat'));
  assert.equal(defaultJson.valid, true);
});

// ---------------- still --frame ----------------

test('still --frame renders the exact composition frame', () => {
  const outPath = path.join(tmpRoot, 'tiny-frame-2.png');
  const json = runJson(['still', fixture('render', 'tiny.pomchat'), '-o', outPath, '--frame', '2', '--json']);
  assert.equal(json.ok, true);
  assert.equal(json.command, 'still');
  assert.equal(json.success, true);
  assert.equal(json.frame, 2);
  assert.equal(json.requestedFrame, 2);
  assert.equal(json.fps, 4);
  assert.equal(json.width, 160);
  assert.equal(json.height, 90);
  assert.equal(json.durationInFrames, 4);
  assert.equal(json.compositionTimeSeconds, 0.5);
  assert.equal(fs.readFileSync(outPath).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
});

test('still --frame rejects out-of-range frames and bad usage', () => {
  const outPath = path.join(tmpRoot, 'never.png');
  const outOfRange = runJson(['still', fixture('render', 'tiny.pomchat'), '-o', outPath, '--frame', '4', '--json'], { expectStatus: 1 });
  assert.equal(outOfRange.ok, false);
  assert.equal(outOfRange.command, 'still');
  assert.equal(outOfRange.error.code, 'CLI_TIME_OUT_OF_RANGE');
  assert.ok(!fs.existsSync(outPath));

  const negative = runJson(['still', fixture('render', 'tiny.pomchat'), '-o', outPath, '--frame', '-1', '--json'], { expectStatus: 2 });
  assert.equal(negative.error.code, 'CLI_USAGE');

  const fractional = runJson(['still', fixture('render', 'tiny.pomchat'), '-o', outPath, '--frame', '1.5', '--json'], { expectStatus: 2 });
  assert.equal(fractional.error.code, 'CLI_USAGE');

  const both = runJson(['still', fixture('render', 'tiny.pomchat'), '-o', outPath, '--frame', '1', '--time', '0.5', '--json'], { expectStatus: 2 });
  assert.equal(both.error.code, 'CLI_USAGE');

  const onRender = runJson(['render', fixture('render', 'tiny.pomchat'), '-o', outPath, '--frame', '1', '--json'], { expectStatus: 2 });
  assert.equal(onRender.error.code, 'CLI_USAGE');
});

// ---------------- QA regressions ----------------

test('--json before the subcommand keeps the real command in error envelopes', () => {
  const beforeInfo = runJson(['--json', 'info', path.join(tmpRoot, 'missing-before.pomchat')], { expectStatus: 1 });
  assert.equal(beforeInfo.ok, false);
  assert.equal(beforeInfo.command, 'info');
  assert.equal(beforeInfo.error.code, 'PROJECT_NOT_FOUND');

  const beforeValidate = runJson(['--json', 'validate'], { expectStatus: 2 });
  assert.equal(beforeValidate.ok, false);
  assert.equal(beforeValidate.command, 'validate');
  assert.equal(beforeValidate.error.code, 'CLI_USAGE');

  const unknownOption = runJson(['--bogus', '--json'], { expectStatus: 2 });
  assert.equal(unknownOption.ok, false);
  assert.equal(unknownOption.command, null);
  assert.equal(unknownOption.error.code, 'CLI_USAGE');

  const success = runJson(['--json', 'validate', fixture('valid', 'minimal.pomchat')]);
  assert.equal(success.valid, true);
});

test('negative and empty numeric option values are clear CLI_USAGE errors (exit 2)', () => {
  const tiny = fixture('render', 'tiny.pomchat');
  const neverPng = path.join(tmpRoot, 'never-numeric.png');
  const neverMp4 = path.join(tmpRoot, 'never-numeric.mp4');
  const cases = [
    ['still', tiny, '-o', neverPng, '--time=-1', '--json'],
    ['still', tiny, '-o', neverPng, '--time', '-1', '--json'],
    ['still', tiny, '-o', neverPng, '--time', '', '--json'],
    ['still', tiny, '-o', neverPng, '--time', '   ', '--json'],
    ['still', tiny, '-o', neverPng, '--frame', '', '--json'],
    ['still', tiny, '-o', neverPng, '--frame', '  ', '--json'],
    ['still', tiny, '-o', neverPng, '--frame', '-1', '--json'],
    ['still', tiny, '-o', neverPng, '--frame=-1', '--json'],
    ['render', tiny, '-o', neverMp4, '--concurrency', '', '--json'],
    ['render', tiny, '-o', neverMp4, '--concurrency', '-1', '--json'],
  ];
  for (const args of cases) {
    const json = runJson(args, { expectStatus: 2 });
    assert.equal(json.ok, false, args.join(' '));
    assert.equal(json.error.code, 'CLI_USAGE', args.join(' '));
    assert.ok(json.error.message.length > 0);
    assert.doesNotMatch(json.error.message, /ambiguous/i, `unclear parseArgs message for ${args.join(' ')}`);
  }
  assert.equal(fs.existsSync(neverPng), false);
  assert.equal(fs.existsSync(neverMp4), false);

  const missingProject = runJson(
    ['still', path.join(tmpRoot, 'does-not-exist-numeric.pomchat'), '-o', neverPng, '--time', '', '--json'],
    { expectStatus: 2 },
  );
  assert.equal(missingProject.error.code, 'CLI_USAGE');
});

test('--help --json and bare --json emit a single JSON help envelope', () => {
  const helpJson = runJson(['--help', '--json']);
  assert.equal(helpJson.ok, true);
  assert.equal(helpJson.command, 'help');
  assert.match(helpJson.help, /Usage:/);
  assert.match(helpJson.help, /pomchat validate/);
  assert.deepEqual(runJson(['--json']), helpJson);
  assert.deepEqual(runJson(['help', '--json']), helpJson);
  assert.match(runCli(['--help']).stdout, /Usage:/);
});

test('--version only applies at top level; using it inside a subcommand is a usage error', () => {
  const version = runJson(['--version', '--json']);
  assert.deepEqual(version, { ok: true, version: runCli(['--version']).stdout.trim() });
  for (const args of [
    ['validate', fixture('valid', 'minimal.pomchat'), '--version', '--json'],
    ['info', fixture('valid', 'minimal.pomchat'), '-V', '--json'],
    ['schema', '--version', '--json'],
  ]) {
    const json = runJson(args, { expectStatus: 2 });
    assert.equal(json.ok, false);
    assert.equal(json.error.code, 'CLI_USAGE');
    assert.equal(json.command, args[0]);
    assert.match(json.error.message, /--version/);
  }
});

test('color validation accepts valid CSS forms and rejects arbitrary names or malformed functions', () => {
  const base = () => JSON.parse(fs.readFileSync(fixture('valid', 'minimal.pomchat'), 'utf8'));
  const bad = base();
  bad.speakers.A.style = { bgColor: 'notacolor', textColor: 'brandBlue' };
  bad.chatLayout = { timestampColor: 'rgb(a)' };
  bad.background = { slides: [{ type: 'text', text: 'x', start: 0, end: 1, textColor: 'not-a-color' }] };
  const badFile = path.join(tmpRoot, 'bad-colors.pomchat');
  fs.writeFileSync(badFile, JSON.stringify(bad, null, 2));
  const badJson = runJson(['validate', badFile, '--json'], { expectStatus: 1 });
  const badColorIssues = badJson.errors.filter((issue) => issue.code === 'PROJECT_INVALID_VALUE' && /color/i.test(issue.message));
  assert.deepEqual(badColorIssues.map((issue) => issue.path).sort(), [
    'background.slides[0].textColor', 'chatLayout.timestampColor', 'speakers.A.style.bgColor', 'speakers.A.style.textColor',
  ].sort());

  const good = base();
  good.speakers.A.style = { bgColor: 'rgb(255, 0, 0)', textColor: 'rgba(0, 0, 0, 0.5)' };
  good.chatLayout = { timestampColor: 'white' };
  good.background = { slides: [{ type: 'text', text: 'x', start: 0, end: 1, textColor: 'hsl(120, 50%, 50%)' }] };
  const goodFile = path.join(tmpRoot, 'good-colors.pomchat');
  fs.writeFileSync(goodFile, JSON.stringify(good, null, 2));
  const goodJson = runJson(['validate', goodFile, '--json']);
  assert.equal(goodJson.valid, true);
  assert.deepEqual(goodJson.errors, []);
  for (const issue of badColorIssues) {
    assert.ok(issue.message.includes('Invalid color'));
  }
});

test('validate warns about missing local markdown images in content text and ignores remote URLs', () => {
  const markdownDir = path.join(tmpRoot, 'markdown-assets');
  fs.mkdirSync(markdownDir, { recursive: true });
  fs.writeFileSync(path.join(markdownDir, 'present.png'), 'not-really-a-png');
  const doc = JSON.parse(fs.readFileSync(fixture('valid', 'minimal.pomchat'), 'utf8'));
  doc.content[0].text = 'Look ![missing](missing.png) and ![ok](present.png) and ![remote](https://example.com/a.png)';
  const projectFile = path.join(markdownDir, 'project.pomchat');
  fs.writeFileSync(projectFile, JSON.stringify(doc, null, 2));
  const json = runJson(['validate', projectFile, '--json']);
  assert.equal(json.valid, true);
  assert.equal(json.warnings.length, 1, JSON.stringify(json.warnings));
  assert.equal(json.warnings[0].code, 'PROJECT_MISSING_ASSET');
  assert.equal(json.warnings[0].path, 'content[0].text');
  assert.match(json.warnings[0].message, /missing\.png/);
});

// ---------------- SIGINT cancellation ----------------

test('SIGINT during still cancels through AbortSignal: exit 130, single JSON envelope, no leftovers', async () => {
  const outDir = path.join(tmpRoot, 'sigint-out');
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  const cliEntryUrl = pathToFileURL(path.join(root, 'dist', 'cli.js')).href;
  const runnerPath = path.join(tmpRoot, 'sigint-runner.mjs');
  fs.writeFileSync(runnerPath, [
    'const delay = Number(process.env.POMCHAT_TEST_SIGINT_DELAY_MS || "700");',
    'const repeatDelay = Number(process.env.POMCHAT_TEST_SIGINT_REPEAT_MS || "0");',
    'const fire = () => {',
    '  if (process.platform === "win32") process.emit("SIGINT", "SIGINT");',
    '  else process.kill(process.pid, "SIGINT");',
    '};',
    'setTimeout(fire, delay).unref();',
    'if (repeatDelay > 0) setTimeout(fire, delay + repeatDelay).unref();',
    `await import(${JSON.stringify(cliEntryUrl)});`,
    '',
  ].join('\n'), 'utf8');

  const outPath = path.join(outDir, 'cancelled.png');
  const result = await spawnNode(
    [runnerPath, 'still', fixture('render', 'tiny.pomchat'), '-o', outPath, '--frame', '2', '--json'],
    { env: { POMCHAT_TEST_SIGINT_DELAY_MS: '700', POMCHAT_TEST_SIGINT_REPEAT_MS: '80' } },
  );
  assert.equal(result.code, 130, `expected exit 130, got code=${result.code} signal=${result.signal}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  assert.equal(result.signal, null);
  const json = parseSingleJson(result, 'SIGINT still');
  assert.equal(json.ok, false);
  assert.equal(json.command, 'still');
  assert.equal(json.error.code, 'EXPORT_CANCELLED');
  assert.equal(json.error.message, 'Export cancelled');
  assert.equal(fs.existsSync(outPath), false, 'cancelled still must not leave the final output');
  assert.deepEqual(fs.readdirSync(outDir), [], `cancelled still must not leave part/temp files: ${fs.readdirSync(outDir).join(', ')}`);
});

// ---------------- exit codes / JSON discipline ----------------

test('usage errors exit 2 with a single JSON error envelope', () => {
  for (const args of [
    ['validate', '--json'],
    ['info', '--json'],
    ['schema', 'extra', '--json'],
    ['init', 'a', 'b', '--json'],
    ['validate', demo, '--name', 'x', '--json'],
    ['info', demo, '--out', 'x.json', '--json'],
    ['unknown-command', '--json'],
  ]) {
    const result = runCli(args, { expectStatus: 2 });
    const json = parseSingleJson(result, `pomchat ${args.join(' ')}`);
    assert.equal(json.ok, false);
    assert.equal(json.error.code, 'CLI_USAGE', `pomchat ${args.join(' ')}`);
    assert.equal(typeof json.error.message, 'string');
  }
});

test('runtime errors exit 1 with a single JSON error envelope', () => {
  const result = runCli(['info', path.join(tmpRoot, 'missing-info.pomchat'), '--json'], { expectStatus: 1 });
  const json = parseSingleJson(result, 'info missing');
  assert.equal(json.ok, false);
  assert.equal(json.command, 'info');
  assert.equal(json.error.code, 'PROJECT_NOT_FOUND');
});
