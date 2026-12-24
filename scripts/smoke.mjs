// End-to-end smoke test: doctor -> still -> render (demo project), verified with ffprobe.
// Run: npm run smoke   (artifacts are written to .tmp/smoke/)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'bin', 'pomchat.mjs');
const demo = path.join(root, 'examples', 'demo', 'demo.pomchat');
const outDir = path.join(root, '.tmp', 'smoke');
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const runCli = (args, { expectStatus = 0 } = {}) => {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8', timeout: 10 * 60 * 1000 });
  if (result.status !== expectStatus) {
    throw new Error(`pomchat ${args.join(' ')} exited with ${result.status} (expected ${expectStatus})\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  }
  let json = null;
  if (args.includes('--json')) {
    try {
      json = JSON.parse(result.stdout);
    } catch (error) {
      throw new Error(`Invalid JSON from pomchat ${args.join(' ')}: ${error}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
    }
  }
  return { ...result, json };
};

// 1) doctor
const doctor = runCli(['doctor', '--json']).json;
assert.equal(doctor.ok, true, 'doctor should report ok');
assert.ok(doctor.binaries.ffmpeg.path, 'ffmpeg should be resolved');
assert.ok(doctor.binaries.ffprobe.path, 'ffprobe should be resolved');

// 2) still
const stillPath = path.join(outDir, 'still-4.8.png');
const still = runCli(['still', demo, '-o', stillPath, '--time', '4.8', '--json']).json;
assert.equal(still.ok, true);
assert.equal(still.width, 1280);
assert.equal(still.height, 720);
assert.equal(still.fps, 30);
assert.equal(still.frame, 144);
const pngHeader = fs.readFileSync(stillPath).subarray(0, 8);
assert.equal(pngHeader.toString('hex'), '89504e470d0a1a0a', 'still output should be a PNG');

// 3) render
const videoPath = path.join(outDir, 'demo.mp4');
const renderStarted = Date.now();
const render = runCli(['render', demo, '-o', videoPath, '--json']).json;
const renderWallMs = Date.now() - renderStarted;
assert.equal(render.ok, true);
assert.equal(render.success, true);
assert.ok(fs.existsSync(videoPath), 'rendered MP4 should exist');
const streams = render.renderDiagnostics?.outputMedia?.streams || [];
assert.ok(streams.some((stream) => stream.codecType === 'video' && stream.codecName === 'h264'), 'MP4 should contain an H.264 video stream');
assert.ok(streams.some((stream) => stream.codecType === 'audio' && stream.codecName === 'aac'), 'MP4 should contain an AAC audio stream');

// 4) external ffprobe verification
const probe = spawnSync(doctor.binaries.ffprobe.path, [
  '-v', 'error',
  '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate,nb_frames,duration',
  '-of', 'json',
  videoPath,
], { encoding: 'utf8', windowsHide: true });
assert.equal(probe.status, 0, `ffprobe failed: ${probe.stderr}`);
const probed = JSON.parse(probe.stdout);
const videoStream = probed.streams.find((stream) => stream.codec_type === 'video');
const audioStream = probed.streams.find((stream) => stream.codec_type === 'audio');
assert.equal(videoStream.width, 1280);
assert.equal(videoStream.height, 720);
assert.equal(videoStream.codec_name, 'h264');
assert.equal(videoStream.avg_frame_rate, '30/1');
assert.equal(Number(videoStream.nb_frames), 240);
assert.ok(Math.abs(Number(probed.format.duration) - 8) < 0.1, `expected ~8s, got ${probed.format.duration}s`);
assert.ok(audioStream && audioStream.codec_name === 'aac', 'ffprobe should report AAC audio');

const summary = {
  ok: true,
  doctor: { ok: doctor.ok, ffmpeg: doctor.binaries.ffmpeg.source, ffprobe: doctor.binaries.ffprobe.source, browserInstalled: doctor.browser.installed },
  still: { outputPath: stillPath, width: still.width, height: still.height, frame: still.frame, fps: still.fps, elapsedMs: still.elapsedMs },
  render: {
    outputPath: videoPath,
    elapsedMs: render.elapsedMs,
    renderWallMs,
    message: render.message,
    captureMode: render.renderDiagnostics?.captureMode,
    audioPipeline: render.renderDiagnostics?.audioPipeline,
    audioMuxMode: render.renderDiagnostics?.audioMuxMode,
  },
  ffprobe: {
    formatDuration: Number(probed.format.duration),
    video: { codec: videoStream.codec_name, width: videoStream.width, height: videoStream.height, fps: videoStream.avg_frame_rate, nbFrames: Number(videoStream.nb_frames), duration: Number(videoStream.duration) },
    audio: { codec: audioStream.codec_name, duration: Number(audioStream.duration) },
  },
};
process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
