// Real-render evidence for the style-control CLI:
// - 5 domains changed via `pomchat style set` + `pomchat still --frame` PNG md5 differences:
//   speaker.style.bgColor, chatLayout.bubbleScale, background.blur,
//   background.slides[0].audioVizColor, fontPresets.<id>.family
// - annotation defaults: implicit vs explicit type=annotation (only textColor) render identically;
//   explicit bgColor override renders differently.
// - background.renderStartsAtZero: false vs true with an animated background video at exportRange.start=1.
// - one short MP4 render of a preset-applied project.
// Run: node scripts/smoke-style.mjs   (requires `npm run build`; outputs in .tmp/style/smoke/)
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'bin', 'pomchat.mjs');
const outDir = path.join(root, '.tmp', 'style', 'smoke');
const cacheDir = path.join(root, '.tmp', 'style', 'cache');
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(cacheDir, { recursive: true });

const abs = (...parts) => path.join(root, ...parts);
const md5File = (file) => crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex');
const startedAll = Date.now();
const evidence = { styleSet: [], stills: [], annotation: {}, renderStartsAtZero: {}, shortRender: null };

const runCli = (args, { expectStatus = 0 } = {}) => {
  const started = Date.now();
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 10 * 60 * 1000,
    env: { ...process.env, POMCHAT_CACHE_DIR: cacheDir },
  });
  const elapsedMs = Date.now() - started;
  if (result.error) throw result.error;
  if (result.status !== expectStatus) {
    throw new Error(`pomchat ${args.join(' ')} exited ${result.status} (expected ${expectStatus}) in ${elapsedMs}ms\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  }
  let json = null;
  if (args.includes('--json')) {
    try {
      json = JSON.parse(result.stdout);
    } catch (error) {
      throw new Error(`Invalid JSON from pomchat ${args.join(' ')}: ${error}\nstdout:\n${result.stdout}`);
    }
  }
  return { ...result, json, elapsedMs };
};

const writeJson = (file, value) => {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
};

const still = (label, projectFile, frame = 6) => {
  const out = path.join(outDir, `${label}.png`);
  const result = runCli(['still', projectFile, '-o', out, '--frame', String(frame), '--json']);
  assert.equal(result.json.ok, true, `${label}: still ok`);
  assert.equal(result.json.frame, frame, `${label}: frame`);
  const png = fs.readFileSync(out);
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${label}: PNG signature`);
  const md5 = md5File(out);
  evidence.stills.push({ label, project: projectFile, out, frame, width: result.json.width, height: result.json.height, md5, elapsedMs: result.elapsedMs });
  return { out, md5, elapsedMs: result.elapsedMs };
};

// ---------------------------------------------------------------------------
// Base project for the five style-domain frame diffs
// ---------------------------------------------------------------------------
const baseDoc = {
  projectId: 'style-smoke',
  projectTitle: 'Style Smoke',
  fps: 10,
  dimensions: { width: 320, height: 180 },
  chatLayout: {
    paddingTop: 0, paddingBottom: 8, paddingX: 8, paddingLeft: 8, paddingRight: 8,
    bubbleScale: 1, bubbleMaxWidthPercent: 78, bubbleLineHeight: 1.2, avatarSize: 28,
    speakerNameSize: 11, timestampSize: 8, animationStyle: 'none', animationDuration: 0,
    maxVisibleBubbles: 3, showAvatar: false, showSpeakerName: true, showTimestamp: false,
    interruptionEnabled: false, showMeta: true, compactMode: false, compactSpacing: 6,
    independentTracksEnabled: false, trackCount: 1,
  },
  background: {
    image: abs('examples', 'demo', 'assets', 'background.png'),
    blur: 0,
    brightness: 1,
    fit: 'cover',
    position: 'center',
    slides: [
      {
        id: 'viz', type: 'audio-viz', layer: 'background', start: 0, end: 1.2,
        audioVizMode: 'spectrum', audioVizColorMode: 'solid', audioVizColor: '#ED7E96',
        audioVizBars: 32, audioVizGain: 5, audioVizSmoothing: 0.04, audioVizWidth: 260, audioVizHeight: 34,
        audioVizAlignment: 'bottom', offsetY: 58, inheritBackgroundFilters: false, opacity: 1, scale: 1,
      },
    ],
  },
  audioPath: abs('examples', 'demo', 'assets', 'demo-audio.m4a'),
  exportRange: { start: 0, end: 1.2 },
  exportRangeCustomized: false,
  exportFormat: 'mp4',
  exportQuality: 'fast',
  exportHardware: 'cpu',
  exportParallelSegments: false,
  fontPresets: {
    smoke: {
      id: 'smoke', name: 'Smoke Font', family: 'PomChat_Font_Disabled',
      filePath: abs('examples', 'parity', 'fonts', 'JetBrainsMono.ttf'), weight: '400', style: 'normal',
    },
  },
  speakers: {
    A: {
      name: 'Alice', avatar: '', side: 'left', type: 'speaker', showAvatar: false,
      style: {
        bgColor: '#2563eb', textColor: '#ffffff', nameColor: '#ffffff', borderRadius: 14,
        opacity: 0.92, borderWidth: 0, paddingX: 10, paddingY: 6, shadowSize: 1,
        fontFamily: '"PomChat_Font_Smoke", sans-serif', nameFontFamily: '"PomChat_Font_Smoke", sans-serif',
        fontSize: 24, fontWeight: 'normal', bubbleShadow: true, textShadow: true,
      },
    },
  },
  content: [
    { start: 0.1, end: 1.1, speaker: 'A', type: 'text', text: 'Style smoke 123 **font**', visible: true, clearBubblesBefore: false },
  ],
};

const baseFile = path.join(outDir, 'base.pomchat');
writeJson(baseFile, baseDoc);
const baseline = still('baseline', baseFile, 6);
console.log(`Baseline still frame 6: md5=${baseline.md5} (${baseline.elapsedMs}ms)`);

const diffCases = [
  { name: 'style-bgColor', domain: 'speaker.style', path: 'speakers.A.style.bgColor', value: '#e11d48' },
  { name: 'layout-bubbleScale', domain: 'chatLayout', path: 'chatLayout.bubbleScale', value: '1.35' },
  { name: 'background-blur', domain: 'background', path: 'background.blur', value: '10' },
  { name: 'slide-audioVizColor', domain: 'slides[]', path: 'background.slides[0].audioVizColor', value: '#22c55e' },
  { name: 'fontPresets-family', domain: 'fontPresets', path: 'fontPresets.smoke.family', value: 'PomChat_Font_Smoke' },
];

for (const item of diffCases) {
  const projectFile = path.join(outDir, `${item.name}.pomchat`);
  fs.copyFileSync(baseFile, projectFile);
  const setResult = runCli(['style', 'set', projectFile, item.path, item.value, '--json']);
  assert.equal(setResult.json.ok, true, `${item.name}: style set ok`);
  assert.equal(setResult.json.changed, true, `${item.name}: changed`);
  assert.equal(setResult.json.valid, true, `${item.name}: valid`);
  evidence.styleSet.push({
    name: item.name,
    domain: item.domain,
    path: item.path,
    previousValue: setResult.json.previousValue,
    value: setResult.json.value,
    elapsedMs: setResult.elapsedMs,
  });
  const shot = still(item.name, projectFile, 6);
  assert.notEqual(shot.md5, baseline.md5, `${item.name}: rendered frame must change (${shot.md5} == ${baseline.md5})`);
  evidence.styleSet[evidence.styleSet.length - 1].stillMd5 = shot.md5;
  evidence.styleSet[evidence.styleSet.length - 1].stillElapsedMs = shot.elapsedMs;
  console.log(`${item.domain}: ${item.path} = ${setResult.json.value} -> md5 ${baseline.md5} !== ${shot.md5} (set ${setResult.elapsedMs}ms, still ${shot.elapsedMs}ms)`);
}

// ---------------------------------------------------------------------------
// Annotation defaults: explicit type=annotation (only textColor) must render
// identically to the implicit default ANNOTATION speaker.
// ---------------------------------------------------------------------------
const annotationBase = {
  projectTitle: 'Annotation Default Smoke',
  fps: 5,
  dimensions: { width: 240, height: 120 },
  exportRange: { start: 0, end: 1 },
  audioPath: '',
  background: { image: '', slides: [] },
  chatLayout: {
    paddingTop: 0, paddingBottom: 8, paddingX: 8, paddingLeft: 8, paddingRight: 8,
    bubbleScale: 0.6, bubbleMaxWidthPercent: 80, bubbleLineHeight: 1.2, avatarSize: 24,
    speakerNameSize: 10, timestampSize: 8, animationStyle: 'none', animationDuration: 0,
    maxVisibleBubbles: 2, showAvatar: false, showSpeakerName: false, showTimestamp: false,
    interruptionEnabled: false, showMeta: true, compactMode: false, compactSpacing: 6,
    independentTracksEnabled: false, trackCount: 1,
  },
  speakers: {
    A: { name: 'A', avatar: '', side: 'left', type: 'speaker', showAvatar: false },
  },
  content: [
    { start: 0, end: 1, speaker: 'ANNOTATION', type: 'text', text: 'Annotation default test', visible: true },
  ],
};
const implicitFile = path.join(outDir, 'annotation-implicit.pomchat');
writeJson(implicitFile, annotationBase);
const implicitShot = still('annotation-implicit', implicitFile, 3);

const explicitDoc = JSON.parse(JSON.stringify(annotationBase));
explicitDoc.speakers.ANNOTATION = { type: 'annotation', side: 'center', style: { textColor: '#ffffff' } };
const explicitFile = path.join(outDir, 'annotation-explicit.pomchat');
writeJson(explicitFile, explicitDoc);
const explicitShot = still('annotation-explicit', explicitFile, 3);
assert.equal(explicitShot.md5, implicitShot.md5, 'explicit type=annotation with only textColor must merge annotation defaults and match implicit ANNOTATION');

const blueDoc = JSON.parse(JSON.stringify(annotationBase));
blueDoc.speakers.ANNOTATION = { type: 'annotation', side: 'center', style: { bgColor: '#2563eb', textColor: '#ffffff' } };
const blueFile = path.join(outDir, 'annotation-explicit-blue.pomchat');
writeJson(blueFile, blueDoc);
const blueShot = still('annotation-explicit-blue', blueFile, 3);
assert.notEqual(blueShot.md5, implicitShot.md5, 'explicit bgColor override must change the rendered annotation bubble');
evidence.annotation = {
  implicitMd5: implicitShot.md5,
  explicitOnlyTextColorMd5: explicitShot.md5,
  explicitBlueBgMd5: blueShot.md5,
  defaultMergedMatchesImplicit: explicitShot.md5 === implicitShot.md5,
  bgOverrideDiffers: blueShot.md5 !== implicitShot.md5,
};
console.log(`Annotation defaults: implicit=${implicitShot.md5}, explicit(textColor only)=${explicitShot.md5} (equal), explicit blue=${blueShot.md5} (differs)`);

// ---------------------------------------------------------------------------
// background.renderStartsAtZero: false vs true on animated background video
// ---------------------------------------------------------------------------
const videoDoc = {
  projectTitle: 'StartsAtZero Smoke',
  fps: 5,
  dimensions: { width: 160, height: 90 },
  exportRange: { start: 1, end: 2 },
  audioPath: '',
  background: {
    image: abs('examples', 'parity', 'assets', 'bg-video.mp4'),
    blur: 0, brightness: 1, fit: 'cover', position: 'center', duration: 2.5,
    renderStartsAtZero: false, slides: [],
  },
  chatLayout: {
    paddingTop: 0, paddingBottom: 4, paddingX: 4, paddingLeft: 4, paddingRight: 4,
    bubbleScale: 0.4, bubbleMaxWidthPercent: 70, bubbleLineHeight: 1.2, avatarSize: 12,
    speakerNameSize: 8, timestampSize: 8, animationStyle: 'none', animationDuration: 0,
    maxVisibleBubbles: 1, showAvatar: false, showSpeakerName: false, showTimestamp: false,
    interruptionEnabled: false, showMeta: true, compactMode: false, compactSpacing: 4,
    independentTracksEnabled: false, trackCount: 1,
  },
  speakers: {
    A: { name: 'A', avatar: '', side: 'left', type: 'speaker', showAvatar: false },
  },
  content: [
    { start: 0, end: 3, speaker: 'A', type: 'text', text: 'bg', visible: false },
  ],
};
const startsFalseFile = path.join(outDir, 'starts-false.pomchat');
writeJson(startsFalseFile, videoDoc);
const startsFalseShot = still('starts-false', startsFalseFile, 0);

const startsTrueFile = path.join(outDir, 'starts-true.pomchat');
fs.copyFileSync(startsFalseFile, startsTrueFile);
const startsSet = runCli(['style', 'set', startsTrueFile, 'background.renderStartsAtZero', 'true', '--json']);
assert.equal(startsSet.json.ok, true);
assert.equal(startsSet.json.value, true);
assert.equal(startsSet.json.changed, true);
const startsTrueShot = still('starts-true', startsTrueFile, 0);
assert.notEqual(startsTrueShot.md5, startsFalseShot.md5, 'renderStartsAtZero true vs false must change the rendered background-video frame');
evidence.renderStartsAtZero = {
  setElapsedMs: startsSet.elapsedMs,
  falseMd5: startsFalseShot.md5,
  trueMd5: startsTrueShot.md5,
  differs: startsTrueShot.md5 !== startsFalseShot.md5,
};
console.log(`renderStartsAtZero: false=${startsFalseShot.md5}, true=${startsTrueShot.md5} (differs, set ${startsSet.elapsedMs}ms)`);

// ---------------------------------------------------------------------------
// Short MP4 render after applying a built-in preset (proves style + render pipeline)
// ---------------------------------------------------------------------------
const shortDoc = {
  projectTitle: 'Style Short Render',
  fps: 5,
  dimensions: { width: 160, height: 90 },
  exportRange: { start: 0, end: 0.8 },
  audioPath: '',
  background: { image: '', blur: 0, brightness: 1, fit: 'cover', position: 'center', slides: [] },
  chatLayout: {
    paddingTop: 0, paddingBottom: 4, paddingX: 4, paddingLeft: 4, paddingRight: 4,
    bubbleScale: 0.5, bubbleMaxWidthPercent: 80, bubbleLineHeight: 1.2, avatarSize: 12,
    speakerNameSize: 8, timestampSize: 8, animationStyle: 'none', animationDuration: 0,
    maxVisibleBubbles: 1, showAvatar: false, showSpeakerName: false, showTimestamp: false,
    interruptionEnabled: false, showMeta: true, compactMode: false, compactSpacing: 4,
    independentTracksEnabled: false, trackCount: 1,
  },
  speakers: {
    A: { name: 'A', avatar: '', side: 'left', type: 'speaker', showAvatar: false, style: { bgColor: '#2563eb', textColor: '#ffffff', fontSize: 12 } },
  },
  content: [
    { start: 0, end: 0.8, speaker: 'A', type: 'text', text: 'Preset neon', visible: true },
  ],
};
const shortFile = path.join(outDir, 'short.pomchat');
writeJson(shortFile, shortDoc);
const apply = runCli(['style', 'preset', 'apply', shortFile, 'neon', '--speaker', 'A', '--json']);
assert.equal(apply.json.ok, true);
assert.equal(apply.json.valid, true);
const shortOut = path.join(outDir, 'short.mp4');
const shortRender = runCli(['render', shortFile, '-o', shortOut, '--range', '0-0.6', '--quality', 'fast', '--hardware', 'cpu', '--json']);
assert.equal(shortRender.json.ok, true);
assert.ok(fs.existsSync(shortOut) && fs.statSync(shortOut).size > 1000, 'short render output should exist');
const streams = shortRender.json.renderDiagnostics?.outputMedia?.streams || [];
assert.ok(streams.some((stream) => stream.codecType === 'video'), 'short render should contain a video stream');
evidence.shortRender = {
  preset: 'neon',
  applyElapsedMs: apply.elapsedMs,
  renderElapsedMs: shortRender.elapsedMs,
  output: shortOut,
  bytes: fs.statSync(shortOut).size,
  videoCodec: streams.find((stream) => stream.codecType === 'video')?.codecName || null,
};
console.log(`Short render after preset apply: ${shortOut} (${evidence.shortRender.bytes} bytes, ${shortRender.elapsedMs}ms)`);

const summary = {
  ok: true,
  totalElapsedMs: Date.now() - startedAll,
  stillCount: evidence.stills.length,
  styleSet: evidence.styleSet,
  annotation: evidence.annotation,
  renderStartsAtZero: evidence.renderStartsAtZero,
  shortRender: evidence.shortRender,
};
process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
