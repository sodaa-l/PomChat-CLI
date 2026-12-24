// Cancellation smoke test for the core export API (exportVideo / renderStill options.signal).
// The CLI does not expose cancellation yet (src/cli is owned by another workstream), so this
// script bundles a tiny runner with esbuild and calls src/core/export.ts directly.
// Run: node scripts/smoke-cancel.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workDir = path.join(root, '.tmp', 'core', 'cancel');
fs.rmSync(workDir, { recursive: true, force: true });
fs.mkdirSync(workDir, { recursive: true });

// Bundle a runner that imports the TypeScript core API directly.
const entryPath = path.join(workDir, 'runner-entry.ts');
const runnerPath = path.join(workDir, 'runner.mjs');
fs.writeFileSync(entryPath, `
import { exportVideo, renderStill, ExportCancelledError } from '${path.join(root, 'src', 'core', 'export.ts').replace(/\\/g, '/')}';
import { loadProject } from '${path.join(root, 'src', 'core', 'project.ts').replace(/\\/g, '/')}';

const [mode, projectPath, outputPath, delayRaw] = process.argv.slice(2);
const delayMs = Number(delayRaw);
const controller = new AbortController();
if (delayMs === 0) controller.abort();
const startedAt = Date.now();
const project = loadProject(projectPath);
(async () => {
  let timer = null;
  if (delayMs > 0) timer = setTimeout(() => controller.abort(), delayMs);
  try {
    const result = mode === 'still'
      ? await renderStill(project, { outputPath, timeSeconds: 1.0, signal: controller.signal })
      : await exportVideo(project, { outputPath, signal: controller.signal });
    if (timer) clearTimeout(timer);
    console.log(JSON.stringify({ ok: true, elapsedMs: Date.now() - startedAt, result }));
  } catch (error) {
    if (timer) clearTimeout(timer);
    console.log(JSON.stringify({
      ok: false,
      elapsedMs: Date.now() - startedAt,
      name: error?.name,
      code: error?.code,
      cancelled: error?.cancelled,
      isExportCancelledError: error instanceof ExportCancelledError,
      message: error?.message,
    }));
  }
})();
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

const runRunner = (mode, projectPath, outputPath, delayMs) => {
  const result = spawnSync(process.execPath, [runnerPath, mode, projectPath, outputPath, String(delayMs)], {
    cwd: root,
    encoding: 'utf8',
    timeout: 60_000,
  });
  if (result.status !== 0) {
    throw new Error(`runner failed (${result.status})\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  }
  const lines = result.stdout.trim().split(/\r?\n/).filter(Boolean);
  return JSON.parse(lines[lines.length - 1]);
};

const partFiles = (dir) => fs.readdirSync(dir).filter((name) => name.includes('.part'));
const parallelTempDirs = () => new Set(fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('pomchat-parallel-export-')));

const demo = path.join(root, 'examples', 'demo', 'demo.pomchat');
const results = [];

// 1) Pre-aborted signal: rejects immediately, never forks a worker.
{
  const out = path.join(workDir, 'pre-aborted.mp4');
  const run = runRunner('render', demo, out, 0);
  assert.equal(run.ok, false);
  assert.equal(run.code, 'EXPORT_CANCELLED');
  assert.equal(run.isExportCancelledError, true);
  assert.equal(run.name, 'ExportCancelledError');
  assert.equal(run.cancelled, true);
  assert.equal(fs.existsSync(out), false);
  assert.deepEqual(partFiles(workDir), []);
  assert.ok(run.elapsedMs < 3000, `pre-aborted cancel should be fast (${run.elapsedMs}ms)`);
  results.push({ case: 'pre-aborted render', elapsedMs: run.elapsedMs, code: run.code });
}

// 2) Cancel an in-flight single-worker render (8s demo, abort after ~900ms).
{
  const before = parallelTempDirs();
  const out = path.join(workDir, 'in-flight.mp4');
  const run = runRunner('render', demo, out, 900);
  assert.equal(run.ok, false);
  assert.equal(run.code, 'EXPORT_CANCELLED', JSON.stringify(run));
  assert.equal(run.isExportCancelledError, true);
  assert.equal(run.cancelled, true);
  assert.equal(fs.existsSync(out), false, 'cancelled export must not leave final output');
  assert.deepEqual(partFiles(workDir), [], 'cancelled export must not leave .part files');
  assert.ok(run.elapsedMs < 6000, `in-flight cancel should settle quickly (${run.elapsedMs}ms)`);
  results.push({ case: 'in-flight render', elapsedMs: run.elapsedMs, code: run.code });
}

// 3) Cancel an in-flight still render (abort after ~250ms, usually during bundle/browser).
{
  const out = path.join(workDir, 'still-cancelled.png');
  const run = runRunner('still', demo, out, 250);
  assert.equal(run.ok, false, JSON.stringify(run));
  assert.equal(run.code, 'EXPORT_CANCELLED', JSON.stringify(run));
  assert.equal(run.isExportCancelledError, true);
  assert.equal(fs.existsSync(out), false);
  assert.deepEqual(partFiles(workDir), []);
  assert.ok(run.elapsedMs < 6000, `still cancel should settle quickly (${run.elapsedMs}ms)`);
  results.push({ case: 'in-flight still', elapsedMs: run.elapsedMs, code: run.code });
}

// 4) Cancel a parallel two-worker render (demo project with exportParallelSegments=true).
{
  const demoProject = JSON.parse(fs.readFileSync(demo, 'utf8'));
  const demoDir = path.dirname(demo);
  const toAbs = (value) => (typeof value === 'string' && value.startsWith('assets/') ? path.join(demoDir, value) : value);
  demoProject.projectTitle = 'Cancel Parallel Demo';
  demoProject.exportParallelSegments = true;
  demoProject.audioPath = toAbs(demoProject.audioPath);
  demoProject.background.image = toAbs(demoProject.background.image);
  for (const slide of demoProject.background.slides || []) {
    if (slide.image) slide.image = toAbs(slide.image);
  }
  for (const speaker of Object.values(demoProject.speakers || {})) {
    if (speaker.avatar) speaker.avatar = toAbs(speaker.avatar);
  }
  const projectPath = path.join(workDir, 'parallel-demo.pomchat');
  fs.writeFileSync(projectPath, JSON.stringify(demoProject, null, 2), 'utf8');

  const before = parallelTempDirs();
  const out = path.join(workDir, 'parallel-cancelled.mp4');
  const run = runRunner('render', projectPath, out, 1400);
  assert.equal(run.ok, false, JSON.stringify(run));
  assert.equal(run.code, 'EXPORT_CANCELLED', JSON.stringify(run));
  assert.equal(run.isExportCancelledError, true);
  assert.equal(fs.existsSync(out), false);
  assert.deepEqual(partFiles(workDir), []);
  const leakedDirs = [...parallelTempDirs()].filter((name) => !before.has(name));
  assert.deepEqual(leakedDirs, [], 'parallel temp dir must be removed after cancellation');
  assert.ok(run.elapsedMs < 8000, `parallel cancel should settle quickly (${run.elapsedMs}ms)`);
  results.push({ case: 'in-flight parallel render', elapsedMs: run.elapsedMs, code: run.code });
}

// 5) A normal render still succeeds after the cancellation tests, and no 5h timer keeps Node alive.
{
  const out = path.join(workDir, 'after-cancel-ok.mp4');
  const projectPath = path.join(root, 'examples', 'parity', 'markdown-image.pomchat');
  const run = runRunner('render', projectPath, out, -1);
  assert.equal(run.ok, true, JSON.stringify(run));
  assert.ok(fs.existsSync(out));
  results.push({ case: 'render after cancellation', elapsedMs: run.elapsedMs, ok: run.ok });
}

console.log(JSON.stringify({ ok: true, artifacts: workDir, results }, null, 2));
