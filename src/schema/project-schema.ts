// Self-contained JSON Schema (draft 2020-12) for PomChat `.pomchat` projects.
// Style fields/defaults/descriptions are generated from src/schema/style-catalog.ts
// (single source of truth shared with validate.ts and the `pomchat style` commands).
import {
  COLOR_PATTERN,
  DIMENSION_MIN,
  EXPORT_FORMATS,
  EXPORT_HARDWARE_VALUES,
  EXPORT_QUALITIES,
  SCHEMA_VERSION,
} from './constants';
import {
  STYLE_FIELDS_BY_DOMAIN,
  type StyleField,
  type StyleDomain,
} from './style-catalog';

const color = () => ({
  type: 'string',
  pattern: COLOR_PATTERN.source,
  description:
    'CSS color: #RGB / #RGBA / #RRGGBB / #RRGGBBAA, rgb()/rgba()/hsl()/hsla() with numeric arguments, ' +
    'or a lowercase common CSS named color (black, white, red, green, blue, transparent, …). Arbitrary names and malformed rgb() are rejected.',
});

const schemaForField = (entry: StyleField) => {
  const description = entry.defaultNote
    ? `${entry.description}（${entry.defaultNote}）`
    : entry.description;
  const addDefault = (node: Record<string, unknown>) => {
    if (entry.default !== null && entry.default !== undefined) {
      node.default = Array.isArray(entry.default) ? [...entry.default] : entry.default;
    }
    return node;
  };
  switch (entry.type) {
    case 'enum':
      return addDefault({
        type: 'string',
        enum: [...(entry.enum || [])],
        description,
      });
    case 'color':
      return addDefault({ ...color(), description });
    case 'colorArray':
      return addDefault({
        type: 'array',
        items: color(),
        minItems: entry.minItems,
        maxItems: entry.maxItems,
        description,
      });
    case 'number':
      return addDefault({
        type: 'number',
        ...(entry.min !== undefined ? { minimum: entry.min } : {}),
        ...(entry.max !== undefined ? { maximum: entry.max } : {}),
        ...(entry.exclusiveMin !== undefined ? { exclusiveMinimum: entry.exclusiveMin } : {}),
        description,
      });
    case 'integer':
      return addDefault({
        type: 'integer',
        ...(entry.min !== undefined ? { minimum: entry.min } : {}),
        ...(entry.max !== undefined ? { maximum: entry.max } : {}),
        ...(entry.exclusiveMin !== undefined ? { exclusiveMinimum: entry.exclusiveMin } : {}),
        description,
      });
    case 'boolean':
      return addDefault({ type: 'boolean', description });
    case 'string':
    default:
      return addDefault({ type: 'string', description });
  }
};

const propertiesForDomain = (domain: StyleDomain) =>
  Object.fromEntries(STYLE_FIELDS_BY_DOMAIN[domain].map((entry) => [entry.key, schemaForField(entry)]));

const presetPayloadSchema = () => ({
  type: 'object',
  description:
    'Desktop-compatible speaker/annotation preset payload: { style: SpeakerStyle, avatar?: string, side?: "left"|"right"|"center", name?: string }. ' +
    'A bare style object (without a "style" key) is also accepted by desktop import and normalized to { style: <object>, avatar: "", side: "left" }.',
  properties: {
    style: { type: 'object', additionalProperties: true, description: 'SpeakerStyle overrides (same fields as speakers.<id>.style).' },
    avatar: { type: 'string' },
    side: { type: 'string', enum: ['left', 'right', 'center'] },
    name: { type: 'string' },
  },
  additionalProperties: true,
});

export const buildProjectSchema = () => {
  const schema = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: `urn:pomchat:schema:project:${SCHEMA_VERSION}`,
    title: 'PomChat project (.pomchat)',
    description:
      'Project document consumed by pomchat-cli render/still. Compatible with upstream PomChat exports; ' +
      'unknown extra fields are preserved (validate emits warnings for unknown keys in known style namespaces). ' +
      'Required fields are the ones the renderer needs (missing fps/dimensions/exportRange fail static validation; ' +
      'speakers and content must be present, possibly empty).',
    type: 'object',
    required: ['fps', 'dimensions', 'exportRange', 'speakers', 'content'],
    additionalProperties: true,
    properties: {
      projectId: { type: 'string', description: 'Optional project identifier.' },
      projectTitle: { type: 'string', default: 'PomChat Project' },
      fps: {
        type: 'number',
        exclusiveMinimum: 0,
        description: 'Frames per second. The composition rounds to an integer >= 1 (Math.max(1, Math.round(fps))).',
      },
      dimensions: { $ref: '#/$defs/dimensions' },
      chatLayout: { $ref: '#/$defs/chatLayout' },
      background: { $ref: '#/$defs/background' },
      audioPath: {
        type: 'string',
        default: '',
        description: 'Audio file path (relative to the .pomchat file, absolute, file://, or http(s)/data URL). Missing local audio is an error.',
      },
      assPath: { type: 'string', default: '', description: 'Upstream ASS path; not used by the CLI renderer. If content[] is empty while assPath is set, validate errors PROJECT_SUBTITLES_NOT_IMPORTED and points to import-subs/from-subs.' },
      subtitleFormat: { type: 'string', default: 'ass', description: 'Upstream subtitle format metadata; content[] is the render source.' },
      exportRange: { $ref: '#/$defs/exportRange' },
      exportRangeCustomized: { type: 'boolean', default: false, description: 'Marks a manually chosen export range (triggers PCM audio clipping).' },
      exportQuality: { type: 'string', enum: [...EXPORT_QUALITIES], default: 'balance' },
      exportHardware: { type: 'string', enum: [...EXPORT_HARDWARE_VALUES], default: 'auto' },
      exportFormat: { type: 'string', enum: [...EXPORT_FORMATS], default: 'mp4' },
      exportParallelSegments: { type: 'boolean', default: false },
      exportConcurrency: { type: ['integer', 'null'], minimum: 1, default: null },
      exportLogEnabled: { type: 'boolean', default: false, description: 'Upstream flag; the CLI does not write export log files.' },
      filenameTemplate: { type: 'string', default: '{title}' },
      customFilename: { type: 'string', default: '' },
      transparentBackground: { type: 'boolean', default: false },
      fontPresets: { $ref: '#/$defs/fontPresetMap' },
      ui: {
        type: 'object',
        description:
          'Upstream UI state (usually stripped on save). ui.fontPresets is read as a legacy font-preset source; ' +
          'ui.presets / ui.annotationPresets are desktop-compatible preset collections; ui.bubbleSnapshot* control ' +
          'the headless `pomchat snapshot` bubble long-image renderer (not video render/still); other ui.* keys ' +
          '(themeColor, secondaryThemeColor, isDarkMode, uiFontScale, …) are UI-only and do not affect rendering.',
        properties: {
          fontPresets: { $ref: '#/$defs/fontPresetMap' },
          presets: { type: 'object', additionalProperties: presetPayloadSchema() },
          annotationPresets: { type: 'object', additionalProperties: presetPayloadSchema() },
          ...Object.fromEntries(STYLE_FIELDS_BY_DOMAIN.snapshot.map((entry) => [entry.key, schemaForField(entry)])),
        },
        additionalProperties: true,
      },
      speakers: { $ref: '#/$defs/speakerMap' },
      content: {
        type: 'array',
        description: 'Subtitle/bubble timeline entries in composition seconds. Generate from ASS/SRT/LRC with "pomchat import-subs" / "pomchat from-subs"; empty content[] is allowed unless assPath is set (PROJECT_SUBTITLES_NOT_IMPORTED) or subtitle files are present in the project directory (PROJECT_SUBTITLE_FILE_PRESENT warning).',
        items: { $ref: '#/$defs/contentItem' },
      },
    },
    $defs: {
      dimensions: {
        type: 'object',
        required: ['width', 'height'],
        additionalProperties: true,
        properties: {
          width: { type: 'integer', minimum: DIMENSION_MIN, default: 1920, description: 'Integer >= 16. The composition clamps to at least 16.' },
          height: { type: 'integer', minimum: DIMENSION_MIN, default: 1080, description: 'Integer >= 16. The composition clamps to at least 16.' },
        },
      },
      exportRange: {
        type: 'object',
        required: ['start', 'end'],
        additionalProperties: true,
        description: 'Composition time range in seconds. start >= 0 and end > start (end > start is enforced by pomchat validate).',
        properties: {
          start: { type: 'number', minimum: 0, default: 0 },
          end: { type: 'number', exclusiveMinimum: 0, default: 8 },
        },
      },
      contentItem: {
        type: 'object',
        required: ['start', 'end', 'speaker', 'text'],
        additionalProperties: true,
        properties: {
          start: { type: 'number', minimum: 0, description: 'Composition time in seconds.' },
          end: { type: 'number', exclusiveMinimum: 0, description: 'Composition time in seconds; must be greater than start.' },
          speaker: { type: 'string', minLength: 1, pattern: '\\S', description: 'Key in speakers (or "ANNOTATION" when the project has a non-annotation speaker). Must contain a non-whitespace character.' },
          type: { const: 'text', default: 'text' },
          text: { type: 'string', description: 'Bubble text; supports upstream markdown subset (see `pomchat style list --domain markdown`) and ASS inline overrides. Local markdown image paths that do not exist are reported by validate as PROJECT_MISSING_ASSET warnings.' },
          visible: { type: 'boolean', default: true },
          clearBubblesBefore: { type: 'boolean', default: false },
        },
      },
      speakerMap: {
        type: 'object',
        additionalProperties: { $ref: '#/$defs/speaker' },
        description: 'Map of speaker id to speaker config.',
      },
      speaker: {
        type: 'object',
        additionalProperties: true,
        properties: {
          ...propertiesForDomain('speaker'),
          style: { $ref: '#/$defs/speakerStyle' },
        },
      },
      speakerStyle: {
        type: 'object',
        additionalProperties: true,
        description: 'Speaker/annotation bubble style. Annotation-only fields are noted in their descriptions; use `pomchat style list --json` for scope/affectsRender metadata.',
        properties: propertiesForDomain('style'),
      },
      chatLayout: {
        type: 'object',
        additionalProperties: true,
        properties: propertiesForDomain('layout'),
      },
      background: {
        type: 'object',
        additionalProperties: true,
        properties: {
          ...propertiesForDomain('background'),
          slides: { type: 'array', items: { $ref: '#/$defs/slide' } },
        },
      },
      slide: {
        type: 'object',
        required: ['start', 'end'],
        additionalProperties: true,
        properties: propertiesForDomain('slide'),
      },
      fontPresetMap: {
        type: 'object',
        additionalProperties: { $ref: '#/$defs/fontPreset' },
      },
      fontPreset: {
        type: 'object',
        required: ['filePath'],
        additionalProperties: true,
        properties: Object.fromEntries(
          STYLE_FIELDS_BY_DOMAIN.font.map((entry) => {
            const node: Record<string, any> = schemaForField(entry);
            if (entry.key === 'filePath') {
              node.minLength = 1;
              node.pattern = '\\S';
              node.description =
                `${entry.description} Required and must contain a non-whitespace character; ` +
                'reference it from style.fontFamily/nameFontFamily/timestampFontFamily/slide.fontFamily as "Family", sans-serif.';
            }
            return [entry.key, node];
          }),
        ),
      },
    },
  };

  return schema;
};

export type ProjectJsonSchema = ReturnType<typeof buildProjectSchema>;
