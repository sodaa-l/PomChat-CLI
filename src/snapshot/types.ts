// Shared types/limits for the headless bubble snapshot (long image) renderer.
// Browser-safe: imported by src/snapshot/* (Remotion bundle) and src/core/* (Node).
import type { SpeakerConfig } from '../remotion/types';

export type SnapshotBackgroundMode = 'project' | 'transparent' | 'solid' | 'custom-image';
export type SnapshotBackgroundSizing = 'fit-width' | 'tile';
export type SnapshotTileAlign = 'left' | 'center' | 'right';

export interface SnapshotStyle {
  backgroundMode: SnapshotBackgroundMode;
  backgroundColor: string;
  customBackgroundImage: string;
  backgroundImageSizing: SnapshotBackgroundSizing;
  tileAlign: SnapshotTileAlign;
  backgroundBlur: number;
  backgroundBrightness: number;
  sidePadding: number;
  bubbleWidthPercent: number;
  exportScale: number;
}

/** Defaults from upstream src/App.tsx DEFAULT_UI_CONFIG bubbleSnapshot* fields. */
export const SNAPSHOT_STYLE_DEFAULTS: SnapshotStyle = {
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
};

export const SNAPSHOT_COMPOSITION_ID = 'BubbleSnapshot';
export const SNAPSHOT_FPS = 30;
/** Tiny canvas height used only by the layout measurement pass. */
export const SNAPSHOT_MEASURE_CANVAS_HEIGHT = 16;
export const SNAPSHOT_HEIGHT_MARKER = 'POMCHAT_SNAPSHOT_HEIGHT:';

// Safety limits (large-image / memory guards).
export const SNAPSHOT_MAX_SUBTITLES = 100;
export const SNAPSHOT_MAX_OUTPUT_SIDE = 16384;
export const SNAPSHOT_MAX_OUTPUT_PIXELS = 64_000_000;

export const SNAPSHOT_VIDEO_EXT_RE = /\.(mp4|webm|mov|mkv|m4v)(\?|$)/i;

export interface SnapshotSubtitleItem {
  key: string;
  start: number;
  end: number;
  speakerId: string;
  text: string;
}

export interface SnapshotCompositionProps {
  mode: 'measure' | 'render';
  /** Composition width/height in px (measure: snapshotWidth x 16; render: exportWidth x exportHeight). */
  canvasWidth: number;
  canvasHeight: number;
  /** Base (unscaled) snapshot width incl. side padding. */
  snapshotWidth: number;
  /** Base (unscaled) content height incl. top/bottom padding; 0 in measure mode. */
  snapshotHeight: number;
  exportScale: number;
  /** inner content width (canvasWidth - chatLayout paddingLeft/Right, min 240) */
  contentWidth: number;
  subtitles: SnapshotSubtitleItem[];
  speakers: Record<string, SpeakerConfig>;
  chatLayout: Record<string, any>;
  fontPresets?: Record<string, any>;
  /** Chosen background image (project background.image or custom image), already a media URL or ''. */
  backgroundImageSrc: string;
  backgroundMode: SnapshotBackgroundMode;
  backgroundColor: string;
  backgroundImageSizing: SnapshotBackgroundSizing;
  tileAlign: SnapshotTileAlign;
  backgroundBlur: number;
  backgroundBrightness: number;
  sidePadding: number;
  bubbleWidthPercent: number;
  /** Desktop base color when mode is project/custom-image: #0f172a (dark UI) or #f8fafc (light UI). */
  fallbackBackgroundColor: string;
}
