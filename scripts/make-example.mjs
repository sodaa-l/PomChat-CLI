// Generates the synthetic demo project under examples/demo/.
// - PNG assets are drawn pixel-by-pixel in pure Node (zlib) — no external images.
// - Audio is synthesized with FFmpeg (lavfi aevalsrc) into AAC (.m4a).
// Run: node scripts/make-example.mjs
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const demoDir = path.join(root, 'examples', 'demo');
const assetsDir = path.join(demoDir, 'assets');
fs.mkdirSync(assetsDir, { recursive: true });

// ---------- minimal PNG writer (RGBA, 8-bit, filter 0) ----------
const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

const crc32 = (buffer) => {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) crc = crcTable[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
};

const chunk = (type, data) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuffer = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
};

const writePng = (filePath, width, height, pixelAt) => {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter: none
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = pixelAt(x, y);
      const offset = rowStart + 1 + x * 4;
      raw[offset] = r;
      raw[offset + 1] = g;
      raw[offset + 2] = b;
      raw[offset + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  fs.writeFileSync(filePath, png);
  return png.length;
};

const mix = (a, b, t) => a + (b - a) * t;
const clampByte = (v) => Math.max(0, Math.min(255, Math.round(v)));
const hex = (value) => [parseInt(value.slice(1, 3), 16), parseInt(value.slice(3, 5), 16), parseInt(value.slice(5, 7), 16)];

// ---------- background.png (1280x720 dark gradient with soft glows) ----------
const bgW = 1280;
const bgH = 720;
const bgBytes = writePng(path.join(assetsDir, 'background.png'), bgW, bgH, (x, y) => {
  const u = x / (bgW - 1);
  const v = y / (bgH - 1);
  const top = hex('#0b1220');
  const bottom = hex('#1e293b');
  let r = mix(top[0], bottom[0], v);
  let g = mix(top[1], bottom[1], v);
  let b = mix(top[2], bottom[2], v);
  const glow = (cx, cy, radius, color, strength) => {
    const dx = (u - cx) * bgW;
    const dy = (v - cy) * bgH;
    const d = Math.sqrt(dx * dx + dy * dy) / radius;
    if (d >= 1) return;
    const t = (1 - d) ** 2 * strength;
    r = mix(r, color[0], t);
    g = mix(g, color[1], t);
    b = mix(b, color[2], t);
  };
  glow(0.18, 0.16, 520, hex('#2563eb'), 0.55);
  glow(0.86, 0.82, 560, hex('#7c3aed'), 0.5);
  glow(0.62, 0.1, 320, hex('#06b6d4'), 0.22);
  // subtle vignette
  const cx = u - 0.5;
  const cy = v - 0.5;
  const vignette = 1 - Math.min(1, (cx * cx + cy * cy) * 1.25);
  return [clampByte(r * vignette), clampByte(g * vignette), clampByte(b * vignette), 255];
});

// ---------- avatar PNGs (160x160 RGBA, transparent corners) ----------
const makeAvatar = (filePath, backgroundHex, shirtHex, hairHex, skinHex) => {
  const size = 160;
  const bg = hex(backgroundHex);
  const shirt = hex(shirtHex);
  const hair = hex(hairHex);
  const skin = hex(skinHex);
  return writePng(filePath, size, size, (x, y) => {
    const cx = x - (size - 1) / 2;
    const cy = y - (size - 1) / 2;
    const dist = Math.sqrt(cx * cx + cy * cy);
    if (dist > size / 2 - 1) return [0, 0, 0, 0];
    // background with soft radial highlight
    const light = Math.max(0, 1 - dist / (size / 2));
    let r = mix(bg[0], 255, light * 0.18);
    let g = mix(bg[1], 255, light * 0.18);
    let b = mix(bg[2], 255, light * 0.18);
    // shoulders (ellipse at bottom)
    const shoulder = ((cx / 58) ** 2 + ((cy - 78) / 52) ** 2);
    if (shoulder <= 1) {
      const shade = 0.85 + 0.15 * (1 - Math.sqrt(shoulder));
      return [clampByte(shirt[0] * shade), clampByte(shirt[1] * shade), clampByte(shirt[2] * shade), 255];
    }
    // hair (circle slightly above center)
    const hairDist = Math.sqrt(cx * cx + (cy + 12) ** 2);
    if (hairDist <= 34) {
      return [hair[0], hair[1], hair[2], 255];
    }
    // face
    const face = ((cx / 26) ** 2 + ((cy + 4) / 30) ** 2);
    if (face <= 1) {
      // simple eyes
      const eyeL = Math.sqrt((cx + 10) ** 2 + (cy + 2) ** 2);
      const eyeR = Math.sqrt((cx - 10) ** 2 + (cy + 2) ** 2);
      if (eyeL < 3.4 || eyeR < 3.4) return [30, 41, 59, 255];
      // smile arc
      const smile = Math.sqrt(cx * cx + (cy - 6) ** 2);
      if (cy > 10 && smile > 11 && smile < 14.5 && Math.abs(cx) < 11) return [30, 41, 59, 255];
      return [skin[0], skin[1], skin[2], 255];
    }
    return [clampByte(r), clampByte(g), clampByte(b), 255];
  });
};

const avatarABytes = makeAvatar(path.join(assetsDir, 'avatar-a.png'), '#3b82f6', '#1d4ed8', '#0f172a', '#f8d5bd');
const avatarBBytes = makeAvatar(path.join(assetsDir, 'avatar-b.png'), '#10b981', '#047857', '#7c2d12', '#f1c7a4');

// ---------- audio (8s AAC m4a via FFmpeg aevalsrc) ----------
const ffmpeg = process.env.POMCHAT_FFMPEG || 'ffmpeg';
const audioPath = path.join(assetsDir, 'demo-audio.m4a');
const audioExpr = 'aevalsrc=0.30*sin(2*PI*220*t)*(0.45+0.45*sin(2*PI*1.5*t))+0.20*sin(2*PI*330*t)*(0.5+0.5*sin(2*PI*2.5*t))+0.12*sin(2*PI*660*t)*(0.5+0.5*sin(2*PI*4*t)):s=48000:d=8';
const audioResult = spawnSync(ffmpeg, [
  '-y', '-hide_banner', '-loglevel', 'error',
  '-f', 'lavfi', '-i', audioExpr,
  '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart',
  audioPath,
], { stdio: 'inherit', windowsHide: true });
if (audioResult.status !== 0) {
  throw new Error('Failed to synthesize demo audio with ffmpeg. Ensure ffmpeg is on PATH or set POMCHAT_FFMPEG.');
}

// ---------- project file ----------
const bubbleStyle = {
  bgColor: '#2563eb',
  textColor: '#ffffff',
  nameColor: '#ffffff',
  nameStrokeWidth: 0,
  nameStrokeColor: '#000000',
  borderRadius: 24,
  opacity: 0.94,
  borderWidth: 0,
  avatarBorderColor: '#ffffff',
  avatarBorderWidth: 4,
  borderColor: '#ffffff',
  borderOpacity: 1,
  margin: 10,
  paddingX: 18,
  paddingY: 10,
  shadowSize: 1,
  fontFamily: 'system-ui',
  fontSize: 24,
  fontWeight: 'normal',
  trackIndex: 1,
  trackPaddingLeft: 5,
  trackPaddingRight: 5,
};

const slideBase = {
  visible: true,
  isTemplate: false,
  fit: 'cover',
  position: 'center',
  scale: 1,
  offsetX: 0,
  offsetY: 0,
  rotation: 0,
  inheritBackgroundFilters: false,
  opacity: 1,
  imageBorderColor: '#FFFFFF',
  imageBorderWidth: 0,
  imageShadowColor: '#00000066',
  imageShadowSize: 0,
  textColor: '#F8FAFC',
  textStrokeColor: '#000000',
  textStrokeWidth: 0,
  textShadowColor: '#000000AA',
  textShadowSize: 2,
  fontFamily: 'system-ui',
  fontWeight: '700',
  textAlign: 'center',
  audioVizMode: 'spectrum',
  audioVizColorMode: 'gradient',
  audioVizColor: '#38BDF8',
  audioVizColors: ['#38BDF8', '#818CF8', '#C084FC'],
  audioVizCornerStyle: 'rounded',
  audioVizAlignment: 'bottom',
};

const project = {
  projectId: 'pomchat-cli-demo',
  projectTitle: 'PomChat CLI Demo',
  fps: 30,
  dimensions: { width: 1280, height: 720 },
  chatLayout: {
    paddingTop: 0,
    paddingBottom: 32,
    paddingX: 40,
    paddingLeft: 40,
    paddingRight: 40,
    bubbleScale: 1,
    bubbleMaxWidthPercent: 64,
    bubbleLineHeight: 1.3,
    avatarSize: 64,
    speakerNameSize: 18,
    timestampFontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
    timestampSize: 14,
    timestampColor: '#FFFFFFA6',
    animationStyle: 'rise',
    animationDuration: 0.2,
    maxVisibleBubbles: 3,
    showAvatar: true,
    showSpeakerName: true,
    showTimestamp: true,
    interruptionEnabled: false,
    showMeta: true,
    compactMode: false,
    compactSpacing: 14,
    independentTracksEnabled: false,
    trackCount: 1,
  },
  background: {
    image: 'assets/background.png',
    blur: 0,
    brightness: 1,
    fit: 'cover',
    position: 'center',
    slides: [
      {
        ...slideBase,
        id: 'slide-title',
        type: 'text',
        name: 'Title',
        image: '',
        text: 'PomChat CLI · 合成样例',
        start: 0,
        end: 8,
        offsetY: -272,
        backgroundOrder: 0,
        overlayOrder: 0,
        layer: 'background',
        animationStyle: 'fade',
        animationDuration: 0.4,
        fontSize: 36,
      },
      {
        ...slideBase,
        id: 'slide-viz',
        type: 'audio-viz',
        name: 'Audio Viz',
        image: '',
        text: '',
        start: 0.2,
        end: 7.9,
        offsetY: -178,
        backgroundOrder: 1,
        overlayOrder: 1,
        layer: 'background',
        animationStyle: 'fade',
        animationDuration: 0.3,
        fontSize: 96,
        audioVizBars: 40,
        audioVizGain: 5,
        audioVizSmoothing: 0.06,
        audioVizWidth: 460,
        audioVizHeight: 70,
      },
    ],
  },
  audioPath: 'assets/demo-audio.m4a',
  assPath: '',
  subtitleFormat: 'ass',
  exportRange: { start: 0, end: 8 },
  exportRangeCustomized: false,
  exportQuality: 'balance',
  exportHardware: 'auto',
  exportConcurrency: null,
  exportParallelSegments: false,
  exportFormat: 'mp4',
  exportLogEnabled: false,
  filenameTemplate: '{title}',
  customFilename: '',
  fontPresets: {},
  speakers: {
    A: {
      name: '小艾',
      avatar: 'assets/avatar-a.png',
      side: 'left',
      type: 'speaker',
      showAvatar: true,
      style: {
        ...bubbleStyle,
        bgColor: '#2563eb',
        textColor: '#ffffff',
        nameColor: '#e2e8f0',
        nameFontWeight: '600',
      },
    },
    B: {
      name: '小博',
      avatar: 'assets/avatar-b.png',
      side: 'right',
      type: 'speaker',
      showAvatar: true,
      style: {
        ...bubbleStyle,
        bgColor: '#f8fafc',
        textColor: '#0f172a',
        nameColor: '#e2e8f0',
        nameFontWeight: '600',
        borderWidth: 1,
        borderColor: '#cbd5e1',
      },
    },
    ANNOTATION: {
      name: '注释',
      avatar: '',
      side: 'center',
      type: 'annotation',
      showAvatar: false,
      style: {
        ...bubbleStyle,
        bgColor: '#111827',
        textColor: '#ffffff',
        nameColor: '#ffffff',
        borderRadius: 20,
        annotationBorderRadius: 20,
        opacity: 1,
        paddingX: 18,
        paddingY: 8,
        maxWidth: 720,
        fontSize: 18,
        fontWeight: '600',
        annotationPosition: 'top',
        annotationAlign: 'center',
        annotationTextAlign: 'center',
        annotationMarginX: 0,
        annotationFollowGlobalPadding: true,
      },
    },
  },
  // Note: upstream getActiveBubbleItems() lets clearBubblesBefore clear annotations too,
  // so this demo keeps clearBubblesBefore=false and relies on maxVisibleBubbles=3 instead.
  content: [
    { start: 0.5, end: 2.3, speaker: 'A', type: 'text', text: '大家好，欢迎来到 **PomChat CLI** 合成样例。', visible: true, clearBubblesBefore: false },
    { start: 1.8, end: 3.4, speaker: 'B', type: 'text', text: '右侧气泡示例：支持 **Markdown** 加粗与换行。\n第二行文本。', visible: true, clearBubblesBefore: false },
    { start: 3.7, end: 5.6, speaker: 'A', type: 'text', text: '第三条：气泡会按时间轴依次出现，旧气泡自然轮换。', visible: true, clearBubblesBefore: false },
    { start: 4.6, end: 6.4, speaker: 'B', type: 'text', text: '含音频可视化图层，无需任何外部素材。', visible: true, clearBubblesBefore: false },
    { start: 6.6, end: 7.8, speaker: 'A', type: 'text', text: '最后一条：用于验证视频与 PNG 静帧导出。', visible: true, clearBubblesBefore: false },
    { start: 2.6, end: 7.4, speaker: 'ANNOTATION', type: 'text', text: '合成样例 · Synthetic demo · No third-party assets', visible: true, clearBubblesBefore: false },
  ],
};

fs.writeFileSync(path.join(demoDir, 'demo.pomchat'), `${JSON.stringify(project, null, 2)}\n`, 'utf8');

console.log(JSON.stringify({
  demoDir,
  backgroundPng: bgBytes,
  avatarA: avatarABytes,
  avatarB: avatarBBytes,
  audio: fs.statSync(audioPath).size,
  project: path.join(demoDir, 'demo.pomchat'),
}, null, 2));
