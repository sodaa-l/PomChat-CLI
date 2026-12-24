// Shared enums, limits and defaults for the project schema, static validator and `init`.
// Defaults mirror src/core/project.ts (which mirrors upstream src/App.tsx). Keep them in sync
// when the upstream defaults change.
import { AUDIO_VIZ_BAR_LIMITS, AUDIO_VIZ_GAIN_LIMITS, AUDIO_VIZ_SMOOTHING_LIMITS } from '../remotion/audioVizGrid';
import { AUDIO_VIZ_DEFAULT_ALIGNMENT, AUDIO_VIZ_DEFAULT_COLOR, AUDIO_VIZ_DEFAULT_COLORS, AUDIO_VIZ_DEFAULT_MODE, AUDIO_VIZ_MAX_COLORS, AUDIO_VIZ_MIN_COLORS } from '../remotion/audioVizLayout';

export const SCHEMA_VERSION = '0.2.0';

export const EXPORT_FORMATS = ['mp4', 'mov-alpha', 'webm-alpha'] as const;
export const EXPORT_QUALITIES = ['fast', 'balance', 'high'] as const;
export const EXPORT_HARDWARE_VALUES = ['auto', 'gpu', 'cpu'] as const;
export const ANIMATION_STYLES = ['none', 'fade', 'rise', 'pop', 'slide', 'blur'] as const;
export const FIT_VALUES = ['cover', 'contain', 'fill'] as const;
export const POSITION_VALUES = [
  'center', 'top', 'bottom', 'left', 'right',
  'top-left', 'top-right', 'bottom-left', 'bottom-right',
] as const;
export const SIDE_VALUES = ['left', 'right', 'center'] as const;
export const SPEAKER_TYPES = ['speaker', 'annotation'] as const;
export const SPEAKER_THEMES = ['dark', 'light'] as const;
export const SLIDE_TYPES = ['image', 'text', 'audio-viz'] as const;
export const SLIDE_LAYERS = ['background', 'overlay'] as const;
export const TEXT_ALIGNS = ['left', 'center', 'right'] as const;
export const FONT_STYLES = ['normal', 'italic'] as const;

export const AUDIO_VIZ_LIMITS = {
  bars: { min: AUDIO_VIZ_BAR_LIMITS.min, max: AUDIO_VIZ_BAR_LIMITS.max },
  gain: { min: AUDIO_VIZ_GAIN_LIMITS.min, max: AUDIO_VIZ_GAIN_LIMITS.max },
  smoothing: { min: AUDIO_VIZ_SMOOTHING_LIMITS.min, max: AUDIO_VIZ_SMOOTHING_LIMITS.max },
  colors: { min: AUDIO_VIZ_MIN_COLORS, max: AUDIO_VIZ_MAX_COLORS },
} as const;

export const AUDIO_VIZ_DEFAULTS = {
  mode: AUDIO_VIZ_DEFAULT_MODE,
  color: AUDIO_VIZ_DEFAULT_COLOR,
  colors: [...AUDIO_VIZ_DEFAULT_COLORS],
  alignment: AUDIO_VIZ_DEFAULT_ALIGNMENT,
} as const;

export const DIMENSION_MIN = 16;
export const BUBBLE_MAX_WIDTH_PERCENT = { min: 15, max: 95 } as const;

export const DEFAULT_CHAT_LAYOUT: Record<string, unknown> = {
  paddingTop: 0,
  topFadeEnabled: false,
  topFadeHeight: 120,
  paddingBottom: 40,
  paddingX: 48,
  paddingLeft: 48,
  paddingRight: 48,
  bubbleScale: 1.5,
  bubbleMaxWidthPercent: 70,
  bubbleLineHeight: 1.35,
  avatarSize: 80,
  speakerNameSize: 22,
  timestampFontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  timestampSize: 16,
  timestampColor: '#FFFFFFA6',
  animationStyle: 'rise',
  animationDuration: 0.2,
  maxVisibleBubbles: 15,
  showAvatar: true,
  showSpeakerName: true,
  showTimestamp: true,
  interruptionEnabled: false,
  showMeta: true,
  compactMode: false,
  compactSpacing: 14,
  independentTracksEnabled: false,
  trackCount: 1,
};

export const DEFAULT_BUBBLE_STYLE: Record<string, unknown> = {
  bgColor: '#2563eb',
  textColor: '#ffffff',
  nameColor: '#ffffff',
  nameStrokeWidth: 0,
  nameStrokeColor: '#000000',
  borderRadius: 28,
  opacity: 0.9,
  borderWidth: 0,
  avatarBorderColor: '#ffffff',
  avatarBorderWidth: 4,
  borderColor: '#ffffff',
  borderOpacity: 1,
  margin: 14,
  paddingX: 20,
  paddingY: 12,
  shadowSize: 1,
  fontFamily: 'system-ui',
  fontSize: 30,
  fontWeight: 'normal',
  nameFontFamily: 'system-ui',
  nameFontWeight: '700',
  bubbleShadow: true,
  textShadow: true,
  trackIndex: 1,
  trackPaddingLeft: 5,
  trackPaddingRight: 5,
};

export const DEFAULT_ANNOTATION_STYLE: Record<string, unknown> = {
  ...DEFAULT_BUBBLE_STYLE,
  bgColor: '#111827',
  textColor: '#ffffff',
  borderRadius: 28,
  annotationBorderRadius: 28,
  paddingX: 24,
  paddingY: 12,
  maxWidth: 720,
  fontSize: 24,
  annotationPosition: 'bottom',
  annotationAlign: 'center',
  annotationTextAlign: 'center',
  annotationMarginX: 0,
  annotationFollowGlobalPadding: true,
};

export const isOneOf = <T extends readonly string[]>(values: T, candidate: unknown): candidate is T[number] =>
  typeof candidate === 'string' && (values as readonly string[]).includes(candidate);

export const isPlainObject = (value: unknown): value is Record<string, any> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

// Lowercase common CSS named colors accepted by both the schema and validate.
// (Full CSS Color 4 named-color table is deliberately not included; hex and functional notation
// cover upstream color pickers, and this whitelist keeps misspellings like "brandBlue" invalid.)
export const COLOR_NAMED = [
  'transparent', 'black', 'white', 'red', 'green', 'blue', 'yellow', 'cyan', 'aqua',
  'magenta', 'fuchsia', 'gray', 'grey', 'silver', 'maroon', 'olive', 'lime', 'teal',
  'navy', 'purple', 'orange', 'pink', 'brown', 'gold', 'indigo', 'violet', 'coral',
  'crimson', 'salmon', 'khaki', 'beige', 'ivory', 'lavender', 'turquoise', 'tan',
] as const;

const COLOR_NUMBER = '[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)';
const COLOR_CHANNEL = `${COLOR_NUMBER}(?:%|deg|rad|grad|turn)?`;
const COLOR_SEPARATOR = '(?:\\s*[,/]\\s*|\\s+)';

export const COLOR_PATTERN = new RegExp(
  `^(?:#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})` +
  `|(?:rgb|rgba|hsl|hsla)\\(\\s*${COLOR_CHANNEL}${COLOR_SEPARATOR}${COLOR_CHANNEL}${COLOR_SEPARATOR}${COLOR_CHANNEL}(?:${COLOR_SEPARATOR}${COLOR_CHANNEL})?\\s*\\)` +
  `|(?:${COLOR_NAMED.join('|')}))$`,
);

export const isColorString = (value: unknown): value is string =>
  typeof value === 'string' && COLOR_PATTERN.test(value.trim());
