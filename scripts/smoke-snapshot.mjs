// End-to-end smoke test for the headless bubble snapshot command module.
// Bundles a tiny runner calling src/cli/snapshot-commands.ts (src/cli/index.ts is wired by the
// CLI owner; see docs/decisions/12-bubble-snapshot.md), then renders the demo project copy in
// project / transparent / solid (scaled) / custom-image modes and checks error handling.
// Run: node scripts/smoke-snapshot.mjs   (requires `npm run build`; artifacts in .tmp/snapshot-smoke/)
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workDir = path.join(root, '.tmp', 'snapshot-smoke');
fs.rmSync(workDir, { recursive: true, force: true });
fs.mkdirSync(workDir, { recursive: true });

// 1) Bundle the CLI handler module into a standalone runner (until `pomchat snapshot` is wired in index.ts).
const entryPath = path.join(workDir, 'runner-entry.ts');
const runnerPath = path.join(workDir, 'snapshot-cli.mjs');
fs.writeFileSync(entryPath, `
import { runSnapshotCli } from '${path.join(root, 'src', 'cli', 'snapshot-commands.ts').replace(/\\/g, '/')}';
const code = await runSnapshotCli(process.argv.slice(2));
process.exitCode = code;
`, 'utf8');
await build({
  entryPoints: [entryPath],
  outfile: runnerPath,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  packages: 'external',
  logLevel: 'silent',
});

const env = { ...process.env, POMCHAT_ROOT: root };
const runRunner = (args, { expectStatus = 0 } = {}) => {
  const result = spawnSync(process.execPath, [runnerPath, ...args], { cwd: root, encoding: 'utf8', timeout: 120_000, env });
  if (result.status !== expectStatus) {
    throw new Error(`snapshot runner ${args.join(' ')} exited ${result.status} (expected ${expectStatus})\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  }
  let json = null;
  if (args.includes('--json')) {
    try { json = JSON.parse(result.stdout); } catch (error) {
      throw new Error(`runner did not return a single JSON object: ${error}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
    }
  }
  return { ...result, json };
};
const runStyleCli = (args) => {
  const result = spawnSync(process.execPath, [path.join(root, 'bin', 'pomchat.mjs'), ...args], { cwd: root, encoding: 'utf8', timeout: 60_000, env });
  if (result.status !== 0) throw new Error(`style CLI ${args.join(' ')} failed (${result.status})\n${result.stdout}\n${result.stderr}`);
  return JSON.parse(result.stdout);
};

// 2) Work on a copy of the demo project so style set never touches examples/.
const demoDir = path.join(workDir, 'demo');
fs.cpSync(path.join(root, 'examples', 'demo'), demoDir, { recursive: true });
const projectPath = path.join(demoDir, 'demo.pomchat');
const logo = path.join(root, 'examples', 'parity', 'assets', 'logo.png');

// ---------- PNG decode/stat helpers (pure Node) ----------
const decodePng = (buffer) => {
  assert.equal(buffer.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'expected PNG');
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
    if (type === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); bitDepth = data[8]; colorType = data[9]; }
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
  }
  assert.equal(bitDepth, 8);
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const rows = [];
  let rawOffset = 0;
  let previous = Buffer.alloc(stride);
  const paeth = (a, b, c) => { const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
  for (let y = 0; y < height; y += 1) {
    const filter = raw[rawOffset++];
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
      else assert.equal(filter, 0);
      line[i] = (line[i] + value) & 0xff;
    }
    rows.push(line);
    previous = line;
  }
  return { width, height, channels, data: Buffer.concat(rows) };
};

const analyze = (file) => {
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
    } else opaque += 1;
  }
  const pixelAt = (x, y) => {
    const o = (y * image.width + x) * image.channels;
    return { r: image.data[o], g: image.data[o + 1], b: image.data[o + 2], a: image.channels === 4 ? image.data[o + 3] : 255 };
  };
  return {
    width: image.width,
    height: image.height,
    channels: image.channels,
    transparentPct: Number(((transparent / pixels) * 100).toFixed(2)),
    opaquePct: Number(((opaque / pixels) * 100).toFixed(2)),
    alphaMin,
    alphaMax,
    avgRgb: Number((rgbSum / pixels).toFixed(2)),
    sha256: crypto.createHash('sha256').update(buffer).digest('hex'),
    pixelAt,
  };
};

const summary = { ok: true, artifacts: workDir, renders: [], style: {}, errors: [] };

// 3) project mode (default style read from project; no ui.bubbleSnapshot* yet).
{
  const out = path.join(workDir, 'project.png');
  const run = runRunner(['snapshot', projectPath, '-o', out, '--json']);
  assert.equal(run.json.ok, true, JSON.stringify(run.json));
  assert.equal(run.json.command, 'snapshot');
  assert.equal(run.json.outputPath, out);
  assert.equal(run.json.width, 1280, 'demo contentWidth 1200 + 2*40 side padding');
  assert.equal(run.json.subtitleCount, 6);
  assert.equal(run.json.style.backgroundMode, 'project');
  assert.deepEqual(run.json.warnings, []);
  const stats = analyze(out);
  assert.equal(stats.width, 1280);
  assert.equal(stats.alphaMin, 255, 'project background image must be opaque');
  summary.renders.push({ mode: 'project', width: stats.width, height: stats.height, alphaMin: stats.alphaMin, transparentPct: stats.transparentPct, elapsedMs: run.json.elapsedMs, codec: stats.channels === 4 ? 'RGBA' : 'RGB' });
  summary._project = { height: stats.height, sha: stats.sha256 };
}

// 4) style set ui.bubbleSnapshotBackgroundMode transparent -> transparent render with real alpha.
{
  const set = runStyleCli(['style', 'set', projectPath, 'ui.bubbleSnapshotBackgroundMode', 'transparent', '--json']);
  assert.equal(set.ok, true);
  assert.equal(set.value, 'transparent');
  assert.equal(set.valid, true);
  const out = path.join(workDir, 'transparent.png');
  const run = runRunner(['snapshot', projectPath, '-o', out, '--json']);
  assert.equal(run.json.ok, true, JSON.stringify(run.json));
  assert.equal(run.json.style.backgroundMode, 'transparent');
  assert.equal(run.json.backgroundImageSrc, '', 'transparent mode must not use project background image');
  const stats = analyze(out);
  assert.equal(stats.channels, 4, 'transparent PNG must have an alpha channel');
  assert.equal(stats.alphaMin, 0);
  assert.equal(stats.pixelAt(2, 2).a, 0, 'corner padding must be transparent');
  assert.ok(stats.transparentPct > 20, `expected >20% transparent pixels, got ${stats.transparentPct}%`);
  summary.style.setBackgroundMode = set.value;
  summary.renders.push({ mode: 'transparent (style set)', width: stats.width, height: stats.height, alphaMin: stats.alphaMin, alphaMax: stats.alphaMax, transparentPct: stats.transparentPct, opaquePct: stats.opaquePct, elapsedMs: run.json.elapsedMs, codec: 'RGBA' });
  summary._transparent = { sha: stats.sha256 };
}

// 5) style set-batch solid + scale 1.5 + sidePadding 60 -> dimension relations + exact color.
{
  const batch = runStyleCli(['style', 'set-batch', projectPath, '--json-patch', JSON.stringify({
    'ui.bubbleSnapshotBackgroundMode': 'solid',
    'ui.bubbleSnapshotBackgroundColor': '#0F766E',
    'ui.bubbleSnapshotExportScale': 1.5,
    'ui.bubbleSnapshotSidePadding': 60,
  }), '--json']);
  assert.equal(batch.ok, true);
  assert.equal(batch.changed, true);
  const out = path.join(workDir, 'solid-scaled.png');
  const run = runRunner(['snapshot', projectPath, '-o', out, '--json']);
  assert.equal(run.json.ok, true, JSON.stringify(run.json));
  const baseHeight = summary._project.height;
  assert.equal(run.json.width, Math.round((1200 + 60 * 2) * 1.5), 'width = round((contentWidth + 2*sidePadding) * scale)');
  assert.equal(run.json.height, Math.round(baseHeight * 1.5), 'height = round(baseHeight * scale)');
  assert.equal(run.json.snapshotWidth, 1320);
  assert.equal(run.json.exportScale, 1.5);
  const stats = analyze(out);
  assert.equal(stats.width, run.json.width);
  assert.equal(stats.height, run.json.height);
  const corner = stats.pixelAt(3, 3);
  assert.deepEqual({ r: corner.r, g: corner.g, b: corner.b, a: corner.a }, { r: 0x0f, g: 0x76, b: 0x6e, a: 255 });
  assert.notEqual(stats.sha256, summary._project.sha);
  assert.notEqual(stats.sha256, summary._transparent.sha);
  summary.renders.push({ mode: 'solid + scale 1.5 (style set-batch)', width: stats.width, height: stats.height, exportScale: 1.5, baseWidth: run.json.snapshotWidth, baseHeight, elapsedMs: run.json.elapsedMs, corner: `#${[corner.r, corner.g, corner.b].map((v) => v.toString(16).padStart(2, '0')).join('')}` });
  summary._solid = { sha: stats.sha256 };
}

// 6) custom-image tile vs fit-width via CLI flags + range filter (0-2s selects A/B only).
{
  const common = ['snapshot', projectPath, '--background-mode', 'custom-image', '--custom-background', logo, '--background-blur', '0', '--background-brightness', '1', '--side-padding', '40', '--scale', '1', '--range', '0-2', '--json'];
  const tileOut = path.join(workDir, 'custom-tile.png');
  const fitOut = path.join(workDir, 'custom-fit.png');
  const tileRun = runRunner([...common.slice(0, 2), '-o', tileOut, '--background-sizing', 'tile', '--tile-align', 'left', ...common.slice(2)]);
  assert.equal(tileRun.json.ok, true, JSON.stringify(tileRun.json));
  assert.equal(tileRun.json.subtitleCount, 2, 'range 0-2s selects A(0.5-2.3) and B(1.8-3.4)');
  assert.equal(tileRun.json.style.backgroundMode, 'custom-image');
  assert.equal(tileRun.json.style.backgroundImageSizing, 'tile');
  assert.equal(tileRun.json.style.tileAlign, 'left');
  assert.equal(tileRun.json.backgroundImageSrc, logo);
  const fitRun = runRunner([...common.slice(0, 2), '-o', fitOut, '--background-sizing', 'fit-width', ...common.slice(2)]);
  assert.equal(fitRun.json.ok, true, JSON.stringify(fitRun.json));
  assert.equal(fitRun.json.subtitleCount, 2);
  const tileStats = analyze(tileOut);
  const fitStats = analyze(fitOut);
  assert.ok(tileStats.height < summary._project.height, 'range 0-2 output must be shorter than full snapshot');
  assert.equal(tileStats.width, 1280);
  assert.notEqual(tileStats.sha256, fitStats.sha256, 'tile vs fit-width must differ');
  assert.notEqual(tileStats.sha256, summary._solid.sha);
  summary.renders.push({ mode: 'custom-image tile (range 0-2)', width: tileStats.width, height: tileStats.height, subtitleCount: tileRun.json.subtitleCount, elapsedMs: tileRun.json.elapsedMs });
  summary.renders.push({ mode: 'custom-image fit-width (range 0-2)', width: fitStats.width, height: fitStats.height, subtitleCount: fitRun.json.subtitleCount, elapsedMs: fitRun.json.elapsedMs });
  summary.customTileVsFit = { tileSha: tileStats.sha256.slice(0, 16), fitSha: fitStats.sha256.slice(0, 16), different: tileStats.sha256 !== fitStats.sha256 };
}

// 7) error path: more selected subtitles than --limit -> exit 1, JSON error envelope, no output/part files.
{
  const out = path.join(workDir, 'too-many.png');
  const run = runRunner(['snapshot', projectPath, '-o', out, '--limit', '2', '--json'], { expectStatus: 1 });
  assert.equal(run.json.ok, false);
  assert.equal(run.json.command, 'snapshot');
  assert.equal(run.json.error.code, 'SNAPSHOT_TOO_MANY_SUBTITLES');
  assert.equal(run.json.error.selectedCount, 6);
  assert.equal(run.json.error.limit, 2);
  assert.equal(fs.existsSync(out), false);
  assert.deepEqual(fs.readdirSync(workDir).filter((name) => name.includes('.part')), []);
  summary.errors.push({ case: 'limit 2 < 6 selected', exit: 1, code: run.json.error.code, message: run.json.error.message });

  const badOut = runRunner(['snapshot', projectPath, '-o', path.join(workDir, 'bad.jpg'), '--json'], { expectStatus: 1 });
  assert.equal(badOut.json.error.code, 'SNAPSHOT_INVALID_OUTPUT');
  summary.errors.push({ case: 'non-.png output', exit: 1, code: badOut.json.error.code });
}

delete summary._project;
delete summary._transparent;
delete summary._solid;
fs.writeFileSync(path.join(workDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
