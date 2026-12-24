import React from 'react';
/* eslint-disable react-refresh/only-export-components */
import { Composition, registerRoot } from 'remotion';
import { BubbleSnapshotComposition } from './BubbleSnapshotComposition';
import {
  SNAPSHOT_COMPOSITION_ID,
  SNAPSHOT_FPS,
  SNAPSHOT_MEASURE_CANVAS_HEIGHT,
  SNAPSHOT_STYLE_DEFAULTS,
  type SnapshotCompositionProps,
} from './types';

const defaultProps: SnapshotCompositionProps = {
  mode: 'measure',
  canvasWidth: 960,
  canvasHeight: SNAPSHOT_MEASURE_CANVAS_HEIGHT,
  snapshotWidth: 960,
  snapshotHeight: 0,
  exportScale: 1,
  contentWidth: 880,
  subtitles: [],
  speakers: {},
  chatLayout: {},
  fontPresets: {},
  backgroundImageSrc: '',
  backgroundMode: SNAPSHOT_STYLE_DEFAULTS.backgroundMode,
  backgroundColor: SNAPSHOT_STYLE_DEFAULTS.backgroundColor,
  backgroundImageSizing: SNAPSHOT_STYLE_DEFAULTS.backgroundImageSizing,
  tileAlign: SNAPSHOT_STYLE_DEFAULTS.tileAlign,
  backgroundBlur: SNAPSHOT_STYLE_DEFAULTS.backgroundBlur,
  backgroundBrightness: SNAPSHOT_STYLE_DEFAULTS.backgroundBrightness,
  sidePadding: SNAPSHOT_STYLE_DEFAULTS.sidePadding,
  bubbleWidthPercent: SNAPSHOT_STYLE_DEFAULTS.bubbleWidthPercent,
  fallbackBackgroundColor: '#0f172a',
};

const BubbleSnapshotRoot: React.FC = () => (
  <Composition
    id={SNAPSHOT_COMPOSITION_ID}
    component={BubbleSnapshotComposition as unknown as React.ComponentType<Record<string, unknown>>}
    width={960}
    height={SNAPSHOT_MEASURE_CANVAS_HEIGHT}
    fps={SNAPSHOT_FPS}
    durationInFrames={1}
    defaultProps={defaultProps}
    calculateMetadata={({ props }) => {
      const input = props as unknown as SnapshotCompositionProps;
      return {
        fps: SNAPSHOT_FPS,
        durationInFrames: 1,
        width: Math.max(1, Math.round(Number(input.canvasWidth) || 1)),
        height: Math.max(1, Math.round(Number(input.canvasHeight) || 1)),
      };
    }}
  />
);

registerRoot(BubbleSnapshotRoot);
