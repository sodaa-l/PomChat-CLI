// ASS style parsing and ASS -> speaker.style mapping.
// The mapping logic (parseAssColor / getImportedSpeakerStyle) is ported from upstream
// AlanWanco/PomChat src/components/AssImportModal.tsx (MIT, commit 6c0fe5e0bf851916520bb36eb3742564678f2af3);
// see NOTICE.md. ASS style definitions are parsed with a zero-dependency parser.
import { ProjectError } from '../core/project.js';

export interface AssColorInfo {
  /** Canonical uppercase #RRGGBB (ASS stores BBGGRR byte order). */
  hex: string;
  /** CSS-style opacity: ASS alpha 00 = opaque, FF = transparent -> opacity = 1 - alpha/255. */
  opacity: number;
}

export interface AssStyleDefinition {
  name: string;
  fontName?: string;
  fontSize?: number;
  primaryColour?: string;
  secondaryColour?: string;
  outlineColour?: string;
  backColour?: string;
  bold?: number;
  italic?: number;
  underline?: number;
  strikeOut?: number;
  scaleX?: number;
  scaleY?: number;
  spacing?: number;
  angle?: number;
  borderStyle?: number;
  outline?: number;
  shadow?: number;
  alignment?: number;
  marginL?: number;
  marginR?: number;
  marginV?: number;
  encoding?: number;
  raw: Record<string, string>;
}

/** Port of upstream AssImportModal.tsx parseAssColor. */
export const parseAssColor = (value?: string): AssColorInfo | null => {
  if (!value) return null;
  let alpha = '00';
  let color = '';
  const hexMatch = value.match(/&?H?([0-9a-f]{2})?([0-9a-f]{6})/i);
  if (hexMatch) {
    alpha = hexMatch[1] || '00';
    color = hexMatch[2];
  } else {
    const numeric = Number.parseInt(value, 10);
    if (Number.isNaN(numeric)) {
      return null;
    }
    const normalized = `00000000${(numeric < 0 ? numeric + 4294967296 : numeric).toString(16)}`.slice(-8);
    alpha = normalized.slice(0, 2);
    color = normalized.slice(2);
  }
  if (color.length !== 6) {
    return null;
  }
  const bb = color.slice(0, 2);
  const gg = color.slice(2, 4);
  const rr = color.slice(4, 6);
  const opacity = Math.min(1, Math.max(0, 1 - Number.parseInt(alpha, 16) / 255));
  return {
    hex: `#${rr}${gg}${bb}`.toUpperCase(),
    opacity: Number(opacity.toFixed(2)),
  };
};

/**
 * Port of upstream AssImportModal.tsx getImportedSpeakerStyle: maps one ASS style row to
 * speaker.style fields. Unmapped fields (fontSize/fontWeight/shadow/alignment/margins) are
 * intentionally not written here, matching upstream AssImportModal.
 */
export const mapAssStyleToSpeakerStyle = (assStyle: AssStyleDefinition | undefined, isAnnotation: boolean): Record<string, any> => {
  const primaryColor = parseAssColor(assStyle?.primaryColour);
  const outlineColor = parseAssColor(assStyle?.outlineColour);
  const backColor = parseAssColor(assStyle?.backColour);
  const outlineWidth = Number(assStyle?.outline);
  const fontFamily = assStyle?.fontName && assStyle.fontName.trim() ? assStyle.fontName : undefined;
  return {
    bgColor: outlineColor?.hex || (isAnnotation ? '#111827' : '#2563eb'),
    textColor: primaryColor?.hex || '#ffffff',
    nameColor: primaryColor?.hex || '#ffffff',
    avatarBorderColor: outlineColor?.hex || '#ffffff',
    nameStrokeColor: outlineColor?.hex || '#000000',
    nameStrokeWidth: Number.isFinite(outlineWidth) && outlineWidth > 0 ? Math.round(outlineWidth) : 0,
    borderColor: backColor?.hex || '#ffffff',
    borderOpacity: backColor?.opacity ?? 1,
    opacity: outlineColor?.opacity ?? 0.9,
    borderWidth: Number.isFinite(outlineWidth) && outlineWidth > 0 ? Math.round(outlineWidth) : 0,
    ...(fontFamily && { fontFamily }),
  };
};

const DEFAULT_STYLE_FORMAT = [
  'name', 'fontname', 'fontsize', 'primarycolour', 'secondarycolour', 'outlinecolour', 'backcolour',
  'bold', 'italic', 'underline', 'strikeout', 'scalex', 'scaley', 'spacing', 'angle', 'borderstyle',
  'outline', 'shadow', 'alignment', 'marginl', 'marginr', 'marginv', 'encoding',
];

const STYLE_SECTION_NAMES = new Set(['v4+ styles', 'v4 styles', 'v4 styles+']);

const numberOrUndefined = (value: string | undefined): number | undefined => {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
};

const splitStyleValues = (payload: string, fieldCount: number): string[] => {
  const parts = payload.split(',').map((part) => part.trim());
  if (fieldCount <= 0) return parts;
  if (parts.length <= fieldCount) {
    while (parts.length < fieldCount) parts.push('');
    return parts;
  }
  // Preserve commas inside the last column when a line contains extra commas.
  return [...parts.slice(0, fieldCount - 1), parts.slice(fieldCount - 1).join(',')];
};

/** Parse [V4+ Styles] and legacy [V4 Styles] sections. Returns definitions in file order. */
export const parseAssStyleDefinitions = (raw: string): AssStyleDefinition[] => {
  const lines = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  let section = '';
  let formatFields: string[] | null = null;
  const definitions: AssStyleDefinition[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith(';')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      section = line.slice(1, -1).trim().toLowerCase();
      if (section === 'v4+ styles' || section === 'v4 styles') formatFields = null;
      continue;
    }
    if (!STYLE_SECTION_NAMES.has(section)) continue;
    if (/^format\s*:/i.test(line)) {
      formatFields = line.slice(line.indexOf(':') + 1).split(',').map((part) => part.trim().toLowerCase());
      continue;
    }
    if (!/^style\s*:/i.test(line)) continue;
    const fields = formatFields && formatFields.length > 0 ? formatFields : DEFAULT_STYLE_FORMAT;
    const payload = line.slice(line.indexOf(':') + 1);
    const values = splitStyleValues(payload, fields.length);
    const rawMap: Record<string, string> = {};
    fields.forEach((field, index) => {
      rawMap[field] = values[index] ?? '';
    });
    const name = (rawMap.name ?? '').trim();
    if (!name) continue;
    const outlineRaw = rawMap.outlinecolour ?? rawMap.tertiarycolour;
    definitions.push({
      name,
      fontName: rawMap.fontname ?? '',
      fontSize: numberOrUndefined(rawMap.fontsize),
      primaryColour: rawMap.primarycolour ?? '',
      secondaryColour: rawMap.secondarycolour ?? '',
      outlineColour: outlineRaw ?? '',
      backColour: rawMap.backcolour ?? '',
      bold: numberOrUndefined(rawMap.bold),
      italic: numberOrUndefined(rawMap.italic),
      underline: numberOrUndefined(rawMap.underline),
      strikeOut: numberOrUndefined(rawMap.strikeout),
      scaleX: numberOrUndefined(rawMap.scalex),
      scaleY: numberOrUndefined(rawMap.scaley),
      spacing: numberOrUndefined(rawMap.spacing),
      angle: numberOrUndefined(rawMap.angle),
      borderStyle: numberOrUndefined(rawMap.borderstyle),
      outline: numberOrUndefined(rawMap.outline),
      shadow: numberOrUndefined(rawMap.shadow),
      alignment: numberOrUndefined(rawMap.alignment),
      marginL: numberOrUndefined(rawMap.marginl),
      marginR: numberOrUndefined(rawMap.marginr),
      marginV: numberOrUndefined(rawMap.marginv),
      encoding: numberOrUndefined(rawMap.encoding),
      raw: rawMap,
    });
  }
  return definitions;
};

/** Case-insensitive lookup helper for style names (exact name wins). */
export const findAssStyle = (definitions: AssStyleDefinition[], name: string): AssStyleDefinition | undefined => {
  const trimmed = name.trim();
  const exact = definitions.find((definition) => definition.name === trimmed);
  if (exact) return exact;
  const lower = trimmed.toLowerCase();
  return definitions.find((definition) => definition.name.toLowerCase() === lower);
};

export const requireAssStyles = (definitions: AssStyleDefinition[], filePath: string): AssStyleDefinition[] => {
  if (definitions.length > 0) return definitions;
  throw new ProjectError(
    `ASS file has no [V4+ Styles] or [V4 Styles] Style definitions to map (${filePath}). ` +
    'Remove --ass-styles or use a styled ASS file.',
    'SUBS_NO_STYLES',
  );
};
