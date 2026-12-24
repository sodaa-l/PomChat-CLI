#!/usr/bin/env node
// Independent QA acceptance for `pomchat snapshot` (bubble long-image) + ui.bubbleSnapshot* style fields.
// Run: node scripts/qa-snapshot-acceptance.mjs   (uses fixtures/snapshot read-only + copies; isolated cache)
// Writes only under .tmp/qa/final2/snapshot. Uses system ffmpeg to decode PNG pixels for RGBA/alpha checks.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'bin', 'pomchat.mjs');
const workDir = path.join(root, '.tmp', 'qa', 'final2', 'snapshot');
const cacheDir = path.join(root, '.tmp', 'qa', 'final2', 'cache');
const outDir = path.join(workDir, 'out');
const fixtureDir = path.join(root, 'fixtures', 'snapshot');
const fixtureProject = path.join(fixtureDir, 'mini.pomchat');
const copyDir = path.join(workDir, 'fixture-copy');
const copyProject = path.join(copyDir, 'mini.pomchat');
fs.rmSync(outDir, { recursive: true, force: true });
fs.rmSync(copyDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(cacheDir, { recursive: true });
fs.cpSync(fixtureDir, copyDir, { recursive: true });

const results = [];
const metrics = {};
const pass = (name, note = '') => { results.push({ status: 'PASS', name }); console.log(`  PASS  ${name}${note ? ` (${note})` : ''}`); };
const fail = (name, error) => {
  const message = error instanceof Error ? error.message : String(error);
  results.push({ status: 'FAIL', name, error: message });
  console.log(`  FAIL  ${name}\n        ${message.split('\n').slice(0, 6).join(' | ')}`);
};
const check = (name, fn) => {
  const t = Date.now();
  try { const note = fn(); pass(name, note || `${Date.now() - t}ms`); } catch (e) { fail(name, e); }
};
const runCli = (args, expectedStatus = 0) => {
  const t = Date.now();
  const res = spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8', timeout: 180000, env: { ...process.env, POMCHAT_CACHE_DIR: cacheDir } });
  if (res.error) throw res.error;
  const durationMs = Date.now() - t;
  assert.equal(res.status, expectedStatus, `pomchat ${args.join(' ')} -> exit ${res.status} (expected ${expectedStatus})\nstdout: ${res.stdout.slice(0, 700)}\nstderr: ${res.stderr.slice(0, 300)}`);
  let json = null;
  if (args.includes('--json')) {
    const text = (res.stdout || '').trim();
    assert.ok(text.startsWith('{') && text.endsWith('}'), `expected single JSON stdout for ${args.join(' ')}:\n${res.stdout.slice(0, 400)}`);
    json = JSON.parse(text);
  }
  return { res, json, durationMs, args };
};
const md5 = (file) => crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex');
const pngInfo = (file) => {
  const b = fs.readFileSync(file);
  assert.equal(b.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${file}: PNG signature`);
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20), bitDepth: b[24], colorType: b[25], bytes: b.length };
};
const rawPixels = (file) => {
  const info = pngInfo(file);
  const res = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'], { maxBuffer: 128 * 1024 * 1024 });
  assert.equal(res.status, 0, `ffmpeg decode failed for ${file}: ${res.stderr?.toString().slice(0, 300)}`);
  const data = res.stdout;
  assert.equal(data.length, info.width * info.height * 4, `unexpected raw size ${data.length}`);
  const stats = (buf = data) => {
    const px = info.width * info.height;
    let min = 255, max = 0, zero = 0, full = 0, rgbSum = 0;
    for (let i = 0; i < px; i += 1) {
      const o = i * 4;
      rgbSum += (buf[o] + buf[o + 1] + buf[o + 2]) / 3;
      const a = buf[o + 3];
      if (a < min) min = a;
      if (a > max) max = a;
      if (a === 0) zero += 1;
      if (a === 255) full += 1;
    }
    return { alphaMin: min, alphaMax: max, transparentPct: +(zero / px * 100).toFixed(2), opaquePct: +(full / px * 100).toFixed(2), avgRgb: +(rgbSum / px).toFixed(2) };
  };
  const pixel = (x, y) => { const o = (y * info.width + x) * 4; return [data[o], data[o + 1], data[o + 2], data[o + 3]]; };
  return { info, stats: stats(), corner: pixel(0, 0), center: pixel(Math.floor(info.width / 2), Math.floor(info.height / 2)) };
};
const snapshot = (name, project, extra = []) => {
  const out = path.join(outDir, `${name}.png`);
  const r = runCli(['snapshot', project, '-o', out, ...extra, '--json']);
  metrics[name] = r.durationMs;
  assert.equal(r.json.ok, true, `${name}: ok`);
  assert.equal(r.json.command, 'snapshot');
  assert.equal(r.json.success, true);
  assert.equal(r.json.outputPath, out);
  assert.ok(fs.existsSync(out), `${name}: output missing`);
  return { ...r, out, md5: md5(out), png: rawPixels(out) };
};

console.log('== 1. Snapshot help + base project mode ==');
let base = null;
check('snapshot --help (human + --json) exit 0 and list options', () => {
  const human = runCli(['snapshot', '--help']);
  assert.match(human.res.stdout, /pomchat snapshot <project\.pomchat> -o <output\.png>/);
  for (const opt of ['--range', '--limit', '--exclude-annotations', '--background-mode', '--background-color', '--custom-background', '--background-sizing', '--tile-align', '--background-blur', '--background-brightness', '--side-padding', '--bubble-width', '--scale', '--json']) {
    assert.ok(human.res.stdout.includes(opt), `help missing ${opt}`);
  }
  const hj = runCli(['snapshot', '--help', '--json']);
  assert.equal(hj.json.ok, true);
  assert.equal(hj.json.command, 'help');
  assert.ok(typeof hj.json.help === 'string' && hj.json.help.includes('pomchat snapshot'));
});

check('project mode renders 512-wide RGB PNG with contract JSON fields and 5 subtitles', () => {
  base = snapshot('project', fixtureProject);
  const j = base.json;
  assert.equal(j.width, 512);
  assert.equal(j.height, base.png.info.height);
  assert.equal(j.snapshotWidth, 512);
  assert.equal(j.snapshotHeight, j.height);
  assert.equal(j.exportScale, 1);
  assert.equal(j.contentWidth, 432);
  assert.equal(j.canvasWidth, 480);
  assert.equal(j.subtitleCount, 5);
  assert.equal(j.subtitles.length, 5);
  assert.deepEqual(j.subtitles.map((s) => [s.speaker, s.isAnnotation]), [['A', false], ['B', false], ['ANNOTATION', true], ['A', false], ['B', false]]);
  assert.equal(j.range, null);
  assert.equal(j.limit, 100);
  assert.deepEqual(j.style, {
    backgroundMode: 'project', backgroundColor: '#0F172A', customBackgroundImage: '',
    backgroundImageSizing: 'fit-width', tileAlign: 'center', backgroundBlur: 8, backgroundBrightness: 1,
    sidePadding: 40, bubbleWidthPercent: 70, exportScale: 1,
  });
  assert.ok(j.backgroundImageSrc.endsWith(path.join('assets', 'background.png')));
  assert.deepEqual(j.warnings, []);
  assert.ok(j.elapsedMs > 0);
  assert.equal(base.png.info.colorType, 2, 'project opaque PNG expected RGB colorType 2');
  assert.equal(base.png.info.bitDepth, 8);
  assert.equal(base.png.stats.alphaMin, 255);
  assert.equal(base.png.stats.transparentPct, 0);
  assert.ok(base.png.info.bytes > 10000);
  return `512x${j.height} colorType=${base.png.info.colorType} md5=${base.md5.slice(0, 10)}`;
});

check('--json before command produces the same JSON contract and pixel-identical PNG', () => {
  const out = path.join(outDir, 'project-prejson.png');
  const r = runCli(['--json', 'snapshot', fixtureProject, '-o', out]);
  metrics.prejson = r.durationMs;
  assert.equal(r.json.ok, true);
  assert.equal(r.json.command, 'snapshot');
  assert.equal(r.json.width, base.json.width);
  assert.equal(r.json.height, base.json.height);
  assert.equal(r.json.subtitleCount, 5);
  assert.equal(r.json.outputPath, out);
  assert.equal(md5(out), base.md5);
});

console.log('== 2. Background modes (transparent / solid / custom-image sizing) ==');
check('transparent mode outputs RGBA PNG with real alpha=0 pixels', () => {
  const t = snapshot('transparent', fixtureProject, ['--background-mode', 'transparent']);
  assert.equal(t.json.style.backgroundMode, 'transparent');
  assert.equal(t.json.width, base.json.width);
  assert.equal(t.json.height, base.json.height);
  assert.equal(t.png.info.colorType, 6, 'transparent PNG must be RGBA (colorType 6)');
  assert.equal(t.png.stats.alphaMin, 0);
  assert.equal(t.png.stats.alphaMax, 255);
  assert.ok(t.png.stats.transparentPct > 20, `transparentPct=${t.png.stats.transparentPct}`);
  assert.equal(t.png.corner[3], 0, 'top-left corner alpha should be 0');
  assert.notEqual(t.md5, base.md5);
  return `colorType=6 transparent=${t.png.stats.transparentPct}% md5=${t.md5.slice(0, 10)}`;
});

check('solid mode fills exact requested color and stays opaque', () => {
  const s = snapshot('solid', fixtureProject, ['--background-mode', 'solid', '--background-color', '#112233']);
  assert.equal(s.json.style.backgroundMode, 'solid');
  assert.equal(String(s.json.style.backgroundColor).toLowerCase(), '#112233');
  assert.equal(s.json.width, base.json.width);
  assert.equal(s.json.height, base.json.height);
  assert.deepEqual(s.png.corner, [17, 34, 51, 255]);
  assert.equal(s.png.stats.alphaMin, 255);
  assert.equal(s.png.stats.transparentPct, 0);
  assert.notEqual(s.md5, base.md5);
  return `corner=${s.png.corner.join(',')} md5=${s.md5.slice(0, 10)}`;
});

check('custom-image fit-width vs tile-left vs tile-center differ in pixels with same dimensions', () => {
  const common = ['--background-mode', 'custom-image', '--custom-background', 'assets/background.png', '--range', '0-2'];
  const fit = snapshot('custom-fit', fixtureProject, [...common, '--background-sizing', 'fit-width']);
  const left = snapshot('custom-tile-left', fixtureProject, [...common, '--background-sizing', 'tile', '--tile-align', 'left']);
  const center = snapshot('custom-tile-center', fixtureProject, [...common, '--background-sizing', 'tile', '--tile-align', 'center']);
  for (const r of [fit, left, center]) {
    assert.equal(r.json.subtitleCount, 3, 'range 0-2 should select 3 subtitles');
    assert.deepEqual(r.json.range, { start: 0, end: 2 });
    assert.deepEqual(r.json.warnings, []);
    assert.equal(r.json.width, 512);
    assert.equal(r.json.height, fit.json.height);
    assert.ok(r.json.height < base.json.height, 'range-filtered snapshot should be shorter than full 5-subtitle image');
  }
  assert.equal(fit.json.style.customBackgroundImage, 'assets/background.png');
  assert.equal(fit.json.style.backgroundImageSizing, 'fit-width');
  assert.equal(left.json.style.backgroundImageSizing, 'tile');
  assert.equal(left.json.style.tileAlign, 'left');
  assert.equal(center.json.style.tileAlign, 'center');
  assert.equal(new Set([fit.md5, left.md5, center.md5]).size, 3, `fit/left/center should all differ: ${fit.md5} ${left.md5} ${center.md5}`);
  return `h=${fit.json.height} md5 ${fit.md5.slice(0, 8)}/${left.md5.slice(0, 8)}/${center.md5.slice(0, 8)}`;
});

console.log('== 3. Blur / brightness pixel effects ==');
check('background blur 0 vs 24 changes pixels; brightness 0.4 vs 1.8 changes pixels and luminance', () => {
  const baseArgs = ['--range', '0-2'];
  const blur0 = snapshot('blur-0', fixtureProject, [...baseArgs, '--background-blur', '0']);
  const blur24 = snapshot('blur-24', fixtureProject, [...baseArgs, '--background-blur', '24']);
  const dark = snapshot('bright-0.4', fixtureProject, [...baseArgs, '--background-brightness', '0.4']);
  const bright = snapshot('bright-1.8', fixtureProject, [...baseArgs, '--background-brightness', '1.8']);
  assert.equal(blur0.json.style.backgroundBlur, 0);
  assert.equal(blur24.json.style.backgroundBlur, 24);
  assert.equal(dark.json.style.backgroundBrightness, 0.4);
  assert.equal(bright.json.style.backgroundBrightness, 1.8);
  assert.notEqual(blur0.md5, blur24.md5, 'blur 0 vs 24 md5 must differ');
  assert.notEqual(dark.md5, bright.md5, 'brightness 0.4 vs 1.8 md5 must differ');
  assert.ok(bright.png.stats.avgRgb > dark.png.stats.avgRgb + 5, `avgRgb bright=${bright.png.stats.avgRgb} dark=${dark.png.stats.avgRgb}`);
  assert.equal(blur0.json.width, blur24.json.width);
  return `blur ${blur0.md5.slice(0, 8)}/${blur24.md5.slice(0, 8)}; avgRgb dark=${dark.png.stats.avgRgb} bright=${bright.png.stats.avgRgb}`;
});

console.log('== 4. Style persistence, CLI precedence, --scale ==');
check('style set ui.bubbleSnapshot* persists (solid color + scale 1.5); snapshot uses it and CLI overrides it', () => {
  const before = fs.readFileSync(copyProject, 'utf8');
  const set1 = runCli(['style', 'set', copyProject, 'ui.bubbleSnapshotBackgroundMode', 'solid', '--json']);
  assert.equal(set1.json.ok, true);
  assert.equal(set1.json.valid, true);
  assert.deepEqual(set1.json.warnings, []);
  const set2 = runCli(['style', 'set', copyProject, 'ui.bubbleSnapshotBackgroundColor', '#0F766E', '--json']);
  assert.equal(set2.json.ok, true);
  assert.equal(set2.json.valid, true);
  const set3 = runCli(['style', 'set', copyProject, 'ui.bubbleSnapshotExportScale', '1.5', '--json']);
  assert.equal(set3.json.ok, true);
  assert.equal(set3.json.valid, true);
  assert.deepEqual(set3.json.warnings, []);
  const val = runCli(['validate', copyProject, '--json']);
  assert.equal(val.json.valid, true, JSON.stringify(val.json.errors));
  const list = runCli(['style', 'list', copyProject, '--domain', 'snapshot', '--json']);
  assert.equal(list.json.items.length, 10);
  const item = (p) => list.json.items.find((i) => i.path === p);
  assert.equal(item('ui.bubbleSnapshotBackgroundMode').explicit, true);
  assert.equal(item('ui.bubbleSnapshotBackgroundMode').value, 'solid');
  assert.equal(item('ui.bubbleSnapshotBackgroundColor').value, '#0F766E');
  assert.equal(item('ui.bubbleSnapshotExportScale').value, 1.5);
  assert.equal(list.json.items.filter((i) => i.explicit).length, 3);
  const get = runCli(['style', 'get', copyProject, 'ui.bubbleSnapshotBackgroundMode', '--effective', '--json']);
  assert.equal(get.json.value, 'solid');
  assert.equal(get.json.explicitValue, 'solid');
  const persisted = snapshot('persisted-solid-scale', copyProject, []);
  assert.equal(persisted.json.style.backgroundMode, 'solid');
  assert.equal(String(persisted.json.style.backgroundColor).toLowerCase(), '#0f766e');
  assert.equal(persisted.json.exportScale, 1.5);
  assert.equal(persisted.json.snapshotWidth, 512);
  assert.equal(persisted.json.width, Math.round(512 * 1.5));
  assert.equal(persisted.json.height, Math.round(base.json.height * 1.5));
  assert.equal(persisted.png.info.width, persisted.json.width);
  assert.equal(persisted.png.info.height, persisted.json.height);
  assert.deepEqual(persisted.png.corner, [15, 118, 110, 255]);
  assert.equal(persisted.png.stats.alphaMin, 255);

  const overridden = snapshot('cli-override', copyProject, ['--background-mode', 'transparent', '--scale', '1', '--background-color', '#000000']);
  assert.equal(overridden.json.style.backgroundMode, 'transparent');
  assert.equal(overridden.json.exportScale, 1);
  assert.equal(overridden.json.width, 512);
  assert.equal(overridden.json.height, base.json.height);
  assert.equal(overridden.png.info.colorType, 6);
  assert.equal(overridden.png.stats.alphaMin, 0);
  assert.ok(overridden.png.stats.transparentPct > 20);
  assert.notEqual(overridden.md5, persisted.md5);
  assert.deepEqual(overridden.json.style.backgroundColor?.toLowerCase?.(), '#000000');
  assert.notEqual(fs.readFileSync(copyProject, 'utf8'), before, 'style set should have modified the copied project');
  return `persisted ${persisted.json.width}x${persisted.json.height} corner=${persisted.png.corner.join(',')}; override 512x${overridden.json.height} RGBA`;
});

console.log('== 5. Selection: --range / --exclude-annotations ==');
check('--range 0-1 selects overlapping subtitles and is shorter; --exclude-annotations drops annotation', () => {
  const ranged = snapshot('range-0-1', fixtureProject, ['--range', '0-1']);
  assert.equal(ranged.json.subtitleCount, 2);
  assert.deepEqual(ranged.json.range, { start: 0, end: 1 });
  assert.deepEqual(ranged.json.subtitles.map((s) => s.speaker), ['A', 'B']);
  assert.equal(ranged.json.width, 512);
  assert.ok(ranged.json.height < base.json.height);
  const noAnno = snapshot('exclude-annotations', fixtureProject, ['--exclude-annotations']);
  assert.equal(noAnno.json.subtitleCount, 4);
  assert.ok(noAnno.json.subtitles.every((s) => s.speaker !== 'ANNOTATION' && s.isAnnotation === false));
  assert.ok(noAnno.json.height < base.json.height);
  assert.notEqual(noAnno.md5, base.md5);
  return `range h=${ranged.json.height}; exclude h=${noAnno.json.height}`;
});

console.log('== 6. Error paths / exit codes / JSON envelopes ==');
check('snapshot error matrix: SNAPSHOT_* codes, CLI_USAGE exit 2, no output/.part leftovers', () => {
  const never = path.join(outDir, 'never.png');
  const errCases = [
    ['limit-too-small', ['snapshot', fixtureProject, '-o', never, '--limit', '2', '--json'], 1, 'SNAPSHOT_TOO_MANY_SUBTITLES', (j) => { assert.equal(j.error.selectedCount, 5); assert.equal(j.error.limit, 2); assert.equal(j.error.maxLimit, 100); }],
    ['limit-zero', ['snapshot', fixtureProject, '-o', never, '--limit', '0', '--json'], 1, 'SNAPSHOT_INVALID_LIMIT'],
    ['limit-101', ['snapshot', fixtureProject, '-o', never, '--limit', '101', '--json'], 1, 'SNAPSHOT_INVALID_LIMIT'],
    ['limit-fraction', ['snapshot', fixtureProject, '-o', never, '--limit', '1.5', '--json'], 2, 'CLI_USAGE'],
    ['limit-abc', ['snapshot', fixtureProject, '-o', never, '--limit', 'abc', '--json'], 2, 'CLI_USAGE'],
    ['empty-range', ['snapshot', fixtureProject, '-o', never, '--range', '10-12', '--json'], 1, 'SNAPSHOT_EMPTY'],
    ['bad-range-syntax', ['snapshot', fixtureProject, '-o', never, '--range', 'bad', '--json'], 2, 'CLI_USAGE'],
    ['bad-range-inverted', ['snapshot', fixtureProject, '-o', never, '--range', '3-2', '--json'], 2, 'CLI_USAGE'],
    ['unknown-mode', ['snapshot', fixtureProject, '-o', never, '--background-mode', 'bogus', '--json'], 1, 'SNAPSHOT_INVALID_STYLE', (j) => { assert.equal(j.error.path, 'ui.bubbleSnapshotBackgroundMode'); assert.equal(j.error.value, 'bogus'); }],
    ['scale-out-of-range', ['snapshot', fixtureProject, '-o', never, '--scale', '9', '--json'], 1, 'SNAPSHOT_INVALID_STYLE', (j) => { assert.equal(j.error.path, 'ui.bubbleSnapshotExportScale'); }],
    ['jpg-output', ['snapshot', fixtureProject, '-o', path.join(outDir, 'never.jpg'), '--json'], 1, 'SNAPSHOT_INVALID_OUTPUT'],
    ['missing-output', ['snapshot', fixtureProject, '--json'], 2, 'CLI_USAGE'],
    ['unknown-option', ['snapshot', fixtureProject, '-o', never, '--bogus', '--json'], 2, 'CLI_USAGE'],
    ['unknown-project', ['snapshot', path.join(workDir, 'nope.pomchat'), '-o', never, '--json'], 1, 'PROJECT_NOT_FOUND'],
    ['json-before-error', ['--json', 'snapshot', fixtureProject, '-o', path.join(outDir, 'never.jpg')], 1, 'SNAPSHOT_INVALID_OUTPUT'],
  ];
  for (const [label, args, expectedExit, expectedCode, extra] of errCases) {
    const r = runCli(args, expectedExit);
    assert.equal(r.json.ok, false, label);
    assert.equal(r.json.command, 'snapshot', label);
    assert.equal(r.json.error.code, expectedCode, `${label}: ${JSON.stringify(r.json.error)}`);
    assert.equal(typeof r.json.error.message, 'string', label);
    if (extra) extra(r.json);
    assert.equal(r.res.stderr, '', `${label}: stderr must be empty in --json`);
  }
  assert.equal(fs.existsSync(never), false);
  assert.equal(fs.existsSync(path.join(outDir, 'never.jpg')), false);
  const leftovers = fs.readdirSync(outDir).filter((n) => n.includes('.part') || n.startsWith('never'));
  assert.deepEqual(leftovers, []);

  // empty content project
  const emptyDoc = JSON.parse(fs.readFileSync(fixtureProject, 'utf8'));
  emptyDoc.content = [];
  emptyDoc.projectId = 'empty-snapshot';
  const emptyFile = path.join(copyDir, 'empty.pomchat');
  fs.writeFileSync(emptyFile, JSON.stringify(emptyDoc, null, 2) + '\n');
  const empty = runCli(['snapshot', emptyFile, '-o', path.join(outDir, 'empty.png'), '--json'], 1);
  assert.equal(empty.json.error.code, 'SNAPSHOT_EMPTY');
  assert.equal(fs.existsSync(path.join(outDir, 'empty.png')), false);
  return `${errCases.length} error cases + empty content`;
});

// Docs cross-check for new snapshot surface
check('README / AGENT_GUIDE / STYLE_REFERENCE / decisions 11-12 align with observed behavior', () => {
  const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
  const readme = read('README.md');
  const guide = read('docs/AGENT_GUIDE.md');
  const ref = read('docs/STYLE_REFERENCE.md');
  const d11 = read('docs/decisions/11-ass-style-mapping.md');
  const d12 = read('docs/decisions/12-bubble-snapshot.md');
  for (const t of [readme, guide, ref, d11, d12]) assert.ok(t.length > 1000);
  for (const opt of ['--background-mode', '--background-color', '--custom-background', '--background-sizing', '--tile-align', '--background-blur', '--background-brightness', '--side-padding', '--bubble-width', '--scale', '--exclude-annotations', '--limit']) {
    assert.ok(readme.includes(opt), `README missing snapshot option ${opt}`);
    assert.ok(d12.includes(opt), `decision 12 missing option ${opt}`);
  }
  for (const code of ['SNAPSHOT_INVALID_OUTPUT', 'SNAPSHOT_EMPTY', 'SNAPSHOT_INVALID_STYLE', 'SNAPSHOT_TOO_MANY_SUBTITLES', 'SNAPSHOT_INVALID_LIMIT', 'SNAPSHOT_TOO_LARGE']) {
    assert.ok(readme.includes(code), `README missing ${code}`);
    assert.ok(guide.includes(code), `AGENT_GUIDE missing ${code}`);
    assert.ok(d12.includes(code), `decision 12 missing ${code}`);
  }
  for (const code of ['SUBS_NO_STYLES', 'EXPORT_ASS_SKIPPED_CONTENT', 'SUBS_MULTIPLE_ASS_STYLES', 'SUBS_UNKNOWN_ASS_STYLE']) {
    assert.ok(readme.includes(code), `README missing ${code}`);
    assert.ok(d11.includes(code), `decision 11 missing ${code}`);
  }
  assert.ok(d11.includes('export-ass') && d11.includes('--ass-styles'));
  assert.ok(d12.includes('141') && d12.includes('ui.bubbleSnapshotBackgroundMode'));
  assert.ok(ref.includes('目录版本：`1.0.0`；样式字段 141 项 + Markdown 语法 7 条。'));
  assert.ok(ref.includes('## 气泡长图 (ui.bubbleSnapshot*)'));
  assert.equal(ref.includes('明确排除气泡长图'), false);
});

fs.writeFileSync(path.join(workDir, 'results.json'), `${JSON.stringify({ metrics, results }, null, 2)}\n`, 'utf8');
const counts = results.reduce((acc, r) => { acc[r.status] = (acc[r.status] || 0) + 1; return acc; }, {});
console.log(`\n== Summary ==\nPASS ${counts.PASS || 0}, FAIL ${counts.FAIL || 0}`);
if (counts.FAIL) for (const r of results.filter((x) => x.status === 'FAIL')) console.log(`  - ${r.name}: ${r.error.split('\n')[0]}`);
console.log('Metrics (ms):', JSON.stringify(metrics));
process.exitCode = counts.FAIL ? 1 : 0;
