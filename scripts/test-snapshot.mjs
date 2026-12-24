// Bubble snapshot (long image) tests: selection/style/error contracts + real small PNG renders
// via the headless snapshot engine (transparent / solid / project / custom-image, exportScale,
// blur/brightness, range, limit/empty/too-large/unknown-mode errors) and the CLI handler module.
// Run: node --test scripts/test-snapshot.mjs   (requires `npm run build` first)
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixtureDir = path.join(root, 'fixtures', 'snapshot');
const fixtureProject = path.join(fixtureDir, 'mini.pomchat');
const tmpRoot = path.join(root, '.tmp', 'snapshot', 'tests');
const cacheDir = path.join(root, '.tmp', 'snapshot', 'tests-cache');
fs.rmSync(tmpRoot, { recursive: true, force: true });
fs.mkdirSync(tmpRoot, { recursive: true });
fs.mkdirSync(cacheDir, { recursive: true });
process.env.POMCHAT_CACHE_DIR = cacheDir;

// Bundle the TS modules once so tests call the exact source API without duplicating logic.
const helperPath = path.join(tmpRoot, 'snapshot-helper.mjs');
await build({
  stdin: {
    contents: [
      "export { loadProject } from './src/core/project.ts';",
      "export { renderSnapshot, selectSnapshotSubtitles, resolveSnapshotStyle, SNAPSHOT_STYLE_DEFAULTS, SNAPSHOT_MAX_SUBTITLES, SNAPSHOT_MAX_OUTPUT_SIDE, SNAPSHOT_MAX_OUTPUT_PIXELS } from './src/core/snapshot.ts';",
      "export { runSnapshotCli, SNAPSHOT_HELP_TEXT } from './src/cli/snapshot-commands.ts';",
      "export { ExportCancelledError } from './src/core/export.ts';",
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
const api = await import(`${pathToFileURL(helperPath).href}?t=${Date.now()}`);
const {
  loadProject,
  renderSnapshot,
  selectSnapshotSubtitles,
  resolveSnapshotStyle,
  SNAPSHOT_STYLE_DEFAULTS,
  SNAPSHOT_MAX_SUBTITLES,
  SNAPSHOT_MAX_OUTPUT_SIDE,
  SNAPSHOT_MAX_OUTPUT_PIXELS,
  runSnapshotCli,
  SNAPSHOT_HELP_TEXT,
  ExportCancelledError,
} = api;

// ---------------------------------------------------------------------------
// PNG decode / pixel helpers (pure Node, no external deps)
// ---------------------------------------------------------------------------
const decodePng = (buffer) => {
  assert.equal(buffer.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'expected PNG data');
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }
  assert.equal(bitDepth, 8, 'expected 8-bit PNG');
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  assert.ok(channels, `unsupported PNG color type ${colorType}`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const rows = [];
  let rawOffset = 0;
  let previous = Buffer.alloc(stride);
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y += 1) {
    const filter = raw[rawOffset];
    rawOffset += 1;
    const line = Buffer.from(raw.subarray(rawOffset, rawOffset + stride));
    rawOffset += stride;
    for (let i = 0; i < stride; i += 1) {
      const left = i >= channels ? line[i - channels] : 0;
      const up = previous[i];
      const upLeft = i >= channels ? previous[i - channels] : 0;
      let value = 0;
      if (filter === 1) value = left;
      else if (filter === 2) value = up;
      else if (filter === 3) value = (left + up) >> 1;
      else if (filter === 4) value = paeth(left, up, upLeft);
      else assert.equal(filter, 0, `unsupported PNG filter ${filter}`);
      line[i] = (line[i] + value) & 0xff;
    }
    rows.push(line);
    previous = line;
  }
  return { width, height, channels, data: Buffer.concat(rows) };
};

const analyzePng = (file) => {
  const buffer = fs.readFileSync(file);
  const image = decodePng(buffer);
  const pixels = image.width * image.height;
  let transparent = 0;
  let opaque = 0;
  let alphaMin = 255;
  let alphaMax = 0;
  let rgbSum = 0;
  for (let i = 0; i < pixels; i += 1) {
    const o = i * image.channels;
    rgbSum += (image.data[o] + image.data[o + 1] + image.data[o + 2]) / 3;
    if (image.channels === 4) {
      const alpha = image.data[o + 3];
      if (alpha < alphaMin) alphaMin = alpha;
      if (alpha > alphaMax) alphaMax = alpha;
      if (alpha === 0) transparent += 1;
      if (alpha === 255) opaque += 1;
    } else {
      opaque += 1;
    }
  }
  const pixelAt = (x, y) => {
    const o = (y * image.width + x) * image.channels;
    return {
      r: image.data[o],
      g: image.data[o + 1],
      b: image.data[o + 2],
      a: image.channels === 4 ? image.data[o + 3] : 255,
    };
  };
  return {
    width: image.width,
    height: image.height,
    channels: image.channels,
    transparentPct: (transparent / pixels) * 100,
    opaquePct: (opaque / pixels) * 100,
    alphaMin,
    alphaMax,
    avgRgb: rgbSum / pixels,
    pixelAt,
    sha256: crypto.createHash('sha256').update(buffer).digest('hex'),
  };
};

const toAbsAsset = (value) => {
  if (typeof value !== 'string' || !value.startsWith('assets/')) return value;
  return path.join(fixtureDir, value);
};
const materializeProject = (name, mutate) => {
  const doc = JSON.parse(fs.readFileSync(fixtureProject, 'utf8'));
  if (mutate) mutate(doc);
  // Make asset paths absolute so the temp project can live under .tmp/.
  doc.background.image = toAbsAsset(doc.background.image);
  for (const speaker of Object.values(doc.speakers || {})) {
    if (speaker && typeof speaker.avatar === 'string' && speaker.avatar) speaker.avatar = toAbsAsset(speaker.avatar);
  }
  const file = path.join(tmpRoot, `${name}.pomchat`);
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
  return file;
};

const loadFixture = (mutate) => loadProject(materializeProject(`fixture-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, mutate), { requireAudio: false });

const outPath = (name) => path.join(tmpRoot, name);

const renderPng = async (name, project, options) => {
  const file = outPath(name);
  const result = await renderSnapshot(project, { outputPath: file, ...options });
  const stats = analyzePng(file);
  return { result, stats, file };
};

// ---------------------------------------------------------------------------
// 1. Selection / style / limits (no rendering)
// ---------------------------------------------------------------------------
test('snapshot style defaults/overrides and subtitle selection rules', () => {
  const project = loadFixture();
  assert.deepEqual(resolveSnapshotStyle(project), SNAPSHOT_STYLE_DEFAULTS);
  assert.deepEqual(SNAPSHOT_STYLE_DEFAULTS, {
    backgroundMode: 'project',
    backgroundColor: '#0F172A',
    customBackgroundImage: '',
    backgroundImageSizing: 'fit-width',
    tileAlign: 'center',
    backgroundBlur: 8,
    backgroundBrightness: 1,
    sidePadding: 40,
    bubbleWidthPercent: 70,
    exportScale: 1,
  });
  assert.equal(SNAPSHOT_MAX_SUBTITLES, 100);
  assert.equal(SNAPSHOT_MAX_OUTPUT_SIDE, 16384);
  assert.equal(SNAPSHOT_MAX_OUTPUT_PIXELS, 64_000_000);

  const withUi = loadFixture((doc) => {
    doc.ui = {
      bubbleSnapshotBackgroundMode: 'solid',
      bubbleSnapshotBackgroundColor: '#123456',
      bubbleSnapshotExportScale: 1.5,
      bubbleSnapshotBackgroundBlur: 12,
    };
  });
  const fromUi = resolveSnapshotStyle(withUi);
  assert.equal(fromUi.backgroundMode, 'solid');
  assert.equal(fromUi.backgroundColor, '#123456');
  assert.equal(fromUi.exportScale, 1.5);
  assert.equal(fromUi.backgroundBlur, 12);
  const overridden = resolveSnapshotStyle(withUi, { backgroundMode: 'transparent', exportScale: 2 });
  assert.equal(overridden.backgroundMode, 'transparent');
  assert.equal(overridden.exportScale, 2);
  assert.equal(overridden.backgroundColor, '#123456', 'unspecified fields still come from project ui');

  // Selection: 5 visible content items (A, B, ANNOTATION, A, B).
  const all = selectSnapshotSubtitles(project);
  assert.equal(all.length, 5);
  assert.deepEqual(all.map((item) => item.index), [0, 1, 2, 3, 4]);
  assert.deepEqual(all.map((item) => item.speaker), ['A', 'B', 'ANNOTATION', 'A', 'B']);
  assert.equal(all.filter((item) => item.isAnnotation).length, 1);

  const ranged = selectSnapshotSubtitles(project, { range: { start: 0, end: 1 } });
  assert.deepEqual(ranged.map((item) => item.index), [0, 1], '0-1s overlaps A(0.2-1.2) and B(0.6-1.8)');
  const annotationOnly = selectSnapshotSubtitles(project, { range: { start: 1.9, end: 1.95 } });
  assert.deepEqual(annotationOnly.map((item) => item.speaker), ['ANNOTATION']);
  const noAnnotations = selectSnapshotSubtitles(project, { excludeAnnotations: true });
  assert.equal(noAnnotations.length, 4);
  assert.equal(noAnnotations.some((item) => item.isAnnotation), false);

  // Hidden subtitles are skipped.
  const hiddenProject = loadFixture((doc) => { doc.content[1].visible = false; });
  assert.equal(selectSnapshotSubtitles(hiddenProject).length, 4);

  // Limit errors.
  assert.throws(() => selectSnapshotSubtitles(project, { limit: 3 }), (error) => error.code === 'SNAPSHOT_TOO_MANY_SUBTITLES' && /exceeds --limit 3/.test(error.message));
  assert.throws(() => selectSnapshotSubtitles(project, { limit: 0 }), (error) => error.code === 'SNAPSHOT_INVALID_LIMIT');
  assert.throws(() => selectSnapshotSubtitles(project, { limit: 101 }), (error) => error.code === 'SNAPSHOT_INVALID_LIMIT');
  assert.throws(() => selectSnapshotSubtitles(project, { range: { start: 2, end: 1 } }), (error) => error.code === 'SNAPSHOT_INVALID_RANGE');
  assert.throws(() => selectSnapshotSubtitles(project, { range: { start: 3.8, end: 3.9 } }), (error) => error.code === 'SNAPSHOT_EMPTY');
  const emptyProject = loadFixture((doc) => { doc.content = []; });
  assert.throws(() => selectSnapshotSubtitles(emptyProject), (error) => error.code === 'SNAPSHOT_EMPTY' && /content\[\] is empty/.test(error.message));

  // Unknown style values are rejected with the catalog path.
  assert.throws(() => resolveSnapshotStyle(project, { backgroundMode: 'neon' }), (error) => error.code === 'SNAPSHOT_INVALID_STYLE' && error.path === 'ui.bubbleSnapshotBackgroundMode');
  assert.throws(() => resolveSnapshotStyle(project, { backgroundBlur: 51 }), (error) => error.code === 'SNAPSHOT_INVALID_STYLE' && error.path === 'ui.bubbleSnapshotBackgroundBlur');
  assert.throws(() => resolveSnapshotStyle(project, { backgroundColor: 'notacolor' }), (error) => error.code === 'SNAPSHOT_INVALID_STYLE' && error.path === 'ui.bubbleSnapshotBackgroundColor');
  assert.throws(() => resolveSnapshotStyle(project, { exportScale: '2' }), (error) => error.code === 'SNAPSHOT_INVALID_STYLE' && error.path === 'ui.bubbleSnapshotExportScale');
});

// ---------------------------------------------------------------------------
// 2. Fast validation-only errors
// ---------------------------------------------------------------------------
test('snapshot rejects bad output/empty/too-large/unknown-mode before rendering', async () => {
  const project = loadFixture();
  await assert.rejects(
    () => renderSnapshot(project, { outputPath: outPath('bad.jpg') }),
    (error) => error.code === 'SNAPSHOT_INVALID_OUTPUT',
  );
  await assert.rejects(
    () => renderSnapshot(loadFixture((doc) => { doc.content = []; }), { outputPath: outPath('empty.png') }),
    (error) => error.code === 'SNAPSHOT_EMPTY',
  );
  await assert.rejects(
    () => renderSnapshot(project, { outputPath: outPath('limit.png'), limit: 3 }),
    (error) => error.code === 'SNAPSHOT_TOO_MANY_SUBTITLES',
  );
  await assert.rejects(
    () => renderSnapshot(project, { outputPath: outPath('limit2.png'), limit: 150 }),
    (error) => error.code === 'SNAPSHOT_INVALID_LIMIT',
  );
  await assert.rejects(
    () => renderSnapshot(project, { outputPath: outPath('mode.png'), style: { backgroundMode: 'bogus' } }),
    (error) => error.code === 'SNAPSHOT_INVALID_STYLE' && error.path === 'ui.bubbleSnapshotBackgroundMode',
  );
  await assert.rejects(
    () => renderSnapshot(project, { outputPath: outPath('range.png'), range: { start: 3.8, end: 3.9 } }),
    (error) => error.code === 'SNAPSHOT_EMPTY',
  );
  // Preflight width guard: 6000px canvas + 160*2 side padding at 3x > 16384px.
  const huge = loadFixture((doc) => {
    doc.dimensions = { width: 6000, height: 400 };
    doc.chatLayout.paddingLeft = 0;
    doc.chatLayout.paddingRight = 0;
    doc.background.image = '';
  });
  await assert.rejects(
    () => renderSnapshot(huge, { outputPath: outPath('huge.png'), style: { exportScale: 3, sidePadding: 160 } }),
    (error) => error.code === 'SNAPSHOT_TOO_LARGE',
  );
  assert.equal(fs.existsSync(outPath('huge.png')), false);
  assert.deepEqual(fs.readdirSync(tmpRoot).filter((name) => name.includes('.part')), []);
});

// ---------------------------------------------------------------------------
// 3. Real renders: four background modes, scale, blur/brightness, range
// ---------------------------------------------------------------------------
test('renders project/solid/transparent/custom-image, exportScale, blur/brightness and range', async () => {
  const project = loadFixture();

  // project mode via the CLI handler module (also validates the JSON envelope + defaults).
  {
    let stdout = '';
    let stderr = '';
    const exitCode = await runSnapshotCli(['snapshot', fixtureProject, '-o', outPath('project.png'), '--json'], {
      stdout: { write: (text) => { stdout += text; } },
      stderr: { write: (text) => { stderr += text; } },
    });
    assert.equal(exitCode, 0, stderr);
    const envelope = JSON.parse(stdout);
    assert.equal(envelope.ok, true);
    assert.equal(envelope.command, 'snapshot');
    assert.equal(envelope.project, fixtureProject);
    assert.equal(envelope.outputPath, outPath('project.png'));
    assert.equal(envelope.subtitleCount, 5);
    assert.equal(envelope.limit, 100);
    assert.equal(envelope.style.backgroundMode, 'project');
    assert.equal(envelope.backgroundImageSrc, path.join(fixtureDir, 'assets', 'background.png'));
    assert.ok(envelope.width > 0 && envelope.height > 0);
    assert.equal(envelope.width, 512, 'contentWidth 432 + 2*40 side padding');
    assert.equal(envelope.exportScale, 1);
    assert.ok(envelope.elapsedMs > 0);
    assert.deepEqual(envelope.warnings, []);
    assert.deepEqual(Object.keys(envelope.subtitles[0]).sort(), ['end', 'index', 'isAnnotation', 'speaker', 'start']);
  }
  const projectStats = analyzePng(outPath('project.png'));
  const baseWidth = projectStats.width;
  const baseHeight = projectStats.height;
  assert.equal(baseWidth, 512);
  assert.ok(baseHeight > 150, `expected multi-bubble height, got ${baseHeight}`);
  assert.equal(projectStats.alphaMin, 255, 'project mode background is opaque');
  assert.equal(projectStats.transparentPct, 0);

  // solid mode: opaque exact background color in the padding area, same base size.
  const solid = await renderPng('solid.png', project, { style: { backgroundMode: 'solid', backgroundColor: '#112233' } });
  assert.equal(solid.result.width, baseWidth);
  assert.equal(solid.result.height, baseHeight);
  const corner = solid.stats.pixelAt(2, 2);
  assert.deepEqual({ r: corner.r, g: corner.g, b: corner.b, a: corner.a }, { r: 0x11, g: 0x22, b: 0x33, a: 255 });
  assert.equal(solid.stats.alphaMin, 255);
  assert.equal(solid.stats.channels, 3);
  assert.notEqual(solid.stats.sha256, projectStats.sha256);

  // exportScale 1.5: output dimensions = round(base * scale), larger canvas, different bytes.
  const scaled = await renderPng('solid-scale.png', project, { style: { backgroundMode: 'solid', backgroundColor: '#112233', exportScale: 1.5 } });
  assert.equal(scaled.result.exportScale, 1.5);
  assert.equal(scaled.result.snapshotWidth, 512);
  assert.equal(scaled.result.snapshotHeight, baseHeight);
  assert.equal(scaled.stats.width, Math.round(baseWidth * 1.5));
  assert.equal(scaled.stats.height, Math.round(baseHeight * 1.5));
  assert.notEqual(scaled.stats.sha256, solid.stats.sha256);

  // transparent mode: real alpha channel (RGBA), padding corners fully transparent.
  const transparent = await renderPng('transparent.png', project, { style: { backgroundMode: 'transparent' } });
  assert.equal(transparent.result.width, baseWidth);
  assert.equal(transparent.result.height, baseHeight);
  assert.equal(transparent.stats.channels, 4, 'transparent mode must produce an RGBA PNG');
  assert.equal(transparent.stats.alphaMin, 0);
  assert.equal(transparent.stats.alphaMax, 255);
  assert.ok(transparent.stats.transparentPct > 20, `expected >20% fully transparent pixels, got ${transparent.stats.transparentPct.toFixed(1)}%`);
  assert.ok(transparent.stats.opaquePct > 0.5, 'bubbles/text should contain opaque pixels');
  const tCorner = transparent.stats.pixelAt(2, 2);
  assert.equal(tCorner.a, 0, 'padding area must be transparent');
  const tPadding = transparent.stats.pixelAt(Math.floor(baseWidth / 2), baseHeight - 3);
  assert.equal(tPadding.a, 0, 'bottom padding must be transparent');
  assert.notEqual(transparent.stats.sha256, solid.stats.sha256);

  // custom-image: tile (left aligned) vs fit-width differ; tile repeats the 96x48 logo from the left.
  const logo = path.join(fixtureDir, 'assets', 'logo.png');
  const tile = await renderPng('custom-tile.png', project, {
    style: { backgroundMode: 'custom-image', customBackgroundImage: logo, backgroundImageSizing: 'tile', tileAlign: 'left', backgroundBlur: 0 },
  });
  const fit = await renderPng('custom-fit.png', project, {
    style: { backgroundMode: 'custom-image', customBackgroundImage: logo, backgroundImageSizing: 'fit-width', backgroundBlur: 0 },
  });
  assert.equal(tile.stats.width, baseWidth);
  assert.equal(fit.stats.width, baseWidth);
  assert.notEqual(tile.stats.sha256, fit.stats.sha256, 'tile vs fit-width must differ');
  // Logo is a 2-color checkerboard (24px cells): at (320, 100) tile lands on color B, fit-width on color A.
  const tilePixel = tile.stats.pixelAt(320, 100);
  const fitPixel = fit.stats.pixelAt(320, 100);
  assert.ok(tilePixel.b > tilePixel.r, 'tile pixel at (320,100) should be the indigo logo cell');
  assert.ok(fitPixel.b > fitPixel.r && fitPixel.g > fitPixel.r, 'fit-width pixel at (320,100) should be the cyan logo cell');
  assert.ok(Math.abs(tilePixel.r - fitPixel.r) > 20 || Math.abs(tilePixel.g - fitPixel.g) > 20, 'tile/fit pixels should differ');
  // tileAlign left vs center changes pixels too.
  const tileCenter = await renderPng('custom-tile-center.png', project, {
    style: { backgroundMode: 'custom-image', customBackgroundImage: logo, backgroundImageSizing: 'tile', tileAlign: 'center', backgroundBlur: 0 },
  });
  assert.notEqual(tileCenter.stats.sha256, tile.stats.sha256, 'tileAlign left vs center must differ');

  // blur: project background blur 8 (default) vs 24 must differ.
  const blur24 = await renderPng('project-blur24.png', project, { style: { backgroundBlur: 24 } });
  assert.notEqual(blur24.stats.sha256, projectStats.sha256, 'blur 24 vs default blur 8 must differ');
  // brightness: darker vs brighter background image changes average luminance.
  const dark = await renderPng('project-bright04.png', project, { style: { backgroundBlur: 0, backgroundBrightness: 0.4 } });
  const bright = await renderPng('project-bright18.png', project, { style: { backgroundBlur: 0, backgroundBrightness: 1.8 } });
  assert.ok(bright.stats.avgRgb > dark.stats.avgRgb + 8, `brightness 1.8 avgRgb ${bright.stats.avgRgb.toFixed(1)} should exceed 0.4 avgRgb ${dark.stats.avgRgb.toFixed(1)}`);
  assert.notEqual(bright.stats.sha256, dark.stats.sha256);

  // range filter: 0-1s selects 2 subtitles, image is much shorter.
  const ranged = await renderPng('range-0-1.png', project, { range: { start: 0, end: 1 } });
  assert.equal(ranged.result.subtitleCount, 2);
  assert.equal(ranged.stats.width, baseWidth);
  assert.ok(ranged.stats.height < baseHeight, `range 0-1 height ${ranged.stats.height} should be smaller than ${baseHeight}`);
  assert.deepEqual(ranged.result.range, { start: 0, end: 1 });
  assert.ok(ranged.result.subtitles.every((item) => item.index === 0 || item.index === 1));

  // excludeAnnotations: 4 subtitles, shorter than full.
  const noAnnotations = await renderPng('no-annotations.png', project, { excludeAnnotations: true });
  assert.equal(noAnnotations.result.subtitleCount, 4);
  assert.ok(noAnnotations.stats.height < baseHeight);
});

// ---------------------------------------------------------------------------
// 4. CLI handler errors / help (fast, validation-only paths)
// ---------------------------------------------------------------------------
test('snapshot CLI handler envelopes, exit codes and help', async () => {
  const run = async (argv) => {
    let stdout = '';
    let stderr = '';
    const exitCode = await runSnapshotCli(argv, {
      stdout: { write: (text) => { stdout += text; } },
      stderr: { write: (text) => { stderr += text; } },
    });
    return { exitCode, stdout, stderr };
  };

  const missingOut = await run(['snapshot', fixtureProject, '--json']);
  assert.equal(missingOut.exitCode, 2);
  const missingJson = JSON.parse(missingOut.stdout);
  assert.equal(missingJson.ok, false);
  assert.equal(missingJson.command, 'snapshot');
  assert.equal(missingJson.error.code, 'CLI_USAGE');

  const badLimitSyntax = await run(['snapshot', fixtureProject, '-o', outPath('x.png'), '--limit', 'abc', '--json']);
  assert.equal(badLimitSyntax.exitCode, 2);
  assert.equal(JSON.parse(badLimitSyntax.stdout).error.code, 'CLI_USAGE');

  const badRangeSyntax = await run(['snapshot', fixtureProject, '-o', outPath('x.png'), '--range', 'nope', '--json']);
  assert.equal(badRangeSyntax.exitCode, 2);
  assert.equal(JSON.parse(badRangeSyntax.stdout).error.code, 'CLI_USAGE');

  const unknownFlag = await run(['snapshot', fixtureProject, '-o', outPath('x.png'), '--bogus', '--json']);
  assert.equal(unknownFlag.exitCode, 2);
  assert.equal(JSON.parse(unknownFlag.stdout).error.code, 'CLI_USAGE');

  const badMode = await run(['snapshot', fixtureProject, '-o', outPath('x.png'), '--background-mode', 'bogus', '--json']);
  assert.equal(badMode.exitCode, 1);
  const badModeJson = JSON.parse(badMode.stdout);
  assert.equal(badModeJson.ok, false);
  assert.equal(badModeJson.error.code, 'SNAPSHOT_INVALID_STYLE');
  assert.equal(badModeJson.error.path, 'ui.bubbleSnapshotBackgroundMode');

  const badScale = await run(['snapshot', fixtureProject, '-o', outPath('x.png'), '--scale', '9', '--json']);
  assert.equal(badScale.exitCode, 1);
  assert.equal(JSON.parse(badScale.stdout).error.code, 'SNAPSHOT_INVALID_STYLE');

  const limit101 = await run(['snapshot', fixtureProject, '-o', outPath('x.png'), '--limit', '101', '--json']);
  assert.equal(limit101.exitCode, 1);
  assert.equal(JSON.parse(limit101.stdout).error.code, 'SNAPSHOT_INVALID_LIMIT');

  const limitTooMany = await run(['snapshot', fixtureProject, '-o', outPath('x.png'), '--limit', '2', '--json']);
  assert.equal(limitTooMany.exitCode, 1);
  const tooManyJson = JSON.parse(limitTooMany.stdout);
  assert.equal(tooManyJson.error.code, 'SNAPSHOT_TOO_MANY_SUBTITLES');
  assert.equal(tooManyJson.error.selectedCount, 5);
  assert.equal(tooManyJson.error.limit, 2);

  const badExt = await run(['snapshot', fixtureProject, '-o', outPath('x.jpg'), '--json']);
  assert.equal(badExt.exitCode, 1);
  assert.equal(JSON.parse(badExt.stdout).error.code, 'SNAPSHOT_INVALID_OUTPUT');

  const humanError = await run(['snapshot', fixtureProject, '-o', outPath('x.jpg')]);
  assert.equal(humanError.exitCode, 1);
  assert.match(humanError.stderr, /must be a \.png/);
  assert.equal(humanError.stdout, '');

  const help = await run(['snapshot', '--help']);
  assert.equal(help.exitCode, 0);
  assert.equal(help.stdout, SNAPSHOT_HELP_TEXT);
  assert.match(help.stdout, /--background-mode/);
  assert.match(help.stdout, /--exclude-annotations/);

  // No temp .part files left by any failed path.
  assert.deepEqual(fs.readdirSync(tmpRoot).filter((name) => name.includes('.part')), []);
});

// ---------------------------------------------------------------------------
// 5. Cancellation support on the snapshot API (pre-aborted is enough to test the contract)
// ---------------------------------------------------------------------------
test('snapshot renderSnapshot honours an already-aborted AbortSignal', async () => {
  const project = loadFixture();
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => renderSnapshot(project, { outputPath: outPath('cancelled.png'), signal: controller.signal }),
    (error) => error instanceof ExportCancelledError || error.code === 'EXPORT_CANCELLED',
  );
  assert.equal(fs.existsSync(outPath('cancelled.png')), false);
  assert.deepEqual(fs.readdirSync(tmpRoot).filter((name) => name.includes('.part')), []);
});
