// ASS style mapping (--ass-styles) and `pomchat export-ass` contract tests.
// Run: npm run test:ass   (node --test scripts/test-ass.mjs)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'bin', 'pomchat.mjs');
const tmpRoot = path.join(root, '.tmp', 'ass', 'tests');
const cacheDir = path.join(root, '.tmp', 'ass', 'cache');
fs.rmSync(tmpRoot, { recursive: true, force: true });
fs.mkdirSync(tmpRoot, { recursive: true });
fs.mkdirSync(cacheDir, { recursive: true });

const fixture = (...parts) => path.join(root, 'fixtures', ...parts);

const runCli = (args, { expectStatus = 0 } = {}) => {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 120000,
    env: { ...process.env, POMCHAT_CACHE_DIR: cacheDir },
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
  assert.ok(text.startsWith('{') && text.endsWith('}'), `${label}: --json stdout must be a single JSON object, got:\n${result.stdout}`);
  try {
    return JSON.parse(text);
  } catch (error) {
    assert.fail(`${label}: invalid JSON on stdout: ${error.message}\n${result.stdout}`);
  }
};

const runJson = (args, options = {}) => parseSingleJson(runCli(args, options), `pomchat ${args.join(' ')}`);

const writeProject = (relativePath, doc) => {
  const filePath = path.join(tmpRoot, relativePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
  return filePath;
};

const readProject = (filePath) => JSON.parse(fs.readFileSync(filePath, 'utf8'));

const createExportProject = (relativePath = 'export/project.pomchat', overrides = {}) => writeProject(relativePath, {
  projectTitle: 'Export Test',
  fps: 30,
  dimensions: { width: 1280, height: 720 },
  exportRange: { start: 0, end: 6 },
  speakers: {
    A: {
      name: 'Alice',
      side: 'left',
      type: 'speaker',
      showAvatar: false,
      style: {
        bgColor: '#112233', opacity: 0.8, textColor: '#AABBCC', nameColor: '#AABBCC',
        borderColor: '#445566', borderOpacity: 0.5, borderWidth: 2, nameStrokeWidth: 2,
        fontFamily: '"Arial", sans-serif', fontSize: 24, fontWeight: 'bold', shadowSize: 3,
        margin: 10, paddingY: 8,
      },
    },
    B: {
      name: 'Bob',
      side: 'right',
      type: 'speaker',
      style: { bgColor: '#445566', opacity: 0.9, textColor: '#FFFFFF', fontFamily: 'system-ui' },
    },
    ANNOTATION: {
      name: '注释',
      side: 'center',
      type: 'annotation',
      showAvatar: false,
      style: {
        annotationPosition: 'top', annotationAlign: 'center', annotationTextAlign: 'center',
        textColor: '#FFFFFF', bgColor: '#111827', opacity: 0.9, borderWidth: 0,
        shadowSize: 1, fontSize: 18, fontFamily: 'Microsoft YaHei',
      },
    },
  },
  content: [
    { start: 0.5, end: 2, speaker: 'A', type: 'text', text: 'Hello **Markdown**', visible: true },
    { start: 1.5, end: 3.5, speaker: 'B', type: 'text', text: 'Line one\nLine two', visible: true },
    { start: 2.5, end: 4, speaker: 'ANNOTATION', type: 'text', text: 'Top note', visible: true },
    { start: 4.1, end: 5, speaker: 'A', type: 'text', text: 'Hidden', visible: false },
  ],
  ...overrides,
});

const parseStyleFields = (content, styleName) => {
  const line = content.split('\r\n').find((entry) => entry.startsWith(`Style: ${styleName},`));
  assert.ok(line, `style line "${styleName}" should exist`);
  return line.slice('Style: '.length).split(',');
};

// ---------------- --ass-styles import mapping ----------------

test('from-subs --ass-styles maps ASS V4+ styles, colors/alpha, outline widths, fonts and annotation style', () => {
  const target = path.join(tmpRoot, 'styled');
  const result = runJson(['from-subs', fixture('ass', 'styled.ass'), '--ass-styles', '-o', target, '--json']);
  assert.equal(result.ok, true);
  assert.equal(result.format, 'ass');
  assert.equal(result.imported, 4);
  assert.deepEqual(result.speakers, ['Alice', 'Bob', 'ANNOTATION']);
  assert.deepEqual(result.speakersAdded, ['Alice', 'Bob', 'ANNOTATION']);
  assert.equal(result.stylesMapped, 3);
  assert.equal(result.assStylesParsed, 3);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.styleMappings.map((entry) => [entry.speakerId, entry.styleName, entry.annotation]), [
    ['Alice', 'Alice', false],
    ['Bob', 'BobStyle', false],
    ['ANNOTATION', '注释', true],
  ]);

  const doc = readProject(result.projectPath);
  assert.deepEqual(doc.content.map((item) => [item.start, item.end, item.speaker, item.text]), [
    [0.1, 1.5, 'Alice', 'Hello from **Alice**'],
    [1.6, 2.8, 'Bob', 'Bob\nsecond line'],
    [3, 3.8, 'ANNOTATION', 'Top **note**'],
    [3.9, 4.6, 'Alice', 'Back again'],
  ]);
  assert.deepEqual(doc.speakers.Alice, {
    name: 'Alice',
    side: 'left',
    type: 'speaker',
    showAvatar: true,
    style: {
      bgColor: '#2563EB', textColor: '#FFFFFF', nameColor: '#FFFFFF',
      avatarBorderColor: '#2563EB', nameStrokeColor: '#2563EB', nameStrokeWidth: 2,
      borderColor: '#FFFFFF', borderOpacity: 0.5, opacity: 1, borderWidth: 2,
      fontFamily: 'Segoe UI',
    },
  });
  assert.deepEqual(doc.speakers.Bob, {
    name: 'Bob',
    side: 'right',
    type: 'speaker',
    showAvatar: true,
    style: {
      bgColor: '#112233', textColor: '#FFCC00', nameColor: '#FFCC00',
      avatarBorderColor: '#112233', nameStrokeColor: '#112233', nameStrokeWidth: 2,
      borderColor: '#000000', borderOpacity: 1, opacity: 0.8, borderWidth: 2,
      fontFamily: 'Arial',
    },
  });
  assert.deepEqual(doc.speakers.ANNOTATION, {
    name: '注释',
    side: 'center',
    type: 'annotation',
    showAvatar: false,
    style: {
      bgColor: '#112233', textColor: '#FFFFFF', nameColor: '#FFFFFF',
      avatarBorderColor: '#112233', nameStrokeColor: '#112233', nameStrokeWidth: 1,
      borderColor: '#000000', borderOpacity: 1, opacity: 1, borderWidth: 1,
      fontFamily: 'Microsoft YaHei',
    },
  });
  assert.deepEqual(Object.keys(doc.speakers), ['Alice', 'Bob', 'ANNOTATION']);
  assert.equal(result.exportRange?.end, 4.8);
  assert.equal(runJson(['validate', result.projectPath, '--json']).valid, true);
});

test('from-subs without --ass-styles keeps the original behavior (no style fields, no style summary)', () => {
  const target = path.join(tmpRoot, 'plain');
  const result = runJson(['from-subs', fixture('ass', 'styled.ass'), '-o', target, '--json']);
  assert.equal(result.ok, true);
  assert.equal(result.imported, 4);
  assert.equal(Object.prototype.hasOwnProperty.call(result, 'stylesMapped'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(result, 'styleMappings'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(result, 'assStylesParsed'), false);
  const doc = readProject(result.projectPath);
  assert.deepEqual(Object.keys(doc.speakers), ['Alice', 'Bob', 'S1']);
  for (const speaker of Object.values(doc.speakers)) {
    assert.equal(Object.prototype.hasOwnProperty.call(speaker, 'style'), false);
    assert.equal(speaker.type, 'speaker');
  }
  assert.equal(doc.content[2].speaker, 'S1');
});

test('import-subs --ass-styles reuses existing speakers and shallow-merges mapped fields over existing style', () => {
  const project = writeProject('merge/project.pomchat', {
    projectTitle: 'Merge',
    fps: 30,
    dimensions: { width: 1280, height: 720 },
    exportRange: { start: 0, end: 6 },
    speakers: {
      Alice: {
        name: 'Alice',
        side: 'left',
        type: 'speaker',
        showAvatar: true,
        style: { bgColor: '#000000', borderRadius: 12, fontSize: 20, nameStrokeWidth: 0 },
      },
      Narrator: { name: 'Narrator', side: 'right', type: 'speaker', showAvatar: true, style: { bgColor: '#123456' } },
    },
    content: [],
  });
  const result = runJson(['import-subs', project, fixture('ass', 'styled.ass'), '--ass-styles', '--json']);
  assert.equal(result.ok, true);
  assert.equal(result.imported, 4);
  assert.deepEqual(result.speakers, ['Alice', 'Bob', 'ANNOTATION']);
  assert.deepEqual(result.speakersAdded, ['Bob', 'ANNOTATION']);
  assert.equal(result.stylesMapped, 3);
  assert.equal(result.replaced, false);
  const doc = readProject(project);
  assert.deepEqual(Object.keys(doc.speakers), ['Alice', 'Narrator', 'Bob', 'ANNOTATION']);
  assert.deepEqual(doc.speakers.Narrator, {
    name: 'Narrator', side: 'right', type: 'speaker', showAvatar: true, style: { bgColor: '#123456' },
  });
  const aliceStyle = doc.speakers.Alice.style;
  assert.equal(aliceStyle.bgColor, '#2563EB', 'mapped bgColor overrides existing');
  assert.equal(aliceStyle.borderRadius, 12, 'unmapped existing keys are preserved');
  assert.equal(aliceStyle.fontSize, 20, 'Fontsize is parsed but not mapped by upstream AssImportModal rules');
  assert.equal(aliceStyle.nameStrokeWidth, 2);
  assert.equal(aliceStyle.borderWidth, 2);
  assert.equal(aliceStyle.fontFamily, 'Segoe UI');
  assert.equal(runJson(['validate', project, '--json']).valid, true);

  const human = runCli(['import-subs', project, fixture('ass', 'styled.ass'), '--ass-styles', '--replace']);
  assert.match(human.stdout, /ASS styles: 3 mapped/);
});

test('--ass-styles supports legacy [V4 Styles] and upstream fallback defaults', () => {
  const target = path.join(tmpRoot, 'v4');
  const result = runJson(['from-subs', fixture('ass', 'fallback-v4.ass'), '--ass-styles', '-o', target, '--json']);
  assert.equal(result.ok, true);
  assert.equal(result.assStylesParsed, 2);
  assert.equal(result.stylesMapped, 2);
  assert.deepEqual(result.warnings, []);
  const doc = readProject(result.projectPath);
  assert.deepEqual(doc.speakers.Legacy.style, {
    bgColor: '#2563eb', textColor: '#ffffff', nameColor: '#ffffff',
    avatarBorderColor: '#ffffff', nameStrokeColor: '#000000', nameStrokeWidth: 0,
    borderColor: '#ffffff', borderOpacity: 1, opacity: 0.9, borderWidth: 0,
    fontFamily: 'Arial',
  });
  assert.deepEqual(doc.speakers.ANNOTATION.style, {
    bgColor: '#111827', textColor: '#ffffff', nameColor: '#ffffff',
    avatarBorderColor: '#ffffff', nameStrokeColor: '#000000', nameStrokeWidth: 0,
    borderColor: '#ffffff', borderOpacity: 1, opacity: 0.9, borderWidth: 0,
  });
  assert.equal(Object.prototype.hasOwnProperty.call(doc.speakers.ANNOTATION.style, 'fontFamily'), false);
  assert.equal(doc.speakers.ANNOTATION.type, 'annotation');
  assert.equal(runJson(['validate', result.projectPath, '--json']).valid, true);
});

test('--ass-styles marks annotation by style name, warns on unknown/multiple styles, and errors without style table', () => {
  const annotated = writeProject('annotation/project.pomchat', {
    projectTitle: 'Annotated',
    fps: 30,
    dimensions: { width: 1280, height: 720 },
    exportRange: { start: 0, end: 5 },
    speakers: {},
    content: [],
  });
  const assPath = path.join(tmpRoot, 'annotation', 'custom.ass');
  fs.writeFileSync(assPath, [
    '[Script Info]',
    'Title: Annotation by style name',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: 注释,Microsoft YaHei,24,&H00FFFFFF,&H000000FF,&H0020C060,&H00000000,0,0,0,0,100,100,0,0,1,1,0,8,0,0,0,1',
    'Style: Alice,Arial,30,&H00FFFFFF,&H000000FF,&H00EB6325,&H00000000,0,0,0,0,100,100,0,0,1,0,0,1,0,0,0,1',
    'Style: BobStyle,Tahoma,30,&H0000CCFF,&H0000CCFF,&H000000FF,&H00000000,0,0,0,0,100,100,0,0,1,0,0,3,0,0,0,1',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    'Dialogue: 0,0:00:00.00,0:00:01.00,注释,Narrator,0,0,0,,Annotation line',
    'Dialogue: 0,0:00:01.00,0:00:02.00,Alice,Alice,0,0,0,,First Alice',
    'Dialogue: 0,0:00:02.00,0:00:03.00,BobStyle,Alice,0,0,0,,Second Alice style',
    'Dialogue: 0,0:00:03.00,0:00:04.00,Alice,Alice,0,0,0,,Third Alice',
    'Dialogue: 0,0:00:04.00,0:00:05.00,MissingStyle,Ghost,0,0,0,,Unknown style',
  ].join('\n'), 'utf8');
  const imported = runJson(['import-subs', annotated, assPath, '--ass-styles', '--json']);
  assert.equal(imported.ok, true);
  assert.deepEqual(imported.styleMappings.map((entry) => [entry.speakerId, entry.styleName, entry.annotation]), [
    ['ANNOTATION', '注释', true],
    ['Alice', 'Alice', false],
    ['Ghost', 'MissingStyle', false],
  ]);
  const warningCodes = imported.warnings.map((warning) => warning.code).sort();
  assert.deepEqual(warningCodes, ['SUBS_MULTIPLE_ASS_STYLES', 'SUBS_UNKNOWN_ASS_STYLE']);
  assert.ok(imported.warnings.some((warning) => warning.code === 'SUBS_MULTIPLE_ASS_STYLES' && warning.path === 'speakers.Alice'));
  assert.ok(imported.warnings.some((warning) => warning.code === 'SUBS_UNKNOWN_ASS_STYLE' && warning.path === 'speakers.Ghost'));
  const doc = readProject(annotated);
  assert.equal(doc.speakers.ANNOTATION.type, 'annotation');
  assert.equal(doc.speakers.ANNOTATION.name, 'Narrator');
  assert.equal(doc.speakers.ANNOTATION.side, 'center');
  assert.equal(doc.speakers.ANNOTATION.showAvatar, false);
  // Alice uses Alice twice and BobStyle once: most frequent style wins.
  assert.equal(doc.speakers.Alice.style.bgColor, '#2563EB');
  assert.equal(doc.speakers.Alice.style.fontFamily, 'Arial');
  assert.equal(doc.speakers.Ghost.style.bgColor, '#2563eb');
  assert.equal(doc.speakers.Ghost.style.opacity, 0.9);

  const noStylesProject = writeProject('nostyles/project.pomchat', {
    fps: 30, dimensions: { width: 640, height: 360 }, exportRange: { start: 0, end: 2 }, speakers: {}, content: [],
  });
  const before = fs.readFileSync(noStylesProject, 'utf8');
  for (const args of [
    ['from-subs', fixture('ass', 'no-styles.ass'), '--ass-styles', '-o', path.join(tmpRoot, 'nostyles', 'target'), '--json'],
    ['import-subs', noStylesProject, fixture('ass', 'no-styles.ass'), '--ass-styles', '--json'],
  ]) {
    const json = runJson(args, { expectStatus: 1 });
    assert.equal(json.ok, false);
    assert.equal(json.error.code, 'SUBS_NO_STYLES');
    assert.equal(json.command, args[0]);
  }
  assert.equal(fs.readFileSync(noStylesProject, 'utf8'), before);
  assert.equal(fs.existsSync(path.join(tmpRoot, 'nostyles', 'target', 'project.pomchat')), false);

  for (const args of [
    ['from-subs', fixture('subs', 'short.srt'), '--ass-styles', '-o', path.join(tmpRoot, 'bad-style-flag'), '--json'],
    ['from-subs', fixture('subs', 'sample.lrc'), '--ass-styles', '-o', path.join(tmpRoot, 'bad-style-flag'), '--json'],
    ['import-subs', noStylesProject, fixture('subs', 'short.srt'), '--ass-styles', '--json'],
  ]) {
    const json = runJson(args, { expectStatus: 2 });
    assert.equal(json.error.code, 'CLI_USAGE');
    assert.match(json.error.message, /--ass-styles is only valid for \.ass/);
  }
});

// ---------------- export-ass ----------------

test('export-ass writes upstream format with styles, dialogues, comments, markdown and annotation alignment', () => {
  const project = createExportProject();
  const outPath = path.join(tmpRoot, 'export', 'out.ass');
  const result = runJson(['export-ass', project, '-o', outPath, '--json']);
  assert.equal(result.ok, true);
  assert.equal(result.command, 'export-ass');
  assert.equal(result.project, project);
  assert.equal(result.outputPath, outPath);
  assert.equal(result.title, 'Export Test');
  assert.deepEqual(result.dimensions, { width: 1280, height: 720 });
  assert.equal(result.range, null);
  assert.equal(result.styles, 3);
  assert.deepEqual(result.styleNames, ['Alice', 'Bob', '注释']);
  assert.equal(result.dialogues, 3);
  assert.equal(result.comments, 1);
  assert.equal(result.events, 4);
  assert.equal(result.bytes, fs.statSync(outPath).size);
  assert.deepEqual(result.warnings, []);

  const content = fs.readFileSync(outPath, 'utf8');
  assert.ok(content.startsWith('\uFEFF[Script Info]\r\n'), 'ASS starts with BOM + [Script Info] and CRLF');
  assert.ok(content.includes('\r\n[V4+ Styles]\r\n'));
  assert.ok(content.includes('\r\n[Events]\r\n'));
  assert.ok(content.includes('PlayResX: 1280\r\nPlayResY: 720'));
  assert.equal((content.match(/\r\nStyle: /g) || []).length, 3);
  assert.equal((content.match(/\r\nDialogue: /g) || []).length, 3);
  assert.equal((content.match(/\r\nComment: /g) || []).length, 1);

  assert.deepEqual(parseStyleFields(content, 'Alice'), [
    'Alice', 'Arial', '24', '&H00CCBBAA', '&H00CCBBAA', '&H33332211', '&H80665544',
    '-1', '0', '0', '0', '100', '100', '0', '0', '1', '2', '3', '1', '10', '10', '8', '1',
  ]);
  const bobFields = parseStyleFields(content, 'Bob');
  assert.equal(bobFields[18], '3', 'right-aligned speaker -> ASS alignment 3');
  const annotationFields = parseStyleFields(content, '注释');
  assert.equal(annotationFields[1], 'Microsoft YaHei');
  assert.equal(annotationFields[2], '18');
  assert.equal(annotationFields[18], '8', 'top annotation center -> 2 + 6');
  // Upstream Math.round((1 - 0.9) * 255) = 25 (floating point 25.4999...) -> alpha 0x19.
  assert.equal(annotationFields[5], '&H19271811');

  assert.ok(content.includes('Dialogue: 0,0:00:00.50,0:00:02.00,Alice,Alice,0,0,0,,Hello **Markdown**'));
  assert.ok(content.includes('Dialogue: 0,0:00:01.50,0:00:03.50,Bob,Bob,0,0,0,,Line one\\NLine two'));
  assert.ok(content.includes('Dialogue: 0,0:00:02.50,0:00:04.00,注释,注释,0,0,0,,Top note'));
  assert.ok(content.includes('Comment: 0,0:00:04.10,0:00:05.00,Alice,Alice,0,0,0,,Hidden'));
  assert.ok(fs.existsSync(outPath));
  assert.equal(fs.readdirSync(path.dirname(outPath)).some((name) => name.includes('.part')), false, 'atomic write leaves no part file');

  const human = runCli(['export-ass', project, '-o', outPath]);
  assert.match(human.stdout, /Exported ASS:/);
  assert.match(human.stdout, /3 styles/);
  assert.match(human.stdout, /3 dialogues, 1 comment/);
});

test('export-ass --range clips overlapping dialogues and rebases them to zero', () => {
  const project = createExportProject('range/project.pomchat');
  const outPath = path.join(tmpRoot, 'range', 'clip.ass');
  const result = runJson(['export-ass', project, '-o', outPath, '--range', '1-2.5', '--json']);
  assert.equal(result.ok, true);
  assert.deepEqual(result.range, { start: 1, end: 2.5 });
  assert.equal(result.dialogues, 2);
  assert.equal(result.comments, 0);
  assert.equal(result.events, 2);
  const content = fs.readFileSync(outPath, 'utf8');
  assert.ok(content.includes('Dialogue: 0,0:00:00.00,0:00:01.00,Alice,Alice,0,0,0,,Hello **Markdown**'));
  assert.ok(content.includes('Dialogue: 0,0:00:00.50,0:00:01.50,Bob,Bob,0,0,0,,Line one\\NLine two'));
  assert.equal(content.includes('Top note'), false);
  assert.equal(content.includes('Hidden'), false);

  const invalid = runJson(['export-ass', project, '-o', outPath, '--range', '2-1', '--json'], { expectStatus: 2 });
  assert.equal(invalid.error.code, 'CLI_USAGE');
});

test('export-ass skips malformed content with warnings and honors upstream style dedupe rules', () => {
  const project = writeProject('dedupe/project.pomchat', {
    projectTitle: 'Dedupe Test',
    fps: 30,
    dimensions: { width: 640, height: 360 },
    exportRange: { start: 0, end: 3 },
    speakers: {
      A: { name: 'Same', side: 'left', type: 'speaker', style: { bgColor: '#112233', textColor: '#FFFFFF' } },
      B: { name: 'Same', side: 'left', type: 'speaker', style: { bgColor: '#112233', textColor: '#FFFFFF' } },
      C: { name: 'Same', side: 'left', type: 'speaker', style: { bgColor: '#445566', textColor: '#FFFFFF' } },
    },
    content: [
      null,
      { start: 2, end: 1, speaker: 'A', type: 'text', text: 'Bad time' },
      { start: 0.1, end: 1.2, speaker: 'A', type: 'text', text: '   ' },
      { start: 0.5, end: 1.5, speaker: 'MISSING', type: 'text', text: 'Falls back' },
    ],
  });
  const outPath = path.join(tmpRoot, 'dedupe', 'out.ass');
  const result = runJson(['export-ass', project, '-o', outPath, '--json']);
  assert.equal(result.ok, true);
  assert.equal(result.title, 'Dedupe Test');
  assert.equal(result.styles, 2, 'identical styles share one style; different style with same name gets suffix');
  assert.deepEqual(result.styleNames, ['Same', 'Same_2']);
  assert.equal(result.dialogues, 1, 'empty-text events are skipped');
  assert.equal(result.comments, 0);
  assert.deepEqual(result.warnings.map((warning) => `${warning.code}@${warning.path}`), [
    'EXPORT_ASS_SKIPPED_CONTENT@content[0]',
    'EXPORT_ASS_SKIPPED_CONTENT@content[1]',
  ]);
  const content = fs.readFileSync(outPath, 'utf8');
  assert.ok(content.includes('Dialogue: 0,0:00:00.50,0:00:01.50,Same,Same,0,0,0,,Falls back'));
  assert.ok(content.includes('Style: Same_2,'));
});

test('export-ass -> from-subs --ass-styles round-trips mapped colors, outline, opacity, font and text', () => {
  const sourceDoc = {
    projectTitle: 'Roundtrip',
    fps: 30,
    dimensions: { width: 1280, height: 720 },
    exportRange: { start: 0, end: 5 },
    speakers: {
      A: {
        name: 'Alice', side: 'left', type: 'speaker', showAvatar: false,
        style: {
          bgColor: '#112233', opacity: 0.8, textColor: '#AABBCC', nameColor: '#AABBCC',
          borderColor: '#445566', borderOpacity: 0.5, borderWidth: 2, nameStrokeWidth: 2,
          fontFamily: 'Arial, sans-serif', fontSize: 24,
        },
      },
      ANNOTATION: {
        name: '注释', side: 'center', type: 'annotation', showAvatar: false,
        style: {
          bgColor: '#111827', opacity: 0.9, textColor: '#FFFFFF', nameColor: '#FFFFFF',
          borderColor: '#FFFFFF', borderOpacity: 1, borderWidth: 0, nameStrokeWidth: 0,
          fontFamily: 'Microsoft YaHei', annotationPosition: 'top',
        },
      },
    },
    content: [
      { start: 0.5, end: 2, speaker: 'A', type: 'text', text: 'Roundtrip **text**\nline2', visible: true },
      { start: 2.5, end: 4, speaker: 'ANNOTATION', type: 'text', text: 'Note remains annotation', visible: true },
    ],
  };
  const project = writeProject('roundtrip/project.pomchat', sourceDoc);
  assert.equal(runJson(['validate', project, '--json']).valid, true);
  const exported = path.join(tmpRoot, 'roundtrip', 'exported.ass');
  const exportResult = runJson(['export-ass', project, '-o', exported, '--json']);
  assert.equal(exportResult.ok, true);
  assert.equal(exportResult.styles, 2);

  const target = path.join(tmpRoot, 'roundtrip', 'reimported');
  const imported = runJson(['from-subs', exported, '--ass-styles', '-o', target, '--json']);
  assert.equal(imported.ok, true);
  assert.equal(imported.imported, 2);
  assert.equal(imported.stylesMapped, 2);
  assert.deepEqual(imported.warnings, []);
  const doc = readProject(imported.projectPath);
  assert.deepEqual(Object.keys(doc.speakers), ['Alice', 'ANNOTATION']);
  const alice = doc.speakers.Alice;
  assert.equal(alice.type, 'speaker');
  assert.equal(alice.style.bgColor, '#112233');
  assert.equal(alice.style.textColor, '#AABBCC');
  assert.equal(alice.style.nameColor, '#AABBCC');
  assert.equal(alice.style.borderColor, '#445566');
  assert.equal(alice.style.borderOpacity, 0.5);
  assert.equal(alice.style.opacity, 0.8);
  assert.equal(alice.style.borderWidth, 2);
  assert.equal(alice.style.nameStrokeWidth, 2);
  assert.equal(alice.style.fontFamily, 'Arial');
  const annotation = doc.speakers.ANNOTATION;
  assert.equal(annotation.type, 'annotation');
  assert.equal(annotation.style.bgColor, '#111827');
  assert.equal(annotation.style.textColor, '#FFFFFF');
  assert.equal(annotation.style.borderColor, '#FFFFFF');
  assert.equal(annotation.style.opacity, 0.9);
  assert.equal(annotation.style.fontFamily, 'Microsoft YaHei');
  assert.deepEqual(doc.content.map((item) => [item.start, item.end, item.speaker, item.text]), [
    [0.5, 2, 'Alice', 'Roundtrip **text**\nline2'],
    [2.5, 4, 'ANNOTATION', 'Note remains annotation'],
  ]);
  assert.equal(runJson(['validate', imported.projectPath, '--json']).valid, true);
});

test('export-ass errors: missing -o, missing project, invalid project shape, output directory, unknown option', () => {
  const project = createExportProject('errors/project.pomchat');
  const missingOutput = runJson(['export-ass', project, '--json'], { expectStatus: 2 });
  assert.equal(missingOutput.error.code, 'CLI_USAGE');
  assert.equal(missingOutput.command, 'export-ass');
  const emptyOutput = runJson(['export-ass', project, '-o', '', '--json'], { expectStatus: 2 });
  assert.equal(emptyOutput.error.code, 'CLI_USAGE');
  const extraArg = runJson(['export-ass', project, 'extra', '-o', path.join(tmpRoot, 'errors', 'x.ass'), '--json'], { expectStatus: 2 });
  assert.equal(extraArg.error.code, 'CLI_USAGE');
  const unknownOption = runJson(['export-ass', project, '-o', path.join(tmpRoot, 'errors', 'x.ass'), '--bogus', '--json'], { expectStatus: 2 });
  assert.equal(unknownOption.error.code, 'CLI_USAGE');

  const missingProject = runJson(['export-ass', path.join(tmpRoot, 'errors', 'missing.pomchat'), '-o', path.join(tmpRoot, 'errors', 'x.ass'), '--json'], { expectStatus: 1 });
  assert.equal(missingProject.error.code, 'PROJECT_NOT_FOUND');

  const badShape = writeProject('errors/bad-shape.pomchat', {
    projectTitle: 'Bad', fps: 30, dimensions: { width: 640, height: 360 }, exportRange: { start: 0, end: 2 },
    speakers: [], content: [],
  });
  const badShapeJson = runJson(['export-ass', badShape, '-o', path.join(tmpRoot, 'errors', 'bad.ass'), '--json'], { expectStatus: 1 });
  assert.equal(badShapeJson.error.code, 'PROJECT_INVALID_TYPE');

  const dir = path.join(tmpRoot, 'errors', 'out-dir');
  fs.mkdirSync(dir, { recursive: true });
  const outputDir = runJson(['export-ass', project, '-o', dir, '--json'], { expectStatus: 1 });
  assert.equal(outputDir.error.code, 'CLI_OUTPUT_WRITE_FAILED');
  assert.equal(fs.readdirSync(path.join(tmpRoot, 'errors')).some((name) => name.includes('.part')), false, 'failed write cleans temp file');

  const nested = path.join(tmpRoot, 'errors', 'deep', 'nested', 'out.ass');
  const ok = runJson(['export-ass', project, '-o', nested, '--json']);
  assert.equal(ok.ok, true);
  assert.ok(fs.existsSync(nested));
});
