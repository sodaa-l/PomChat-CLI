// Single source of truth for every style field exposed by pomchat-cli.
//
// Used by:
// - project-schema.ts (JSON Schema properties/defaults/description/enum/limits)
// - validate.ts (type/range/enum/color validation + unknown-key suggestions + no-op warnings)
// - cli style commands (list/get/set/reset/preset)
// - generated docs/STYLE_REFERENCE.md
//
// Upstream commit reference: AlanWanco/PomChat 6c0fe5e (v0.7.3, Remotion 4.0.550).
import {
  ANIMATION_STYLES,
  AUDIO_VIZ_DEFAULTS,
  AUDIO_VIZ_LIMITS,
  BUBBLE_MAX_WIDTH_PERCENT,
  DEFAULT_ANNOTATION_STYLE,
  DEFAULT_BUBBLE_STYLE,
  DEFAULT_CHAT_LAYOUT,
  FIT_VALUES,
  FONT_STYLES,
  POSITION_VALUES,
  SIDE_VALUES,
  SLIDE_LAYERS,
  SLIDE_TYPES,
  SPEAKER_THEMES,
  SPEAKER_TYPES,
  TEXT_ALIGNS,
} from './constants';
import {
  AUDIO_VIZ_DEFAULT_ALIGNMENT,
  AUDIO_VIZ_DEFAULT_COLOR,
  AUDIO_VIZ_DEFAULT_COLORS,
  AUDIO_VIZ_DEFAULT_GAIN,
  AUDIO_VIZ_DEFAULT_MODE,
  AUDIO_VIZ_DEFAULT_SMOOTHING,
} from '../remotion/audioVizLayout';

export const STYLE_CATALOG_VERSION = '1.0.0';

export type StyleDomain = 'speaker' | 'style' | 'layout' | 'background' | 'slide' | 'font' | 'snapshot';
export type StyleFieldType = 'string' | 'number' | 'integer' | 'boolean' | 'color' | 'enum' | 'colorArray';

export interface StyleField {
  domain: StyleDomain;
  key: string;
  path: string;
  type: StyleFieldType;
  enum?: readonly string[];
  min?: number;
  max?: number;
  exclusiveMin?: number;
  minItems?: number;
  maxItems?: number;
  /** Concrete runtime default; null means no fixed default (see defaultNote). */
  default: unknown;
  defaultNote?: string;
  description: string;
  affectsRender: boolean;
  scopeNotes: string | null;
  deprecated: boolean;
}

type StyleFieldInput = Omit<StyleField, 'domain' | 'key' | 'path' | 'deprecated'> & { deprecated?: boolean };

export const STYLE_DOMAIN_LABELS: Record<StyleDomain | 'markdown', string> = {
  speaker: '角色/说话人',
  style: '角色气泡样式 (speaker.style.*)',
  layout: '全局布局 (chatLayout.*)',
  background: '背景基础 (background.*)',
  slide: '背景图层 (background.slides[i].*)',
  font: '字体预设 (fontPresets.<id>.*)',
  snapshot: '气泡长图 (ui.bubbleSnapshot*)',
  markdown: '气泡内联样式 (Markdown)',
};

export const STYLE_DOMAIN_ORDER: readonly StyleDomain[] = ['speaker', 'style', 'layout', 'background', 'slide', 'font', 'snapshot'];

const templatePath = (domain: StyleDomain, key: string): string => {
  switch (domain) {
    case 'speaker': return `speakers.<id>.${key}`;
    case 'style': return `speakers.<id>.style.${key}`;
    case 'layout': return `chatLayout.${key}`;
    case 'background': return `background.${key}`;
    case 'slide': return `background.slides[i].${key}`;
    case 'font': return `fontPresets.<id>.${key}`;
    case 'snapshot': return `ui.${key}`;
  }
};

const field = (domain: StyleDomain, key: string, input: StyleFieldInput): StyleField => ({
  domain,
  key,
  path: templatePath(domain, key),
  deprecated: input.deprecated === true,
  ...input,
});

const num = (min?: number, max?: number, exclusiveMin?: number) => ({
  ...(min !== undefined ? { min } : {}),
  ...(max !== undefined ? { max } : {}),
  ...(exclusiveMin !== undefined ? { exclusiveMin } : {}),
});

const b = (key: string, value: unknown) => DEFAULT_BUBBLE_STYLE[key] ?? value;
const l = (key: string, value: unknown) => DEFAULT_CHAT_LAYOUT[key] ?? value;

// ---------------------------------------------------------------------------
// 1. Speaker top-level fields (8)
// ---------------------------------------------------------------------------
const SPEAKER_FIELDS: StyleField[] = [
  field('speaker', 'name', {
    type: 'string',
    default: null,
    defaultNote: '无固定默认；省略时不显示名字',
    description: '说话人显示名（普通模式下显示在气泡上方，紧凑模式下显示在最后一条气泡下方）。',
    affectsRender: true,
    scopeNotes: null,
  }),
  field('speaker', 'avatar', {
    type: 'string',
    default: '',
    description: '头像图片/GIF/视频路径或 URL；空串不渲染头像（普通模式仍保留头像列占位）。本地缺失只记 warning 并回退占位图。',
    affectsRender: true,
    scopeNotes: '受 chatLayout.showAvatar 与该角色 showAvatar 双重控制',
  }),
  field('speaker', 'showAvatar', {
    type: 'boolean',
    default: true,
    description: '是否显示该说话人头像；false 时不渲染头像也不保留头像列。',
    affectsRender: true,
    scopeNotes: '还需 chatLayout.showAvatar 为 true',
  }),
  field('speaker', 'side', {
    type: 'enum',
    enum: SIDE_VALUES,
    default: 'left',
    description: '说话人左右对齐（left/right/center）；普通气泡中 right 为右对齐，left 与 center 均按左对齐；注释气泡的对齐用 style.annotationAlign。',
    affectsRender: true,
    scopeNotes: '普通气泡仅 left/right 有差异；center 等同 left；注释气泡请用 style.annotationAlign',
  }),
  field('speaker', 'type', {
    type: 'enum',
    enum: SPEAKER_TYPES,
    default: 'speaker',
    description: '说话人类型：speaker 普通气泡，annotation 注释气泡（使用 style.annotation* 与独立注释布局）。',
    affectsRender: true,
    scopeNotes: null,
  }),
  field('speaker', 'theme', {
    type: 'enum',
    enum: SPEAKER_THEMES,
    default: null,
    defaultNote: '无默认；兼容字段',
    description: '兼容字段（dark/light）。仅当 style.bgColor/textColor 均缺失时作为 fallback；loadProject 会合并默认气泡样式，故实际无渲染效果。',
    affectsRender: false,
    scopeNotes: '被 DEFAULT_BUBBLE_STYLE 遮蔽，无效果；桌面无控件',
  }),
  field('speaker', 'preset', {
    type: 'string',
    default: '',
    description: '预设名称元数据（桌面/预设管理器使用）。渲染只读取已展开的 speaker.style；CLI 请用 "style preset apply" 写入具体样式。',
    affectsRender: false,
    scopeNotes: '元数据；若名称不在内置预设或 ui.presets 中，validate 会提示 no-effect',
  }),
  field('speaker', 'lockPreset', {
    type: 'boolean',
    default: false,
    description: '桌面编辑器的预设锁定开关（只锁定 UI 编辑，不改变渲染值）。',
    affectsRender: false,
    scopeNotes: '仅桌面 UI 锁定元数据，不影响渲染',
  }),
];

// ---------------------------------------------------------------------------
// 2. Speaker style fields (35)
// ---------------------------------------------------------------------------
const SPEAKER_STYLE_FIELDS: StyleField[] = [
  field('style', 'bgColor', {
    type: 'color', default: b('bgColor', '#2563eb'),
    description: '气泡背景色（CSS 颜色）；普通/注释气泡都生效。透明度请用 opacity 或 #RRGGBBAA。',
    affectsRender: true, scopeNotes: null,
  }),
  field('style', 'textColor', {
    type: 'color', default: b('textColor', '#ffffff'),
    description: '气泡正文文字颜色；普通/注释气泡都生效。',
    affectsRender: true, scopeNotes: null,
  }),
  field('style', 'nameColor', {
    type: 'color', default: b('nameColor', '#ffffff'),
    description: '说话人名字颜色（仅普通气泡显示名字行；注释气泡不显示名字行）。',
    affectsRender: true, scopeNotes: '仅普通说话人名字行生效',
  }),
  field('style', 'nameStrokeWidth', {
    type: 'number', ...num(0), default: b('nameStrokeWidth', 0),
    description: '说话人名字描边宽度（px，乘 bubbleScale）；0 关闭。桌面建议 0-12。',
    affectsRender: true, scopeNotes: '仅普通说话人名字行生效',
  }),
  field('style', 'nameStrokeColor', {
    type: 'color', default: b('nameStrokeColor', '#000000'),
    description: '说话人名字描边颜色；nameStrokeWidth > 0 时生效。',
    affectsRender: true, scopeNotes: '仅普通说话人名字行生效',
  }),
  field('style', 'borderRadius', {
    type: 'number', ...num(0), default: b('borderRadius', 28),
    description: '普通气泡圆角（px，乘 bubbleScale）；桌面建议 0-64。注释圆角用 annotationBorderRadius。',
    affectsRender: true, scopeNotes: '普通气泡生效；注释气泡回退使用 annotationBorderRadius ?? borderRadius',
  }),
  field('style', 'opacity', {
    type: 'number', ...num(0, 1), default: b('opacity', 0.9),
    description: '气泡背景不透明度 0-1（与 bgColor 叠加成 8 位 hex alpha）。',
    affectsRender: true, scopeNotes: null,
  }),
  field('style', 'borderWidth', {
    type: 'number', ...num(0), default: b('borderWidth', 0),
    description: '气泡边框宽度（px）；桌面建议 0-10，0 关闭边框。',
    affectsRender: true, scopeNotes: '普通气泡生效；注释气泡渲染器不使用 borderWidth',
  }),
  field('style', 'avatarBorderColor', {
    type: 'color', default: b('avatarBorderColor', '#ffffff'),
    description: '头像外圈描边颜色。',
    affectsRender: true, scopeNotes: null,
  }),
  field('style', 'avatarBorderWidth', {
    type: 'number', ...num(0), default: b('avatarBorderWidth', 4),
    description: '头像描边宽度（px，乘 bubbleScale）；桌面建议 0-10，0 关闭。',
    affectsRender: true, scopeNotes: null,
  }),
  field('style', 'borderColor', {
    type: 'color', default: b('borderColor', '#ffffff'),
    description: '气泡边框颜色（borderWidth > 0 时生效，配合 borderOpacity）。',
    affectsRender: true, scopeNotes: null,
  }),
  field('style', 'borderOpacity', {
    type: 'number', ...num(0, 1), default: b('borderOpacity', 1),
    description: '气泡边框不透明度 0-1。',
    affectsRender: true, scopeNotes: null,
  }),
  field('style', 'margin', {
    type: 'number', ...num(0), default: b('margin', 14),
    description: '注释气泡上下外边距（px，乘 bubbleScale）。普通气泡渲染器不读取该字段，普通气泡间距由 chatLayout.compactSpacing 控制。',
    affectsRender: true,
    scopeNotes: '仅注释气泡生效；普通说话人设置无效果（普通气泡间距用 chatLayout.compactSpacing）',
  }),
  field('style', 'paddingX', {
    type: 'number', ...num(0), default: b('paddingX', 20),
    description: '气泡左右内边距（px，乘 bubbleScale）；注释默认 24，普通默认 20。',
    affectsRender: true, scopeNotes: null,
  }),
  field('style', 'paddingY', {
    type: 'number', ...num(0), default: b('paddingY', 12),
    description: '气泡上下内边距（px，乘 bubbleScale）；普通/注释默认均 12。',
    affectsRender: true, scopeNotes: null,
  }),
  field('style', 'annotationBorderRadius', {
    type: 'number', ...num(0), default: 28,
    description: '注释气泡圆角（px，乘 bubbleScale）；未设置时回退 borderRadius（默认 28）。桌面注释默认 28。',
    affectsRender: true, scopeNotes: '仅注释气泡生效',
  }),
  field('style', 'shadowSize', {
    type: 'number', ...num(0), default: b('shadowSize', 1),
    description: '阴影尺寸（px，乘 bubbleScale）；同时驱动气泡阴影与文字/块阴影，0 关闭；桌面建议 0-64。',
    affectsRender: true, scopeNotes: null,
  }),
  field('style', 'fontFamily', {
    type: 'string', default: b('fontFamily', 'system-ui'),
    description: '气泡正文 CSS font-family；字体预设写成 "Family", sans-serif 形式（见 fontPresets.<id>.family），运行时会自动追加 CJK 回退字体。',
    affectsRender: true, scopeNotes: null,
  }),
  field('style', 'fontSize', {
    type: 'number', ...num(undefined, undefined, 0), default: b('fontSize', 30),
    description: '气泡正文字号（px，乘 bubbleScale）；普通默认 30，注释默认 24；桌面输入下限 8。',
    affectsRender: true, scopeNotes: null,
  }),
  field('style', 'fontWeight', {
    type: 'string', default: b('fontWeight', 'normal'),
    description: '气泡正文字重（CSS 值：normal/bold/bolder/lighter/100..900 等字符串）。',
    affectsRender: true, scopeNotes: null,
  }),
  field('style', 'nameFontFamily', {
    type: 'string', default: 'system-ui',
    defaultNote: '目录/归一化默认 system-ui；渲染器在字段完全缺失时回退 style.fontFamily 再回退 system-ui',
    description: '说话人名字字体（CSS font-family）；loadProject 归一化默认写入 system-ui，原始渲染在字段缺失时回退 style.fontFamily 再回退 system-ui。',
    affectsRender: true, scopeNotes: '仅普通说话人名字行生效',
  }),
  field('style', 'nameFontWeight', {
    type: 'string', default: '700',
    defaultNote: '渲染器未设置时回退 700；桌面下拉默认显示 700',
    description: '说话人名字字重；未设置时渲染回退 700。',
    affectsRender: true, scopeNotes: '仅普通说话人名字行生效',
  }),
  field('style', 'scale', {
    type: 'number', ...num(undefined, undefined, 0), default: null,
    defaultNote: '无默认；字段未被渲染器读取（no-op）',
    description: '保留字段：上游类型存在但桌面 UI 与渲染器均未读取，设置无效果。',
    affectsRender: false,
    scopeNotes: 'no-op：整个渲染链路不读取，建议不要使用',
    deprecated: true,
  }),
  field('style', 'maxWidth', {
    type: 'number', ...num(undefined, undefined, 0), default: 720,
    defaultNote: '仅注释气泡默认 720；普通气泡忽略',
    description: '仅注释气泡的最大宽度（px，乘 bubbleScale），默认 720。普通气泡最大宽度请用 chatLayout.bubbleMaxWidthPercent。',
    affectsRender: true,
    scopeNotes: '仅注释气泡生效；普通说话人设置无效果（用 chatLayout.bubbleMaxWidthPercent）',
  }),
  field('style', 'trackIndex', {
    type: 'integer', ...num(1), default: b('trackIndex', 1),
    description: '多轨模式下该声音所属轨道编号（1 起，渲染夹取到 1..trackCount）。',
    affectsRender: true,
    scopeNotes: '仅 chatLayout.independentTracksEnabled=true 且 trackCount>1 时生效',
  }),
  field('style', 'trackPaddingLeft', {
    type: 'number', ...num(0), default: b('trackPaddingLeft', 5),
    description: '多轨模式下气泡左侧轨道内边距（px）。',
    affectsRender: true,
    scopeNotes: '仅 chatLayout.independentTracksEnabled=true 时生效',
  }),
  field('style', 'trackPaddingRight', {
    type: 'number', ...num(0), default: b('trackPaddingRight', 5),
    description: '多轨模式下气泡右侧轨道内边距（px）。',
    affectsRender: true,
    scopeNotes: '仅 chatLayout.independentTracksEnabled=true 时生效',
  }),
  field('style', 'annotationPosition', {
    type: 'enum', enum: ['top', 'bottom'], default: 'bottom',
    description: '注释气泡出现位置：top（画布上方）/ bottom（画布下方）。',
    affectsRender: true, scopeNotes: '仅注释气泡生效',
  }),
  field('style', 'annotationAlign', {
    type: 'enum', enum: TEXT_ALIGNS, default: 'center',
    description: '注释气泡在水平方向的容器对齐：left/center/right。',
    affectsRender: true, scopeNotes: '仅注释气泡生效',
  }),
  field('style', 'annotationTextAlign', {
    type: 'enum', enum: TEXT_ALIGNS, default: 'center',
    description: '注释气泡内部文字对齐：left/center/right。',
    affectsRender: true, scopeNotes: '仅注释气泡生效',
  }),
  field('style', 'annotationMarginX', {
    type: 'number', default: 0,
    description: '注释气泡左/右对齐时的水平外边距（px，乘 bubbleScale）；桌面 UI 下限 0，schema/validate 允许任意数字。',
    affectsRender: true, scopeNotes: '仅注释气泡生效',
  }),
  field('style', 'annotationFollowGlobalPadding', {
    type: 'boolean', default: true,
    description: '注释气泡是否跟随 chatLayout 的左右 padding；false 时注释层左右 padding 为 0。',
    affectsRender: true, scopeNotes: '仅 speakers.ANNOTATION 读取该字段；自定义 id 的注释说话人设置无效',
  }),
  field('style', 'bubbleShadow', {
    type: 'boolean', default: true,
    description: '是否绘制气泡/头像阴影（受 shadowSize 控制强度）。',
    affectsRender: true, scopeNotes: null,
  }),
  field('style', 'textShadow', {
    type: 'boolean', default: true,
    description: '是否绘制文字/块阴影（受 shadowSize 控制强度）。',
    affectsRender: true, scopeNotes: null,
  }),
  field('style', 'animationStyle', {
    type: 'enum', enum: ANIMATION_STYLES, default: 'rise',
    defaultNote: '仅注释气泡使用；未设置时跟随 chatLayout.animationStyle（默认 rise）',
    description: '仅注释气泡的入场/退场动画 none/fade/rise/pop/slide/blur。普通气泡使用 chatLayout.animationStyle。',
    affectsRender: true,
    scopeNotes: '仅注释气泡生效；普通说话人设置无效果（用 chatLayout.animationStyle）',
  }),
];

// ---------------------------------------------------------------------------
// 3. chatLayout fields (27)
// ---------------------------------------------------------------------------
const LAYOUT_FIELDS: StyleField[] = [
  field('layout', 'paddingTop', {
    type: 'number', ...num(0), default: l('paddingTop', 0),
    description: '聊天内容区顶部内边距（px，乘画布缩放）。默认 0。', affectsRender: true, scopeNotes: null,
  }),
  field('layout', 'topFadeEnabled', {
    type: 'boolean', default: l('topFadeEnabled', false),
    description: '气泡顶部渐隐遮罩开关（mask-image 线性透明→不透明）。', affectsRender: true, scopeNotes: null,
  }),
  field('layout', 'topFadeHeight', {
    type: 'number', ...num(0), default: l('topFadeHeight', 120),
    description: '顶部渐隐高度（px，乘画布缩放；渲染器下限 20px）。', affectsRender: true, scopeNotes: '需 topFadeEnabled=true',
  }),
  field('layout', 'paddingBottom', {
    type: 'number', ...num(0), default: l('paddingBottom', 40),
    description: '聊天内容区底部内边距（px，乘画布缩放）。', affectsRender: true, scopeNotes: null,
  }),
  field('layout', 'paddingX', {
    type: 'number', ...num(0), default: l('paddingX', 48),
    description: '旧版左右内边距别名（px）；仅当 paddingLeft/paddingRight 未显式设置时作为回退（paddingLeft/Right 的 effective 会回退到该值）。',
    affectsRender: true, scopeNotes: '旧版别名：paddingLeft/paddingRight 显式存在时不生效',
  }),
  field('layout', 'paddingLeft', {
    type: 'number', ...num(0), default: l('paddingLeft', 48),
    description: '聊天内容区左内边距（px，乘画布缩放）。',
    affectsRender: true,
    scopeNotes: 'default 恒为目录默认 48；未显式设置且 paddingX 存在时 effective 回退到 paddingX（default 仍为 48）',
  }),
  field('layout', 'paddingRight', {
    type: 'number', ...num(0), default: l('paddingRight', 48),
    description: '聊天内容区右内边距（px，乘画布缩放）。',
    affectsRender: true,
    scopeNotes: 'default 恒为目录默认 48；未显式设置且 paddingX 存在时 effective 回退到 paddingX（default 仍为 48）',
  }),
  field('layout', 'bubbleScale', {
    type: 'number', ...num(undefined, undefined, 0), default: l('bubbleScale', 1.5),
    description: '全局气泡缩放系数（同时缩放气泡、头像、字号、间距与阴影）；桌面滑块 0.5-5，默认 1.5。',
    affectsRender: true, scopeNotes: null,
  }),
  field('layout', 'bubbleMaxWidthPercent', {
    type: 'number', ...num(BUBBLE_MAX_WIDTH_PERCENT.min, BUBBLE_MAX_WIDTH_PERCENT.max), default: l('bubbleMaxWidthPercent', 70),
    description: '气泡最大宽度百分比（相对聊天内容宽度，15-95，默认 70）。',
    affectsRender: true, scopeNotes: 'independentTracksEnabled=true 时忽略（改用轨道宽度）',
  }),
  field('layout', 'bubbleLineHeight', {
    type: 'number', ...num(undefined, undefined, 0), default: l('bubbleLineHeight', 1.35),
    description: '气泡正文行高（CSS line-height 倍数，默认 1.35；桌面滑块 0.8-2.5）。',
    affectsRender: true, scopeNotes: null,
  }),
  field('layout', 'avatarSize', {
    type: 'number', ...num(undefined, undefined, 0), default: l('avatarSize', 80),
    description: '头像尺寸（逻辑 px，乘 bubbleScale/画布缩放，默认 80）。',
    affectsRender: true, scopeNotes: null,
  }),
  field('layout', 'speakerNameSize', {
    type: 'number', ...num(undefined, undefined, 0), default: l('speakerNameSize', 22),
    description: '说话人名字字号（px，乘缩放，默认 22）。',
    affectsRender: true, scopeNotes: null,
  }),
  field('layout', 'timestampFontFamily', {
    type: 'string', default: l('timestampFontFamily', 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace'),
    description: '时间戳字体（CSS font-family）；支持字体预设引用 "Family", sans-serif。',
    affectsRender: true, scopeNotes: null,
  }),
  field('layout', 'timestampSize', {
    type: 'number', ...num(undefined, undefined, 0), default: l('timestampSize', 16),
    description: '时间戳字号（px，乘缩放，默认 16）。',
    affectsRender: true, scopeNotes: null,
  }),
  field('layout', 'timestampColor', {
    type: 'color', default: l('timestampColor', '#FFFFFFA6'),
    description: '时间戳颜色（CSS 颜色，默认 #FFFFFFA6）。',
    affectsRender: true, scopeNotes: null,
  }),
  field('layout', 'animationStyle', {
    type: 'enum', enum: ANIMATION_STYLES, default: l('animationStyle', 'rise'),
    description: '全局气泡动画 none/fade/rise/pop/slide/blur（普通气泡使用；注释未设自身 animationStyle 时继承）。',
    affectsRender: true, scopeNotes: null,
  }),
  field('layout', 'animationDuration', {
    type: 'number', ...num(0), default: l('animationDuration', 0.2),
    description: '气泡动画时长（秒，默认 0.2；桌面滑块 0.01-0.5，0 关闭动画）。',
    affectsRender: true, scopeNotes: null,
  }),
  field('layout', 'maxVisibleBubbles', {
    type: 'integer', ...num(1), default: l('maxVisibleBubbles', 15),
    description: '同时可见的最多气泡数（整数 ≥1，默认 15；桌面滑块 1-32）。',
    affectsRender: true, scopeNotes: null,
  }),
  field('layout', 'showAvatar', {
    type: 'boolean', default: l('showAvatar', true),
    description: '全局头像开关；false 时所有普通气泡都不显示头像。',
    affectsRender: true, scopeNotes: null,
  }),
  field('layout', 'showSpeakerName', {
    type: 'boolean', default: l('showSpeakerName', true),
    description: '全局说话人名字开关；默认 true（旧版 showMeta 仅在其缺失时回退）。',
    affectsRender: true, scopeNotes: null,
  }),
  field('layout', 'showTimestamp', {
    type: 'boolean', default: l('showTimestamp', true),
    description: '全局时间戳开关；默认 true（旧版 showMeta 仅在其缺失时回退）。',
    affectsRender: true, scopeNotes: null,
  }),
  field('layout', 'interruptionEnabled', {
    type: 'boolean', default: l('interruptionEnabled', false),
    description: '插话布局效果：true 时被包含的气泡插入宿主上方行，false 时按简单顺序行排列。默认 false。',
    affectsRender: true, scopeNotes: null,
  }),
  field('layout', 'showMeta', {
    type: 'boolean', default: l('showMeta', true),
    description: '旧版统一 meta 开关。渲染只在 showSpeakerName/showTimestamp 缺失时回退到它；因默认两者为 true，单独设置 showMeta:false 通常无效。',
    affectsRender: false,
    scopeNotes: '被遮蔽：仅当 showSpeakerName/showTimestamp 未设置时作回退；默认两者 true，单独设 false 无效',
  }),
  field('layout', 'compactMode', {
    type: 'boolean', default: l('compactMode', false),
    description: '紧凑模式（Telegram 风格）：连发同说话人气泡合并、相邻角锐化、头像/名字仅在最后一条显示。',
    affectsRender: true, scopeNotes: null,
  }),
  field('layout', 'compactSpacing', {
    type: 'number', ...num(0), default: l('compactSpacing', 14),
    description: '相邻气泡垂直间距（px，乘 bubbleScale；普通模式与紧凑模式都使用该值，默认 14）。',
    affectsRender: true, scopeNotes: '同时影响普通模式气泡间距（不是仅紧凑模式）',
  }),
  field('layout', 'independentTracksEnabled', {
    type: 'boolean', default: l('independentTracksEnabled', false),
    description: '多轨独立轨道模式：每个轨道独立排布自己的气泡，气泡宽度按轨道宽度计算。默认 false。',
    affectsRender: true, scopeNotes: null,
  }),
  field('layout', 'trackCount', {
    type: 'integer', ...num(1), default: l('trackCount', 1),
    description: '独立轨道数量（整数 ≥1，默认 1）；仅在 independentTracksEnabled=true 时生效。',
    affectsRender: true, scopeNotes: '需 independentTracksEnabled=true',
  }),
];

// ---------------------------------------------------------------------------
// 4. background base fields (7)
// ---------------------------------------------------------------------------
const BACKGROUND_FIELDS: StyleField[] = [
  field('background', 'image', {
    type: 'string', default: '',
    description: '背景图/GIF/视频路径或 URL；空串=CLI 默认纯色底 #1f2937。注意：桌面版省略背景字段时默认 Unsplash 图片+blur 8+fit contain，CLI 默认纯色底+blur 0+fit cover。',
    affectsRender: true,
    scopeNotes: 'CLI 默认空串纯色底；与桌面 DEFAULT_PROJECT_CONFIG 默认不同',
  }),
  field('background', 'blur', {
    type: 'number', ...num(0), default: 0,
    description: '背景模糊半径（px，桌面滑块 0-50）；CLI 默认 0，桌面默认 8；slide 可设 inheritBackgroundFilters 关闭继承。',
    affectsRender: true, scopeNotes: 'CLI 默认 0（桌面默认 8）',
  }),
  field('background', 'brightness', {
    type: 'number', ...num(0), default: 1,
    description: '背景亮度倍数（CSS brightness，1 为原始亮度；桌面滑块 0.1-2.0，默认 1）。',
    affectsRender: true, scopeNotes: null,
  }),
  field('background', 'fit', {
    type: 'enum', enum: FIT_VALUES, default: 'cover',
    description: '背景媒体适配方式 cover/contain/fill；CLI 默认 cover，桌面省略时默认 contain。',
    affectsRender: true, scopeNotes: 'CLI 默认 cover（桌面默认 contain）',
  }),
  field('background', 'position', {
    type: 'enum', enum: POSITION_VALUES, default: 'center',
    description: '背景焦点位置（center/top/bottom/left/right/四角），默认 center。',
    affectsRender: true, scopeNotes: null,
  }),
  field('background', 'duration', {
    type: 'number', ...num(undefined, undefined, 0), default: null,
    defaultNote: '无固定默认；视频背景循环时长（秒），未设时按播放偏移直接播放',
    description: '背景视频循环时长（秒，>0）；设置后背景视频按该时长 Loop。',
    affectsRender: true, scopeNotes: '仅背景视频生效',
  }),
  field('background', 'renderStartsAtZero', {
    type: 'boolean', default: false,
    defaultNote: '默认 false；并行裁剪导出时会自动置 true',
    description: '背景视频是否从 0 秒开始播放（false 时按 exportRange.start 偏移定位）。CLI 会保留工程字段并在渲染中生效。',
    affectsRender: true, scopeNotes: '仅背景视频生效；并行裁剪会强制置 true',
  }),
];

// ---------------------------------------------------------------------------
// 5. background.slides[] fields (48)
// ---------------------------------------------------------------------------
const SLIDE_FIELDS: StyleField[] = [
  field('slide', 'id', {
    type: 'string', default: null, defaultNote: '默认 "slide-<index+1>"',
    description: '图层唯一 id（React key / 桌面选择框关联）；默认 slide-<index+1>。',
    affectsRender: false, scopeNotes: '元数据（渲染 key）',
  }),
  field('slide', 'type', {
    type: 'enum', enum: SLIDE_TYPES, default: 'image',
    description: '图层类型：image 图片/视频/GIF、text 文字、audio-viz 音频可视化。',
    affectsRender: true, scopeNotes: null,
  }),
  field('slide', 'name', {
    type: 'string', default: null, defaultNote: '可选；默认按类型生成显示名',
    description: '图层显示名（桌面轨道标签/无障碍标签）；不影响画面。',
    affectsRender: false, scopeNotes: '仅元数据/无障碍标签',
  }),
  field('slide', 'visible', {
    type: 'boolean', default: true,
    description: '是否显示该图层；false 时渲染跳过。',
    affectsRender: true, scopeNotes: null,
  }),
  field('slide', 'isTemplate', {
    type: 'boolean', default: false,
    description: '桌面“设为模板素材”标记，用于跨项目导入设置；不参与渲染。',
    affectsRender: false, scopeNotes: '桌面模板复用元数据',
  }),
  field('slide', 'image', {
    type: 'string', default: '',
    description: '图片/GIF/视频路径或 URL（仅 image 类型渲染）；本地缺失只记 warning。',
    affectsRender: true, scopeNotes: '仅 image 类型生效',
  }),
  field('slide', 'text', {
    type: 'string', default: '',
    description: '文字内容（仅 text 类型渲染）；支持换行符分行，字号/描边/阴影等样式见其余字段。',
    affectsRender: true, scopeNotes: '仅 text 类型生效',
  }),
  field('slide', 'intrinsicWidth', {
    type: 'number', ...num(undefined, undefined, 0), default: null,
    defaultNote: '可选；未设时 image 图层 wrapper 使用画布宽度',
    description: '图片/视频原始宽度（px）；桌面选文件时自动读取写入，决定渲染基准框宽度。',
    affectsRender: true, scopeNotes: '仅 image 类型生效',
  }),
  field('slide', 'intrinsicHeight', {
    type: 'number', ...num(undefined, undefined, 0), default: null,
    defaultNote: '可选；未设时 image 图层 wrapper 使用画布高度',
    description: '图片/视频原始高度（px）；桌面选文件时自动读取写入，决定渲染基准框高度。',
    affectsRender: true, scopeNotes: '仅 image 类型生效',
  }),
  field('slide', 'start', {
    type: 'number', ...num(0), default: 0,
    description: '图层出现开始时间（秒，composition 时间，必填）；归一化缺省为 0。',
    affectsRender: true, scopeNotes: null,
  }),
  field('slide', 'end', {
    type: 'number', ...num(undefined, undefined, 0), default: 3,
    defaultNote: '归一化默认 3；必填且必须大于 start',
    description: '图层结束时间（秒，composition 时间，必填且 > start；归一化缺省 3）。',
    affectsRender: true, scopeNotes: null,
  }),
  field('slide', 'fit', {
    type: 'enum', enum: FIT_VALUES, default: 'cover',
    description: '兼容字段：桌面预览选框估算使用；视频/图片渲染器不读取 slide.fit（image 图层按 wrapper 尺寸 objectFit:fill 绘制）。',
    affectsRender: false,
    scopeNotes: '渲染器不读取（桌面 render 也不读取；仅预览选框估算）；请用 intrinsicWidth/intrinsicHeight/scale 控制尺寸',
  }),
  field('slide', 'position', {
    type: 'enum', enum: POSITION_VALUES, default: 'center',
    description: '兼容字段：渲染器与桌面预览均未读取，设置无效果。',
    affectsRender: false, scopeNotes: 'no-op：渲染器不读取',
  }),
  field('slide', 'scale', {
    type: 'number', default: 1,
    description: '图层缩放倍数（桌面 min 0.1，默认 1，围绕中心缩放）。',
    affectsRender: true, scopeNotes: null,
  }),
  field('slide', 'offsetX', {
    type: 'number', default: 0,
    description: '图层水平偏移（px，正值向右）。',
    affectsRender: true, scopeNotes: null,
  }),
  field('slide', 'offsetY', {
    type: 'number', default: 0,
    description: '图层垂直偏移（px，正值向下）。',
    affectsRender: true, scopeNotes: null,
  }),
  field('slide', 'rotation', {
    type: 'number', default: 0,
    description: '图层旋转角度（度，桌面滑块 -180..180，默认 0）。',
    affectsRender: true, scopeNotes: null,
  }),
  field('slide', 'backgroundOrder', {
    type: 'number', default: null, defaultNote: '默认等于该图层在数组中的 index',
    description: 'background 层叠放顺序（升序绘制）；默认 slide index。',
    affectsRender: true, scopeNotes: '仅 layer=background 生效',
  }),
  field('slide', 'overlayOrder', {
    type: 'number', default: null, defaultNote: '默认等于该图层在数组中的 index',
    description: 'overlay 层叠放顺序（升序绘制，位于聊天气泡上方）；默认 slide index。',
    affectsRender: true, scopeNotes: '仅 layer=overlay 生效',
  }),
  field('slide', 'layer', {
    type: 'enum', enum: SLIDE_LAYERS, default: 'background',
    description: '图层位置：background（聊天气泡下方）/ overlay（聊天气泡上方，透明导出时保留 overlay 层）。',
    affectsRender: true, scopeNotes: null,
  }),
  field('slide', 'inheritBackgroundFilters', {
    type: 'boolean', default: true,
    description: 'background 层是否继承全局 background.blur/brightness；overlay 层固定不继承。',
    affectsRender: true, scopeNotes: '仅 background 层生效',
  }),
  field('slide', 'animationStyle', {
    type: 'enum', enum: ANIMATION_STYLES, default: 'none',
    description: '图层入场/退场动画 none/fade/rise/pop/slide/blur；归一化默认 none（渲染器读取非空值原有行为；缺省回退 fade 仅在绕过归一化时出现）。',
    affectsRender: true, scopeNotes: null,
  }),
  field('slide', 'animationDuration', {
    type: 'number', ...num(0), default: 0,
    description: '图层动画时长（秒，0-2；0 关闭动画；归一化默认 0）。',
    affectsRender: true, scopeNotes: null,
  }),
  field('slide', 'opacity', {
    type: 'number', ...num(0, 1), default: 1,
    description: '图层不透明度 0-1（默认 1）。',
    affectsRender: true, scopeNotes: null,
  }),
  field('slide', 'imageBorderColor', {
    type: 'color', default: '#FFFFFF',
    description: 'image 图层内描边颜色（imageBorderWidth > 0 时生效）。',
    affectsRender: true, scopeNotes: '仅 image 类型生效',
  }),
  field('slide', 'imageBorderWidth', {
    type: 'number', ...num(0), default: 0,
    description: 'image 图层内描边宽度（px；桌面滑块 0-40，默认 0）。',
    affectsRender: true, scopeNotes: '仅 image 类型生效',
  }),
  field('slide', 'imageShadowColor', {
    type: 'color', default: '#00000066',
    description: 'image 图层阴影颜色。',
    affectsRender: true, scopeNotes: '仅 image 类型生效',
  }),
  field('slide', 'imageShadowSize', {
    type: 'number', ...num(0), default: 0,
    description: 'image 图层阴影尺寸（px；桌面滑块 0-80，默认 0）。',
    affectsRender: true, scopeNotes: '仅 image 类型生效',
  }),
  field('slide', 'textColor', {
    type: 'color', default: '#FFFFFF',
    description: 'text 图层文字颜色。',
    affectsRender: true, scopeNotes: '仅 text 类型生效',
  }),
  field('slide', 'textStrokeColor', {
    type: 'color', default: '#000000',
    description: 'text 图层文字描边颜色（textStrokeWidth > 0 时生效）。',
    affectsRender: true, scopeNotes: '仅 text 类型生效',
  }),
  field('slide', 'textStrokeWidth', {
    type: 'number', ...num(0), default: 0,
    description: 'text 图层文字描边宽度（px；桌面 step 0.5，默认 0）。',
    affectsRender: true, scopeNotes: '仅 text 类型生效',
  }),
  field('slide', 'textShadowColor', {
    type: 'color', default: '#00000088',
    description: 'text 图层文字阴影颜色。',
    affectsRender: true, scopeNotes: '仅 text 类型生效',
  }),
  field('slide', 'textShadowSize', {
    type: 'number', ...num(0), default: 0,
    description: 'text 图层文字阴影尺寸（px，默认 0）。',
    affectsRender: true, scopeNotes: '仅 text 类型生效',
  }),
  field('slide', 'fontFamily', {
    type: 'string', default: 'system-ui',
    description: 'text 图层字体（CSS font-family；支持字体预设引用 "Family", sans-serif，自动追加 CJK 回退）。',
    affectsRender: true, scopeNotes: '仅 text 类型生效',
  }),
  field('slide', 'fontSize', {
    type: 'number', ...num(undefined, undefined, 0), default: 96,
    description: 'text 图层字号（px，桌面输入下限 8，默认 96）。',
    affectsRender: true, scopeNotes: '仅 text 类型生效',
  }),
  field('slide', 'fontWeight', {
    type: 'string', default: '700',
    description: 'text 图层字重（CSS 值，默认 "700"；桌面选项 normal/bold/100..900）。',
    affectsRender: true, scopeNotes: '仅 text 类型生效',
  }),
  field('slide', 'textAlign', {
    type: 'enum', enum: TEXT_ALIGNS, default: 'center',
    description: 'text 图层文字对齐 left/center/right（同时影响定位锚点与 SVG textAnchor）。',
    affectsRender: true, scopeNotes: '仅 text 类型生效',
  }),
  field('slide', 'audioVizMode', {
    type: 'enum', enum: ['energy', 'spectrum'], default: AUDIO_VIZ_DEFAULT_MODE,
    description: '音频可视化模式：spectrum 频谱柱 / energy 滚动能量条（默认 spectrum）。',
    affectsRender: true, scopeNotes: '仅 audio-viz 类型生效',
  }),
  field('slide', 'audioVizColorMode', {
    type: 'enum', enum: ['solid', 'gradient'], default: 'solid',
    description: '音频可视化配色模式 solid 单色 / gradient 渐变（默认 solid；gradient 使用 audioVizColors）。',
    affectsRender: true, scopeNotes: '仅 audio-viz 类型生效',
  }),
  field('slide', 'audioVizColor', {
    type: 'color', default: AUDIO_VIZ_DEFAULT_COLOR,
    description: '音频可视化单色颜色（colorMode=solid 时使用，默认 #ED7E96）。',
    affectsRender: true, scopeNotes: '仅 audio-viz 类型生效',
  }),
  field('slide', 'audioVizColors', {
    type: 'colorArray', minItems: AUDIO_VIZ_LIMITS.colors.min, maxItems: AUDIO_VIZ_LIMITS.colors.max,
    default: [...AUDIO_VIZ_DEFAULT_COLORS],
    description: '音频可视化渐变色数组（2-5 个 CSS 颜色，默认 ["#ED7E96","#C3A6F3","#70C9DC"]；不足 2 个归一化回退默认）。',
    affectsRender: true, scopeNotes: '仅 audio-viz 类型生效；colorMode=gradient 时使用',
  }),
  field('slide', 'audioVizCornerStyle', {
    type: 'enum', enum: ['rounded', 'square'], default: 'rounded',
    description: '音频可视化柱条圆角风格 rounded/square（默认 rounded）。',
    affectsRender: true, scopeNotes: '仅 audio-viz 类型生效',
  }),
  field('slide', 'audioVizAlignment', {
    type: 'enum', enum: ['center', 'bottom'], default: AUDIO_VIZ_DEFAULT_ALIGNMENT,
    description: '音频可视化柱条对齐 center/bottom（默认 bottom）。',
    affectsRender: true, scopeNotes: '仅 audio-viz 类型生效',
  }),
  field('slide', 'audioVizBars', {
    type: 'integer', ...num(AUDIO_VIZ_LIMITS.bars.min, AUDIO_VIZ_LIMITS.bars.max), default: 48,
    description: '音频可视化柱条数量（整数 8-96，默认 48；桌面步进 4；归一化会 round 并 clamp）。',
    affectsRender: true, scopeNotes: '仅 audio-viz 类型生效',
  }),
  field('slide', 'audioVizGain', {
    type: 'number', ...num(AUDIO_VIZ_LIMITS.gain.min, AUDIO_VIZ_LIMITS.gain.max), default: AUDIO_VIZ_DEFAULT_GAIN,
    description: '音频可视化增益（0.5-12，默认 5；桌面步进 0.25；归一化会 clamp）。',
    affectsRender: true, scopeNotes: '仅 audio-viz 类型生效',
  }),
  field('slide', 'audioVizSmoothing', {
    type: 'number', ...num(AUDIO_VIZ_LIMITS.smoothing.min, AUDIO_VIZ_LIMITS.smoothing.max), default: AUDIO_VIZ_DEFAULT_SMOOTHING,
    description: '音频可视化平滑时间，单位为秒（0-0.18，默认 0.04）。注意：桌面 UI 以毫秒显示/输入（0-180ms，写入 JSON 时除以 1000）；不要填 40 这样的毫秒值。',
    affectsRender: true, scopeNotes: '仅 audio-viz 类型生效；JSON 单位是秒（桌面 UI 是毫秒）',
  }),
  field('slide', 'audioVizWidth', {
    type: 'number', ...num(undefined, undefined, 0), default: null,
    defaultNote: '默认 max(24, round(canvasWidth * 0.62)) px',
    description: '音频可视化基准宽度（px，>0；桌面输入下限 24，默认画布宽度 62%）。',
    affectsRender: true, scopeNotes: '仅 audio-viz 类型生效',
  }),
  field('slide', 'audioVizHeight', {
    type: 'number', ...num(undefined, undefined, 0), default: null,
    defaultNote: '默认 max(16, round(width * 0.13)) px',
    description: '音频可视化基准高度（px，>0；桌面输入下限 16，默认宽度的 13%）。',
    affectsRender: true, scopeNotes: '仅 audio-viz 类型生效',
  }),
];

// ---------------------------------------------------------------------------
// 6. fontPresets.<id> fields (6)
// ---------------------------------------------------------------------------
const FONT_FIELDS: StyleField[] = [
  field('font', 'id', {
    type: 'string', default: null, defaultNote: '默认取 map key；桌面新建形如 font-<base36>-<rand>',
    description: '字体预设 id（元数据；桌面新建时生成）；不参与渲染。',
    affectsRender: false, scopeNotes: '元数据',
  }),
  field('font', 'name', {
    type: 'string', default: null, defaultNote: '默认取 map key',
    description: '字体预设显示名（仅 UI 列表）；不参与渲染。',
    affectsRender: false, scopeNotes: '元数据',
  }),
  field('font', 'family', {
    type: 'string', default: null,
    defaultNote: '缺失时自动派生 PomChat_Font_<id>；validate 给 PROJECT_FONT_FAMILY_MISSING warning',
    description: '@font-face 的 CSS font-family 名。在 speaker.style.fontFamily/nameFontFamily、chatLayout.timestampFontFamily 或 slide.fontFamily 中写作 "Family", sans-serif 引用（运行时自动追加 CJK 回退）。缺失时按桌面约定派生 PomChat_Font_<id>。',
    affectsRender: true, scopeNotes: '示例引用："Family", sans-serif（注意引号与逗号）',
  }),
  field('font', 'filePath', {
    type: 'string', default: null, defaultNote: '必填（schema required）；无默认',
    description: '字体文件路径或 URL（ttf/otf/woff/woff2）；必填且非空白；相对路径相对 .pomchat 目录；本地缺失只记 warning。',
    affectsRender: true, scopeNotes: null,
  }),
  field('font', 'weight', {
    type: 'string', default: 'normal',
    description: '@font-face font-weight（如 normal/400/700；默认 normal）。',
    affectsRender: true, scopeNotes: null,
  }),
  field('font', 'style', {
    type: 'enum', enum: FONT_STYLES, default: 'normal',
    description: '@font-face font-style（normal/italic，默认 normal）。',
    affectsRender: true, scopeNotes: null,
  }),
];

// ---------------------------------------------------------------------------
// 7. ui.bubbleSnapshot* fields (10) — headless bubble snapshot (long image)
// ---------------------------------------------------------------------------
const SNAPSHOT_FIELDS: StyleField[] = [
  field('snapshot', 'bubbleSnapshotBackgroundMode', {
    type: 'enum',
    enum: ['project', 'transparent', 'solid', 'custom-image'] as const,
    default: 'project',
    description: '气泡长图背景模式：project=使用工程背景图/底色（视频背景会被忽略）；transparent=透明 PNG；solid=纯色；custom-image=使用自定义背景图（配合 ui.bubbleSnapshotCustomBackgroundImage）。',
    affectsRender: true,
    scopeNotes: '仅影响 pomchat snapshot 气泡长图；不影响视频 render/still。桌面端为 ui 本地偏好，CLI 中通过 style set ui.bubbleSnapshot* 读写。',
  }),
  field('snapshot', 'bubbleSnapshotBackgroundColor', {
    type: 'color',
    default: '#0F172A',
    description: '气泡长图 solid 背景模式的纯色背景色（CSS 颜色）；transparent 模式忽略，project/custom-image 仅作图片加载前的底色。',
    affectsRender: true,
    scopeNotes: '仅 snapshot solid 模式生效',
  }),
  field('snapshot', 'bubbleSnapshotCustomBackgroundImage', {
    type: 'string',
    default: '',
    description: '气泡长图 custom-image 模式的自定义背景图片路径或 URL（相对路径相对 .pomchat 目录解析；本地缺失时 validate 给 warning，渲染回退底色）。',
    affectsRender: true,
    scopeNotes: '仅 snapshot custom-image 模式生效；视频文件不会作为静态背景图播放',
  }),
  field('snapshot', 'bubbleSnapshotBackgroundImageSizing', {
    type: 'enum',
    enum: ['fit-width', 'tile'] as const,
    default: 'fit-width',
    description: '有背景图片时的平铺方式：fit-width=宽度铺满、纵向重复（repeat-y）；tile=按图片原始尺寸平铺（repeat）。',
    affectsRender: true,
    scopeNotes: '仅 snapshot 使用图片背景（project/custom-image 且存在图片）时生效',
  }),
  field('snapshot', 'bubbleSnapshotTileAlign', {
    type: 'enum',
    enum: ['left', 'center', 'right'] as const,
    default: 'center',
    description: '气泡长图 tile 平铺时背景图的水平对齐（left/center/right）；fit-width 模式始终居中。',
    affectsRender: true,
    scopeNotes: '仅 snapshot + tile 模式生效',
  }),
  field('snapshot', 'bubbleSnapshotBackgroundBlur', {
    type: 'number',
    min: 0,
    max: 50,
    default: 8,
    description: '气泡长图背景图片的模糊半径（px，0–50，默认 8）；模糊时背景图向外扩 12px 并缩放 1.03 避免边缘透白。',
    affectsRender: true,
    scopeNotes: '仅 snapshot 使用图片背景时生效；transparent/solid 模式忽略',
  }),
  field('snapshot', 'bubbleSnapshotBackgroundBrightness', {
    type: 'number',
    min: 0.1,
    max: 2.0,
    default: 1,
    description: '气泡长图背景图片的亮度倍率（0.1–2.0，默认 1，桌面滑块 step 0.05）。',
    affectsRender: true,
    scopeNotes: '仅 snapshot 使用图片背景时生效',
  }),
  field('snapshot', 'bubbleSnapshotSidePadding', {
    type: 'number',
    min: 0,
    max: 160,
    default: 40,
    description: '气泡长图左右两侧留白（px，0–160，默认 40；桌面滑块 step 4）。长图宽度 = max(240, 画布宽 - chatLayout.paddingLeft - paddingRight) + 2 × sidePadding；上下内边距固定 28px。',
    affectsRender: true,
    scopeNotes: '仅 snapshot 生效',
  }),
  field('snapshot', 'bubbleSnapshotBubbleWidthPercent', {
    type: 'number',
    min: 30,
    max: 95,
    default: 70,
    description: '气泡长图中气泡最大宽度百分比（30–95，默认 70）；仅覆盖 chatLayout.bubbleMaxWidthPercent，不修改工程文件。',
    affectsRender: true,
    scopeNotes: '仅 snapshot 生效',
  }),
  field('snapshot', 'bubbleSnapshotExportScale', {
    type: 'number',
    min: 0.5,
    max: 3,
    default: 1,
    description: '气泡长图导出缩放倍率（0.5–3，默认 1，桌面滑块 step 0.25）；输出宽高 = round(基础尺寸 × exportScale)。',
    affectsRender: true,
    scopeNotes: '仅 snapshot 生效；过大尺寸会被 SNAPSHOT_TOO_LARGE 安全上限拦截',
  }),
];

export const STYLE_FIELDS: readonly StyleField[] = [
  ...SPEAKER_FIELDS,
  ...SPEAKER_STYLE_FIELDS,
  ...LAYOUT_FIELDS,
  ...BACKGROUND_FIELDS,
  ...SLIDE_FIELDS,
  ...FONT_FIELDS,
  ...SNAPSHOT_FIELDS,
];

export const STYLE_FIELDS_BY_DOMAIN: Record<StyleDomain, readonly StyleField[]> = {
  speaker: SPEAKER_FIELDS,
  style: SPEAKER_STYLE_FIELDS,
  layout: LAYOUT_FIELDS,
  background: BACKGROUND_FIELDS,
  slide: SLIDE_FIELDS,
  font: FONT_FIELDS,
  snapshot: SNAPSHOT_FIELDS,
};

export const getStyleField = (domain: StyleDomain, key: string): StyleField | undefined =>
  STYLE_FIELDS_BY_DOMAIN[domain].find((entry) => entry.key === key);

/** Matches upstream createFontPresetFamilyName (src/fontPresets.ts). */
export const deriveFontPresetFamily = (id: string): string => {
  const normalized = String(id ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return `PomChat_Font_${normalized || 'Custom'}`;
};

/** Annotation defaults exposed by `style list` and used for explicit type=annotation speakers. */
export const ANNOTATION_DEFAULTS = {
  speaker: {
    name: 'Annotation',
    avatar: '',
    side: 'center',
    type: 'annotation',
    showAvatar: true,
    style: { ...DEFAULT_ANNOTATION_STYLE },
  },
  style: { ...DEFAULT_ANNOTATION_STYLE },
  layout: { ...DEFAULT_CHAT_LAYOUT },
} as const;

// ---------------------------------------------------------------------------
// Markdown inline style syntax (7 entries)
// ---------------------------------------------------------------------------
export interface MarkdownSyntaxEntry {
  id: string;
  syntax: string;
  description: string;
  example: string;
  notes?: string;
}

export const MARKDOWN_SYNTAX: readonly MarkdownSyntaxEntry[] = [
  {
    id: 'bold',
    syntax: '**text**',
    description: '加粗文字（渲染为 <strong>）。',
    example: 'Hello **world**',
  },
  {
    id: 'italic',
    syntax: '*text*',
    description: '斜体文字（渲染为 <em>）；星号前后不能紧贴星号。',
    example: 'This is *important*',
  },
  {
    id: 'strike',
    syntax: '~~text~~',
    description: '删除线文字（渲染为 <del>）。',
    example: 'Old ~~price~~ new',
  },
  {
    id: 'color',
    syntax: '<color=VALUE>text</color>',
    description: '自定义文字颜色；VALUE 为 CSS 颜色字符串（可写 #hex / rgb() / 命名色，渲染器不校验）。标签可嵌套其他内联语法。',
    example: '<color=#ff0000>红色</color>',
  },
  {
    id: 'size',
    syntax: '<size=VALUE>text</size>',
    description: '自定义字号；纯数字按 "数值 / 30 × 当前气泡字号" 缩放（例如 <size=45> 约为 1.5 倍），也可用 em/rem/% 单位；无法解析时回退当前字号。',
    example: '<size=45>大号文字</size>',
  },
  {
    id: 'font',
    syntax: '<font=FAMILY>text</font>',
    description: '自定义字体族（CSS font-family 名称）；运行时自动追加 CJK 回退字体。',
    example: '<font=Georgia>Serif text</font>',
  },
  {
    id: 'image',
    syntax: '![alt](path-or-url)',
    description: '气泡内联图片/GIF（支持本地相对路径、绝对路径、http(s)、data:；本地路径相对 .pomchat 目录解析，缺失会由 validate 报 PROJECT_MISSING_ASSET）。',
    example: '![inline](assets/logo.png)',
  },
];

export const MARKDOWN_NOTES: readonly string[] = [
  '气泡文本还兼容 ASS 内联覆盖标签：{...} 中的 \\b(粗体) \\i(斜体) \\u(下划线) \\s(删除线) \\fn(字体) \\fs(字号) \\c/\\1c(颜色) \\alpha/\\1a(透明度) \\r(重置)；\\N 表示换行。',
  '本地 Markdown 图片路径会在 loadProject 阶段解析为绝对路径；validate 只检查本地图片是否存在，不校验 <color>/<size>/<font> 取值。',
  '反斜杠可转义 Markdown 特殊字符（\\* \\_ \\[ 等）。',
];

export const STYLE_LIST_NOTES: readonly string[] = [
  'ui.themeColor / ui.secondaryThemeColor / ui.isDarkMode / ui.uiFontScale 等仅影响桌面 UI，不参与 CLI 渲染；ui.bubbleSnapshot* 为气泡长图（pomchat snapshot）样式字段，不参与视频 render/still，但会被 validate 校验并可用 style get/set/reset 读写（桌面保存 .pomchat 通常会剥离 ui 节点）。',
  '气泡长图（pomchat snapshot）使用专门的 Remotion 组合：选中的字幕按时间顺序竖排渲染气泡/头像/名字/时间戳/注释，背景模式、圆角/留白/宽度百分比/导出倍率由 ui.bubbleSnapshot* 控制；详见 docs/decisions/12-bubble-snapshot.md。',
  'CLI 背景默认与桌面版不同：省略 background 字段时 CLI 默认纯色底 #1f2937 / image="" / blur=0 / fit="cover"；桌面 DEFAULT_PROJECT_CONFIG 默认 Unsplash 背景图 / blur=8 / fit="contain"。',
  '显式定义的 type="annotation" 说话人会合并注释默认样式（bgColor #111827 / fontSize 24 / paddingX 24 / maxWidth 720 / annotationPosition bottom 等），不再是普通气泡默认。',
  '气泡文本支持 7 条内联 Markdown 语法与 ASS 内联覆盖标签，详见 `pomchat style list --domain markdown --json`。',
  '预设集合存在 ui.presets / ui.annotationPresets；桌面保存 .pomchat 会剥离 ui，但导入/导出预设文件格式为 { "speakers": {...}, "annotations": {...} }。',
];

// ---------------------------------------------------------------------------
// Small helpers shared by validate / style commands
// ---------------------------------------------------------------------------
export const levenshtein = (a: string, b: string): number => {
  if (a === b) return 0;
  const left = [...a];
  const right = [...b];
  const prev = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    let diagonal = prev[0];
    prev[0] = i;
    for (let j = 1; j <= right.length; j += 1) {
      const saved = prev[j];
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diagonal + cost);
      diagonal = saved;
    }
  }
  return prev[right.length];
};

export const nearestName = (input: string, candidates: readonly string[], maxDistance?: number): string | null => {
  const normalized = String(input ?? '').trim().toLowerCase();
  let best: string | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const distance = levenshtein(normalized, candidate.toLowerCase());
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  if (best === null) return null;
  const threshold = maxDistance ?? Math.max(1, Math.min(4, Math.floor(Math.max(normalized.length, best.length) / 2)));
  return bestDistance <= threshold ? best : null;
};

export const nearestFieldKey = (domain: StyleDomain, unknownKey: string): string | null =>
  nearestName(unknownKey, STYLE_FIELDS_BY_DOMAIN[domain].map((entry) => entry.key));
