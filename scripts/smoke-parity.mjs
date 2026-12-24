// Parity + alpha + parallel sanity smoke test for upstream render capabilities.
// Covers: font preset, background video, GIF avatar + inline GIF, multi-track layout,
// markdown local image, mov-alpha / webm-alpha transparent exports, and a short
// single-vs-parallel segment comparison.
// Run: node scripts/smoke-parity.mjs   (requires `npm run build` first; outputs in .tmp/core/parity-smoke/)
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'bin', 'pomchat.mjs');
const parityDir = path.join(root, 'examples', 'parity');
const outDir = path.join(root, '.tmp', 'core', 'parity-smoke');
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const runCli = (args, { expectStatus = 0 } = {}) => {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8', timeout: 10 * 60 * 1000 });
  if (result.status !== expectStatus) {
    throw new Error(`pomchat ${args.join(' ')} exited with ${result.status} (expected ${expectStatus})\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  }
  if (args.includes('--json')) {
    return { ...result, json: JSON.parse(result.stdout) };
  }
  return result;
};

const runBinary = (binary, args) => {
  const result = spawnSync(binary, args, { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 120_000 });
  if (result.status !== 0) {
    throw new Error(`${path.basename(binary)} ${args.join(' ')} failed (${result.status})\n${result.stderr}`);
  }
  return result;
};

const doctor = runCli(['doctor', '--json']).json;
assert.equal(doctor.ok, true, 'doctor should report ok');
const ffmpeg = doctor.binaries.ffmpeg.path;
const ffprobe = doctor.binaries.ffprobe.path;

const probe = (file) => {
  const raw = runBinary(ffprobe, [
    '-v', 'error', '-count_frames',
    '-show_entries', 'format=duration,format_name:stream=index,codec_type,codec_name,profile,pix_fmt,width,height,r_frame_rate,avg_frame_rate,nb_frames,nb_read_frames,duration:stream_tags=alpha_mode',
    '-of', 'json', file,
  ]).stdout;
  return JSON.parse(raw);
};

// Remotion's bundled FFmpeg is a slim build (no md5/rawvideo muxers, no ssim/alphaextract
// filters). Extract single frames as PNG over image2pipe and decode them in Node instead,
// so the smoke test does not depend on a system FFmpeg.
const decodePng = (buffer) => {
  const signature = '89504e470d0a1a0a';
  assert.equal(buffer.subarray(0, 8).toString('hex'), signature, 'expected PNG data');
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
      assert.equal(data[12], 0, 'interlaced PNG not supported');
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }
  assert.equal(bitDepth, 8, 'only 8-bit PNG supported');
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

const extractFramePng = (file, { time = 0, rgba = false, decoder = null } = {}) => {
  const args = ['-v', 'error', '-y'];
  if (decoder) args.push('-c:v', decoder);
  args.push('-ss', String(time), '-i', file, '-frames:v', '1', '-pix_fmt', rgba ? 'rgba' : 'rgb24', '-c:v', 'png', '-f', 'image2pipe', '-');
  const result = spawnSync(ffmpeg, args, { cwd: root, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  if (result.status !== 0 || !result.stdout?.length) {
    throw new Error(`frame extraction failed for ${file} @${time}s: ${result.stderr?.toString()}`);
  }
  return result.stdout;
};

const frameMd5 = (file, time) => crypto.createHash('sha256').update(extractFramePng(file, { time })).digest('hex');

const alphaStats = (file, decoder = null) => {
  const png = extractFramePng(file, { time: 1.25, rgba: true, decoder });
  const image = decodePng(png);
  assert.equal(image.channels, 4, 'expected RGBA frame for alpha check');
  let min = 255;
  let max = 0;
  let zero = 0;
  let full = 0;
  const pixels = image.width * image.height;
  for (let i = 0; i < pixels; i += 1) {
    const alpha = image.data[i * 4 + 3];
    if (alpha < min) min = alpha;
    if (alpha > max) max = alpha;
    if (alpha === 0) zero += 1;
    if (alpha === 255) full += 1;
  }
  return { bytes: pixels, min, max, zeroPct: zero / pixels, opaquePct: full / pixels };
};

const psnrBetween = (fileA, fileB, time) => {
  const a = decodePng(extractFramePng(fileA, { time }));
  const b = decodePng(extractFramePng(fileB, { time }));
  assert.equal(a.channels, 3);
  assert.equal(a.width, b.width);
  assert.equal(a.height, b.height);
  let squaredError = 0;
  for (let i = 0; i < a.data.length; i += 1) {
    const diff = a.data[i] - b.data[i];
    squaredError += diff * diff;
  }
  const mse = squaredError / a.data.length;
  return mse === 0 ? Infinity : 10 * Math.log10((255 * 255) / mse);
};

const summary = { ok: true, parity: [], alpha: {}, parallel: null };

// ---------- 1) Five parity samples ----------
const paritySamples = [
  { name: 'font', capability: 'font preset (JetBrains Mono, OFL)' },
  { name: 'background-video', capability: 'background video' },
  { name: 'gif', capability: 'GIF avatar + inline GIF' },
  { name: 'multitrack', capability: 'multi-track layout' },
  { name: 'markdown-image', capability: 'markdown local image' },
];

for (const sample of paritySamples) {
  const project = path.join(parityDir, `${sample.name}.pomchat`);
  const output = path.join(outDir, `${sample.name}.mp4`);
  const render = runCli(['render', project, '-o', output, '--json']).json;
  assert.equal(render.ok, true, `${sample.name} render failed: ${JSON.stringify(render.error || render)}`);
  assert.equal(render.success, true);
  assert.deepEqual(render.warnings, [], `${sample.name} should render without warnings`);
  assert.ok(fs.existsSync(output), `${sample.name} output missing`);
  const probed = probe(output);
  const video = probed.streams.find((stream) => stream.codec_type === 'video');
  const audio = probed.streams.find((stream) => stream.codec_type === 'audio');
  assert.ok(video, `${sample.name}: video stream missing`);
  assert.equal(video.width, 960);
  assert.equal(video.height, 540);
  assert.equal(video.avg_frame_rate, '24/1');
  assert.equal(Number(video.nb_read_frames), 60, `${sample.name}: expected 60 frames`);
  assert.equal(video.codec_name, 'h264');
  assert.ok(Math.abs(Number(video.duration) - 2.5) < 0.05, `${sample.name}: video duration ${video.duration}`);
  assert.ok(audio && audio.codec_name === 'aac', `${sample.name}: audio stream expected`);
  // Frame at 0.05s (before any bubble appears) must differ from 1.5s (bubbles / dynamic background visible).
  const early = frameMd5(output, 0.05);
  const later = frameMd5(output, 1.5);
  assert.notEqual(early, later, `${sample.name}: expected frame change between 0.05s and 1.5s`);
  summary.parity.push({
    name: sample.name,
    capability: sample.capability,
    elapsedMs: render.elapsedMs,
    captureMode: render.renderDiagnostics?.captureMode,
    frames: Number(video.nb_read_frames),
    videoDuration: Number(video.duration),
    frameChange: early !== later,
    warnings: render.warnings,
  });
}

// ---------- 2) Transparent exports: .mov -> mov-alpha, .webm -> webm-alpha ----------
{
  const project = path.join(parityDir, 'font.pomchat');
  const movPath = path.join(outDir, 'alpha.mov');
  const mov = runCli(['render', project, '-o', movPath, '--json']).json;
  assert.equal(mov.ok, true, `mov-alpha failed: ${JSON.stringify(mov.error || mov)}`);
  assert.equal(mov.renderDiagnostics?.exportFormat, 'mov-alpha', '.mov extension should select mov-alpha');
  const movProbe = probe(movPath);
  const movVideo = movProbe.streams.find((stream) => stream.codec_type === 'video');
  const movAudio = movProbe.streams.find((stream) => stream.codec_type === 'audio');
  assert.equal(movVideo.codec_name, 'prores');
  // Remotion's slim ffprobe reports numeric profile ids ("4" = ProRes 4444); system ffprobe says "4444".
  const movProfile = String(movVideo.profile) === '4' ? '4444' : String(movVideo.profile);
  assert.equal(movProfile, '4444');
  assert.ok(String(movVideo.pix_fmt).startsWith('yuva'), `expected alpha pixel format, got ${movVideo.pix_fmt}`);
  assert.equal(Number(movVideo.nb_read_frames), 60);
  assert.equal(movVideo.width, 960);
  assert.equal(movVideo.height, 540);
  assert.ok(Math.abs(Number(movVideo.duration) - 2.5) < 0.05, `mov video duration ${movVideo.duration}`);
  assert.ok(movAudio && movAudio.codec_name === 'aac', 'mov-alpha should keep local audio (copy)');
  const movAlpha = alphaStats(movPath);
  assert.equal(movAlpha.min, 0, 'mov-alpha must contain transparent pixels');
  assert.equal(movAlpha.max, 255, 'mov-alpha must contain opaque pixels');
  assert.ok(movAlpha.zeroPct > 0.5, `mov-alpha transparent area too small: ${movAlpha.zeroPct}`);

  const webmPath = path.join(outDir, 'alpha.webm');
  const webm = runCli(['render', project, '-o', webmPath, '--json']).json;
  assert.equal(webm.ok, true, `webm-alpha failed: ${JSON.stringify(webm.error || webm)}`);
  assert.equal(webm.renderDiagnostics?.exportFormat, 'webm-alpha', '.webm extension should select webm-alpha');
  const webmProbe = probe(webmPath);
  const webmVideo = webmProbe.streams.find((stream) => stream.codec_type === 'video');
  const webmAudio = webmProbe.streams.find((stream) => stream.codec_type === 'audio');
  assert.equal(webmVideo.codec_name, 'vp8');
  assert.equal(String(webmVideo.tags?.alpha_mode ?? webmVideo.alpha_mode ?? ''), '1', 'webm should carry alpha_mode=1');
  assert.equal(Number(webmVideo.nb_read_frames), 60);
  assert.equal(webmVideo.width, 960);
  assert.equal(webmVideo.height, 540);
  assert.ok(Math.abs(Number(webmProbe.format.duration) - 2.5) < 0.1, `webm duration ${webmProbe.format.duration}`);
  assert.ok(webmAudio && webmAudio.codec_name === 'opus', 'webm-alpha should contain opus audio');
  const webmAlpha = alphaStats(webmPath, 'libvpx');
  assert.equal(webmAlpha.min, 0, 'webm-alpha must contain transparent pixels');
  assert.equal(webmAlpha.max, 255, 'webm-alpha must contain opaque pixels');
  assert.ok(webmAlpha.zeroPct > 0.5, `webm-alpha transparent area too small: ${webmAlpha.zeroPct}`);

  summary.alpha = {
    mov: {
      elapsedMs: mov.elapsedMs,
      codec: movVideo.codec_name,
      profile: movProfile,
      pixFmt: movVideo.pix_fmt,
      frames: Number(movVideo.nb_read_frames),
      duration: Number(movVideo.duration),
      audio: movAudio.codec_name,
      transparentPct: Number((movAlpha.zeroPct * 100).toFixed(1)),
    },
    webm: {
      elapsedMs: webm.elapsedMs,
      codec: webmVideo.codec_name,
      alphaMode: String(webmVideo.tags?.alpha_mode ?? webmVideo.alpha_mode ?? ''),
      frames: Number(webmVideo.nb_read_frames),
      duration: Number(webmProbe.format.duration),
      audio: webmAudio.codec_name,
      transparentPct: Number((webmAlpha.zeroPct * 100).toFixed(1)),
    },
  };
}

// ---------- 3) Parallel segments sanity (short 4s animated demo variant) ----------
{
  const demoPath = path.join(root, 'examples', 'demo', 'demo.pomchat');
  const demoDir = path.dirname(demoPath);
  const demo = JSON.parse(fs.readFileSync(demoPath, 'utf8'));
  const toAbs = (value) => (typeof value === 'string' && value.startsWith('assets/') ? path.join(demoDir, value) : value);
  const workDir = path.join(outDir, 'parallel');
  fs.mkdirSync(workDir, { recursive: true });
  const makeProject = (parallel) => {
    const p = JSON.parse(JSON.stringify(demo));
    p.projectTitle = parallel ? 'Parallel Smoke' : 'Single Smoke';
    p.exportParallelSegments = parallel;
    p.exportRange = { start: 0, end: 4 };
    p.exportRangeCustomized = false;
    p.audioPath = toAbs(p.audioPath);
    p.background.image = toAbs(p.background.image);
    for (const slide of p.background.slides || []) {
      if (slide.image) slide.image = toAbs(slide.image);
      slide.end = Math.min(slide.end ?? 4, 4);
    }
    for (const speaker of Object.values(p.speakers || {})) {
      if (speaker.avatar) speaker.avatar = toAbs(speaker.avatar);
    }
    p.content = (p.content || []).map((item) => ({ ...item, start: Math.min(item.start, 3.6), end: Math.min(item.end, 3.9) }));
    const projectPath = path.join(workDir, `${parallel ? 'parallel' : 'single'}.pomchat`);
    fs.writeFileSync(projectPath, JSON.stringify(p, null, 2), 'utf8');
    return projectPath;
  };

  const singleOut = path.join(workDir, 'single.mp4');
  const parallelOut = path.join(workDir, 'parallel.mp4');
  const single = runCli(['render', makeProject(false), '-o', singleOut, '--json']).json;
  assert.equal(single.ok, true, `single render failed: ${JSON.stringify(single.error || single)}`);
  const parallel = runCli(['render', makeProject(true), '-o', parallelOut, '--json']).json;
  assert.equal(parallel.ok, true, `parallel render failed: ${JSON.stringify(parallel.error || parallel)}`);
  assert.equal(parallel.renderDiagnostics?.mode, 'parallel-segments');
  assert.equal(parallel.renderDiagnostics?.concatMode, 'copy');
  assert.equal(parallel.renderDiagnostics?.exportParallelSegments?.totalFrames, 120);
  assert.equal(parallel.renderDiagnostics?.exportParallelSegments?.firstSegmentFrames, 60);
  assert.ok(parallel.renderDiagnostics?.exportParallelSegments?.perSegmentConcurrency <= 4);

  const singleProbe = probe(singleOut);
  const parallelProbe = probe(parallelOut);
  const singleVideo = singleProbe.streams.find((stream) => stream.codec_type === 'video');
  const parallelVideo = parallelProbe.streams.find((stream) => stream.codec_type === 'video');
  const singleAudio = singleProbe.streams.find((stream) => stream.codec_type === 'audio');
  const parallelAudio = parallelProbe.streams.find((stream) => stream.codec_type === 'audio');
  assert.equal(Number(singleVideo.nb_read_frames), 120);
  assert.equal(Number(parallelVideo.nb_read_frames), 120);
  assert.ok(Math.abs(Number(singleVideo.duration) - 4.0) < 0.05);
  assert.ok(Math.abs(Number(parallelVideo.duration) - 4.0) < 0.05);
  assert.ok(Math.abs(Number(singleVideo.duration) - Number(parallelVideo.duration)) < 0.05);
  assert.equal(parallelAudio.codec_name, 'pcm_s16le');
  assert.ok(Math.abs(Number(parallelAudio.duration) - 4.0) < 0.05, `parallel audio duration ${parallelAudio.duration}`);
  assert.ok(singleAudio.codec_name === 'aac');

  // Visual parity: segments are independently encoded (NVENC), so decoded frames are not
  // bit-identical in segment B; compare sampled frames with PSNR (computed in Node).
  const sampleTimes = [0.4, 1.2, 1.95, 2.05, 2.6, 3.5];
  const psnrValues = sampleTimes.map((time) => psnrBetween(singleOut, parallelOut, time));
  const finitePsnr = psnrValues.filter((value) => Number.isFinite(value));
  const identicalFrames = psnrValues.length - finitePsnr.length;
  assert.ok(finitePsnr.length >= 2, `expected segment B frames to be compared, got ${psnrValues.join(', ')}`);
  const minPsnr = Math.min(...finitePsnr);
  assert.ok(minPsnr > 38, `single vs parallel PSNR too low: ${minPsnr}dB`);

  summary.parallel = {
    single: { elapsedMs: single.elapsedMs, frames: Number(singleVideo.nb_read_frames), videoDuration: Number(singleVideo.duration), audioCodec: singleAudio.codec_name, audioDuration: Number(singleAudio.duration) },
    parallel: {
      elapsedMs: parallel.elapsedMs,
      mode: parallel.renderDiagnostics?.mode,
      concatMode: parallel.renderDiagnostics?.concatMode,
      frames: Number(parallelVideo.nb_read_frames),
      videoDuration: Number(parallelVideo.duration),
      audioCodec: parallelAudio.codec_name,
      audioDuration: Number(parallelAudio.duration),
      perSegmentConcurrency: parallel.renderDiagnostics?.exportParallelSegments?.perSegmentConcurrency,
    },
    minPsnrDb: Number(minPsnr.toFixed(2)),
    identicalSampleFrames: identicalFrames,
    samplePsnrDb: Object.fromEntries(sampleTimes.map((time, index) => [String(time), Number.isFinite(psnrValues[index]) ? Number(psnrValues[index].toFixed(2)) : 'identical'])),
  };
}

process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
