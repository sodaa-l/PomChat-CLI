// Built-in style presets (discoverable via `pomchat style preset list|show|apply`).
// Applying a preset writes concrete speaker.style / speakers.ANNOTATION.style values; rendering
// never depends on ui.presets. Preset exports use the desktop { speakers, annotations } shape.
import { DEFAULT_ANNOTATION_STYLE, DEFAULT_BUBBLE_STYLE } from './constants';

export type PresetScope = 'speaker' | 'annotation' | 'both';

export interface BuiltinPreset {
  name: string;
  description: string;
  scope: PresetScope;
  /** Complete concrete style object for normal speakers (null when scope excludes speakers). */
  style: Record<string, unknown> | null;
  /** Complete concrete style object for annotation speakers (null when scope excludes annotations). */
  annotationStyle: Record<string, unknown> | null;
  /** Optional chatLayout suggestion applied only with --with-layout. */
  layout: Record<string, unknown>;
}

const bubbleStyle = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  ...DEFAULT_BUBBLE_STYLE,
  nameFontFamily: 'system-ui',
  nameFontWeight: '700',
  bubbleShadow: true,
  textShadow: true,
  ...overrides,
});

const annotationStyle = (overrides: Record<string, unknown> = {}): Record<string, unknown> => {
  const base: Record<string, unknown> = {
    ...DEFAULT_ANNOTATION_STYLE,
    bubbleShadow: true,
    textShadow: true,
    ...overrides,
  };
  // Annotation bubbles do not render the speaker-name row; keep the built-in annotation
  // preset payload at the 31 annotation-relevant keys (QA verifies this shape) while
  // DEFAULT_ANNOTATION_STYLE itself stays aligned with the full catalog default set.
  delete base.nameFontFamily;
  delete base.nameFontWeight;
  return base;
};

export const BUILTIN_PRESETS: readonly BuiltinPreset[] = [
  {
    name: 'default',
    description: '上游桌面默认：蓝底白字气泡（#2563eb/圆角 28/透明度 0.9）+ 深灰注释气泡（#111827/字号 24/maxWidth 720）。',
    scope: 'both',
    style: bubbleStyle(),
    annotationStyle: annotationStyle(),
    layout: {},
  },
  {
    name: 'default-light',
    description: '浅色气泡：白底深字（#f8fafc/#0f172a）+ 浅灰边框；注释为白底深字。',
    scope: 'both',
    style: bubbleStyle({
      bgColor: '#f8fafc',
      textColor: '#0f172a',
      nameColor: '#334155',
      borderColor: '#cbd5e1',
      borderWidth: 1,
      borderOpacity: 0.9,
      opacity: 0.96,
      avatarBorderColor: '#cbd5e1',
      shadowSize: 2,
    }),
    annotationStyle: annotationStyle({
      bgColor: '#ffffff',
      textColor: '#111827',
      nameColor: '#111827',
      borderColor: '#cbd5e1',
      borderWidth: 1,
      borderOpacity: 0.9,
      opacity: 0.96,
      shadowSize: 2,
    }),
    layout: {},
  },
  {
    name: 'dark-glass',
    description: '深色半透明玻璃气泡：深蓝黑底（#0f172a，透明度 0.82）+ 浅蓝描边与柔光阴影，适合游戏/视频背景；注释同色系。',
    scope: 'both',
    style: bubbleStyle({
      bgColor: '#0f172a',
      textColor: '#f8fafc',
      nameColor: '#e0f2fe',
      borderColor: '#93c5fd',
      borderWidth: 1,
      borderOpacity: 0.35,
      avatarBorderColor: '#93c5fd',
      opacity: 0.82,
      shadowSize: 3,
      fontSize: 28,
    }),
    annotationStyle: annotationStyle({
      bgColor: '#0b1220',
      textColor: '#f8fafc',
      nameColor: '#e0f2fe',
      borderColor: '#93c5fd',
      borderWidth: 1,
      borderOpacity: 0.3,
      opacity: 0.86,
      shadowSize: 3,
    }),
    layout: { topFadeEnabled: true, topFadeHeight: 100 },
  },
  {
    name: 'neon',
    description: '霓虹高对比气泡：深紫底 + 粉紫文字 + 青色描边 + 粗名字描边与较强阴影；注释同色系。',
    scope: 'both',
    style: bubbleStyle({
      bgColor: '#1e1b4b',
      textColor: '#f0abfc',
      nameColor: '#67e8f9',
      nameStrokeColor: '#0f172a',
      nameStrokeWidth: 4,
      borderColor: '#22d3ee',
      borderWidth: 2,
      borderOpacity: 0.9,
      avatarBorderColor: '#a78bfa',
      avatarBorderWidth: 4,
      opacity: 0.94,
      shadowSize: 10,
    }),
    annotationStyle: annotationStyle({
      bgColor: '#1e1b4b',
      textColor: '#f0abfc',
      borderColor: '#22d3ee',
      borderWidth: 2,
      borderOpacity: 0.9,
      opacity: 0.94,
      shadowSize: 10,
    }),
    layout: { animationStyle: 'pop', animationDuration: 0.25 },
  },
  {
    name: 'minimal-mono',
    description: '极简等宽风格：白底黑字、细边框、无阴影、小圆角、等宽字体；建议配合紧凑模式与较小间距。',
    scope: 'both',
    style: bubbleStyle({
      bgColor: '#ffffff',
      textColor: '#111827',
      nameColor: '#111827',
      nameStrokeWidth: 0,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      nameFontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      borderRadius: 8,
      borderColor: '#111827',
      borderWidth: 1,
      borderOpacity: 0.2,
      avatarBorderWidth: 0,
      shadowSize: 0,
      opacity: 1,
      paddingX: 14,
      paddingY: 8,
      fontSize: 26,
    }),
    annotationStyle: annotationStyle({
      bgColor: '#ffffff',
      textColor: '#111827',
      borderColor: '#111827',
      borderWidth: 1,
      borderOpacity: 0.2,
      shadowSize: 0,
      opacity: 1,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      fontSize: 22,
      paddingX: 16,
      paddingY: 8,
    }),
    layout: { compactMode: true, compactSpacing: 8 },
  },
  {
    name: 'top-annotation',
    description: '顶部注释样式：注释出现在画布上方、居中、加宽到 840px、带细白边与阴影（仅用于注释说话人/ANNOTATION）。',
    scope: 'annotation',
    style: null,
    annotationStyle: annotationStyle({
      bgColor: '#111827',
      textColor: '#ffffff',
      annotationPosition: 'top',
      annotationAlign: 'center',
      annotationTextAlign: 'center',
      annotationBorderRadius: 24,
      maxWidth: 840,
      borderColor: '#ffffff',
      borderWidth: 1,
      borderOpacity: 0.35,
      shadowSize: 2,
      paddingX: 24,
      paddingY: 10,
      fontSize: 22,
    }),
    layout: {},
  },
];

export const BUILTIN_PRESET_NAMES: readonly string[] = BUILTIN_PRESETS.map((preset) => preset.name);

export const getBuiltinPreset = (name: string): BuiltinPreset | undefined =>
  BUILTIN_PRESETS.find((preset) => preset.name === name);

export const clonePreset = (preset: BuiltinPreset): BuiltinPreset => ({
  ...preset,
  style: preset.style ? JSON.parse(JSON.stringify(preset.style)) : null,
  annotationStyle: preset.annotationStyle ? JSON.parse(JSON.stringify(preset.annotationStyle)) : null,
  layout: JSON.parse(JSON.stringify(preset.layout)),
});
