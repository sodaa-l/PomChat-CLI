// `pomchat style ...`: discover, query, safely edit style fields, and manage presets.
// Style metadata comes exclusively from src/schema/style-catalog.ts; all writes validate
// against the same rules as `validate` and are written atomically while preserving the
// project's indentation/newline/trailing-newline/unknown fields.
import fs from 'node:fs';
import path from 'node:path';
import { ProjectError } from './project.js';
import { readProjectDocument, validateProjectDocument, type ValidationIssue } from './validate.js';
import { replaceExportOutput } from './paths.js';
import { isPlainObject } from '../schema/constants.js';
import {
  ANNOTATION_DEFAULTS,
  MARKDOWN_NOTES,
  MARKDOWN_SYNTAX,
  STYLE_CATALOG_VERSION,
  STYLE_DOMAIN_LABELS,
  STYLE_DOMAIN_ORDER,
  STYLE_FIELDS,
  STYLE_FIELDS_BY_DOMAIN,
  STYLE_LIST_NOTES,
  deriveFontPresetFamily,
  getStyleField,
  nearestFieldKey,
  nearestName,
  type StyleDomain,
  type StyleField,
} from '../schema/style-catalog.js';
import {
  BUILTIN_PRESETS,
  getBuiltinPreset,
  clonePreset,
  type BuiltinPreset,
  type PresetScope,
} from '../schema/style-presets.js';
import { DEFAULT_ANNOTATION_STYLE, DEFAULT_BUBBLE_STYLE } from '../schema/constants.js';

export const STYLE_DOMAINS_INCLUDING_MARKDOWN = [...STYLE_DOMAIN_ORDER, 'markdown'] as const;
export type StyleDomainSelection = StyleDomain | 'markdown' | 'all';

const styleError = (
  code: string,
  message: string,
  extra: Record<string, unknown> = {},
): ProjectError => Object.assign(new ProjectError(message, code), extra);

const cloneJson = <T>(value: T): T => JSON.parse(JSON.stringify(value));

const publicField = (entry: StyleField) => {
  const output: Record<string, unknown> = {
    domain: entry.domain,
    key: entry.key,
    path: entry.path,
    type: entry.type,
    default: entry.default,
    description: entry.description,
    affectsRender: entry.affectsRender,
    scopeNotes: entry.scopeNotes,
    deprecated: entry.deprecated,
  };
  if (entry.enum) output.enum = [...entry.enum];
  if (entry.min !== undefined) output.min = entry.min;
  if (entry.max !== undefined) output.max = entry.max;
  if (entry.exclusiveMin !== undefined) output.exclusiveMin = entry.exclusiveMin;
  if (entry.minItems !== undefined) output.minItems = entry.minItems;
  if (entry.maxItems !== undefined) output.maxItems = entry.maxItems;
  if (entry.defaultNote) output.defaultNote = entry.defaultNote;
  return output;
};

// ---------------------------------------------------------------------------
// Path parsing and resolving
// ---------------------------------------------------------------------------
type PathToken = string | number;

const parsePathTokens = (rawPath: string): PathToken[] => {
  const trimmed = rawPath.trim();
  if (!trimmed) throw styleError('STYLE_INVALID_PATH', 'Style path cannot be empty.', { path: rawPath });
  const tokens: PathToken[] = [];
  for (const part of trimmed.split('.')) {
    if (!part) throw styleError('STYLE_INVALID_PATH', `Invalid style path "${rawPath}": empty path segment.`, { path: rawPath });
    const match = part.match(/^([^\[\]]+?)(?:\[(\d+)\])?$/);
    if (!match) {
      throw styleError('STYLE_INVALID_PATH', `Invalid style path "${rawPath}". Use dot notation with optional [index], e.g. speakers.A.style.bgColor or background.slides[0].audioVizBars.`, { path: rawPath });
    }
    tokens.push(match[1]);
    if (match[2] !== undefined) tokens.push(Number(match[2]));
  }
  return tokens;
};

interface ResolvedPath {
  field: StyleField;
  tokens: PathToken[];
  path: string;
  speakerId?: string;
  slideIndex?: number;
  fontId?: string;
}

const ALL_ROOTS = ['speakers', 'chatLayout', 'background', 'fontPresets', 'ui'];

const unknownPathError = (rawPath: string, domain: StyleDomain | null, key: string | null, prefix: string): ProjectError => {
  let didYouMean: string | null = null;
  if (domain && key) {
    const same = nearestFieldKey(domain, key);
    if (same) {
      didYouMean = `${prefix}${same}`;
    } else if (domain === 'speaker') {
      const styleSuggestion = nearestFieldKey('style', key);
      if (styleSuggestion) didYouMean = `${prefix}style.${styleSuggestion}`;
    } else if (domain === 'style') {
      const speakerSuggestion = nearestFieldKey('speaker', key);
      if (speakerSuggestion) didYouMean = `${prefix.replace(/style\.$/, '')}${speakerSuggestion}`;
    }
  }
  const message = `Unknown style path "${rawPath}".${didYouMean ? ` Did you mean "${didYouMean}"?` : ''} Run "pomchat style list --json" to see all style paths.`;
  return styleError('STYLE_UNKNOWN_FIELD', message, { didYouMean, path: rawPath });
};

const resolvePathForDocument = (doc: Record<string, any>, rawPath: string): ResolvedPath => {
  const tokens = parsePathTokens(rawPath);
  const root = tokens[0];
  if (typeof root !== 'string' || !ALL_ROOTS.includes(root)) {
    const rootText = String(root ?? '');
    const rootSuggestion = nearestName(rootText, ALL_ROOTS);
    let didYouMean: string | null = rootSuggestion ? `${rootSuggestion}...` : null;
    if (!didYouMean && rootText.startsWith('bubbleSnapshot')) {
      const snapshotSuggestion = nearestFieldKey('snapshot', rootText);
      didYouMean = snapshotSuggestion ? `ui.${snapshotSuggestion}` : 'ui.bubbleSnapshotBackgroundMode...';
    }
    throw styleError(
      'STYLE_UNKNOWN_FIELD',
      `Unknown style path root "${String(root)}" in "${rawPath}".${didYouMean ? ` Did you mean "${didYouMean}"?` : ''}`,
      { didYouMean, path: rawPath },
    );
  }

  if (root === 'speakers') {
    if (tokens.length < 3 || typeof tokens[1] !== 'string') {
      throw styleError('STYLE_INVALID_PATH', `Invalid speaker style path "${rawPath}". Expected speakers.<id>.<field> or speakers.<id>.style.<field>.`, { path: rawPath });
    }
    const speakerId = tokens[1];
    const speakers = isPlainObject(doc.speakers) ? doc.speakers : null;
    const speaker = speakers && Object.prototype.hasOwnProperty.call(speakers, speakerId) ? speakers[speakerId] : undefined;
    if (!isPlainObject(speaker)) {
      const ids = speakers ? Object.keys(speakers) : [];
      const didYouMean = nearestName(speakerId, ids);
      throw styleError(
        'STYLE_INVALID_PATH',
        `Unknown speaker "${speakerId}" in "${rawPath}".${didYouMean ? ` Did you mean speaker "${didYouMean}"?` : ''} style commands do not create speakers (use "pomchat style preset apply ... --annotation" or edit the project).`,
        { didYouMean, path: rawPath },
      );
    }
    if (tokens.length === 3 && typeof tokens[2] === 'string') {
      const key = tokens[2];
      const field = getStyleField('speaker', key);
      if (!field) throw unknownPathError(rawPath, 'speaker', key, `speakers.${speakerId}.`);
      return { field, tokens, path: rawPath.trim(), speakerId };
    }
    if (tokens.length === 4 && tokens[2] === 'style' && typeof tokens[3] === 'string') {
      const key = tokens[3];
      const field = getStyleField('style', key);
      if (!field) throw unknownPathError(rawPath, 'style', key, `speakers.${speakerId}.style.`);
      return { field, tokens, path: rawPath.trim(), speakerId };
    }
    const badKey = typeof tokens[tokens.length - 1] === 'string' ? tokens[tokens.length - 1] as string : '';
    throw unknownPathError(rawPath, tokens[2] === 'style' ? 'style' : 'speaker', badKey, tokens[2] === 'style' ? `speakers.${speakerId}.style.` : `speakers.${speakerId}.`);
  }

  if (root === 'chatLayout') {
    if (tokens.length !== 2 || typeof tokens[1] !== 'string') {
      throw styleError('STYLE_INVALID_PATH', `Invalid chatLayout style path "${rawPath}". Expected chatLayout.<field>.`, { path: rawPath });
    }
    const key = tokens[1];
    const field = getStyleField('layout', key);
    if (!field) throw unknownPathError(rawPath, 'layout', key, 'chatLayout.');
    return { field, tokens, path: rawPath.trim() };
  }

  if (root === 'background') {
    if (tokens.length === 2 && typeof tokens[1] === 'string') {
      const key = tokens[1];
      const field = getStyleField('background', key);
      if (!field) throw unknownPathError(rawPath, 'background', key, 'background.');
      return { field, tokens, path: rawPath.trim() };
    }
    if (tokens.length === 4 && tokens[1] === 'slides' && typeof tokens[2] === 'number' && typeof tokens[3] === 'string') {
      const index = tokens[2];
      const key = tokens[3];
      const field = getStyleField('slide', key);
      const background = isPlainObject(doc.background) ? doc.background : null;
      const slides = background && Array.isArray(background.slides) ? background.slides : null;
      if (!field && slides) {
        throw unknownPathError(rawPath, 'slide', key, `background.slides[${index}].`);
      }
      if (!slides || index < 0 || index >= slides.length || !isPlainObject(slides[index])) {
        throw styleError(
          'STYLE_INVALID_PATH',
          `Slide index ${index} in "${rawPath}" does not exist (project has ${slides ? slides.length : 0} slide${slides && slides.length === 1 ? '' : 's'}). style commands do not create slides.`,
          { path: rawPath },
        );
      }
      if (!field) throw unknownPathError(rawPath, 'slide', key, `background.slides[${index}].`);
      return { field, tokens, path: rawPath.trim(), slideIndex: index };
    }
    const key = typeof tokens[tokens.length - 1] === 'string' ? tokens[tokens.length - 1] as string : '';
    if (tokens[1] === 'slides') {
      throw styleError('STYLE_INVALID_PATH', `Invalid slide style path "${rawPath}". Expected background.slides[i].<field>.`, { path: rawPath });
    }
    throw unknownPathError(rawPath, 'background', key, 'background.');
  }

  if (root === 'ui') {
    if (tokens.length !== 2 || typeof tokens[1] !== 'string') {
      throw styleError('STYLE_INVALID_PATH', `Invalid ui style path "${rawPath}". Expected ui.<bubbleSnapshot*> (e.g. ui.bubbleSnapshotBackgroundColor).`, { path: rawPath });
    }
    const key = tokens[1];
    const field = getStyleField('snapshot', key);
    if (!field) throw unknownPathError(rawPath, 'snapshot', key, 'ui.');
    return { field, tokens, path: rawPath.trim() };
  }

  // fontPresets
  if (tokens.length !== 3 || typeof tokens[1] !== 'string' || typeof tokens[2] !== 'string') {
    throw styleError('STYLE_INVALID_PATH', `Invalid font preset style path "${rawPath}". Expected fontPresets.<id>.<field>.`, { path: rawPath });
  }
  const fontId = tokens[1];
  const key = tokens[2];
  const fontPresets = isPlainObject(doc.fontPresets) ? doc.fontPresets : null;
  const preset = fontPresets && Object.prototype.hasOwnProperty.call(fontPresets, fontId) ? fontPresets[fontId] : undefined;
  if (!isPlainObject(preset)) {
    const ids = fontPresets ? Object.keys(fontPresets) : [];
    const didYouMean = nearestName(fontId, ids);
    throw styleError(
      'STYLE_INVALID_PATH',
      `Unknown font preset "${fontId}" in "${rawPath}".${didYouMean ? ` Did you mean "${didYouMean}"?` : ''} style commands do not create font presets.`,
      { didYouMean, path: rawPath },
    );
  }
  const field = getStyleField('font', key);
  if (!field) throw unknownPathError(rawPath, 'font', key, `fontPresets.${fontId}.`);
  return { field, tokens, path: rawPath.trim(), fontId };
};

const readExplicit = (doc: Record<string, any>, tokens: PathToken[]): { explicit: boolean; value: unknown } => {
  let cursor: any = doc;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (typeof token === 'number') {
      if (!Array.isArray(cursor) || token < 0 || token >= cursor.length) return { explicit: false, value: undefined };
      cursor = cursor[token];
    } else {
      if (!isPlainObject(cursor) || !Object.prototype.hasOwnProperty.call(cursor, token) || cursor[token] === undefined) {
        return { explicit: false, value: undefined };
      }
      cursor = cursor[token];
    }
  }
  return { explicit: true, value: cursor };
};

const ensureContainersForTokens = (doc: Record<string, any>, tokens: PathToken[]) => {
  let cursor: any = doc;
  for (let index = 0; index < tokens.length - 1; index += 1) {
    const token = tokens[index];
    if (typeof token === 'number') {
      if (!Array.isArray(cursor)) throw styleError('STYLE_INVALID_PATH', 'Internal path error: expected array container.');
      cursor = cursor[token];
    } else {
      const nextToken = tokens[index + 1];
      const existing = cursor[token];
      if (!isPlainObject(existing) && !Array.isArray(existing)) {
        cursor[token] = typeof nextToken === 'number' ? [] : {};
      }
      cursor = cursor[token];
    }
  }
  return cursor as Record<string, any>;
};

const setExplicitValue = (doc: Record<string, any>, tokens: PathToken[], value: unknown) => {
  const parent = ensureContainersForTokens(doc, tokens);
  const leaf = tokens[tokens.length - 1];
  if (typeof leaf === 'number') {
    throw styleError('STYLE_INVALID_PATH', 'Style leaf must be an object property, not an array index.');
  }
  parent[leaf] = value;
};

const deleteExplicitValue = (doc: Record<string, any>, tokens: PathToken[]): { removed: boolean; previous: unknown } => {
  const read = readExplicit(doc, tokens);
  if (!read.explicit) return { removed: false, previous: undefined };
  let cursor: any = doc;
  for (let index = 0; index < tokens.length - 1; index += 1) {
    cursor = cursor[tokens[index]];
  }
  const leaf = tokens[tokens.length - 1];
  if (typeof leaf === 'string' && isPlainObject(cursor)) {
    delete cursor[leaf];
  }
  return { removed: true, previous: read.value };
};

// ---------------------------------------------------------------------------
// Effective defaults (context-aware)
// ---------------------------------------------------------------------------
const speakerTypeOf = (doc: Record<string, any>, speakerId?: string): 'speaker' | 'annotation' => {
  const speaker = speakerId && isPlainObject(doc.speakers) ? doc.speakers[speakerId] : undefined;
  return isPlainObject(speaker) && speaker.type === 'annotation' ? 'annotation' : 'speaker';
};

const slideTypeOf = (doc: Record<string, any>, slideIndex?: number): string => {
  const slide = slideIndex !== undefined && isPlainObject(doc.background) && Array.isArray(doc.background.slides)
    ? doc.background.slides[slideIndex]
    : undefined;
  if (!isPlainObject(slide)) return 'image';
  return typeof slide.type === 'string' && ['image', 'text', 'audio-viz'].includes(slide.type) ? slide.type : 'image';
};

const contextDefaultFor = (doc: Record<string, any>, resolved: ResolvedPath): unknown => {
  const { field } = resolved;
  const { domain, key } = field;
  if (domain === 'style') {
    const speakerType = speakerTypeOf(doc, resolved.speakerId);
    const defaults: Record<string, unknown> = speakerType === 'annotation' ? DEFAULT_ANNOTATION_STYLE : DEFAULT_BUBBLE_STYLE;
    if (Object.prototype.hasOwnProperty.call(defaults, key)) return defaults[key];
    return field.default;
  }
  if (domain === 'font') {
    const id = resolved.fontId || '';
    if (key === 'id' || key === 'name') return id;
    if (key === 'family') return deriveFontPresetFamily(id);
    if (key === 'filePath') return null;
    return field.default;
  }
  if (domain === 'slide') {
    const index = resolved.slideIndex ?? 0;
    if (key === 'id') return `slide-${index + 1}`;
    if (key === 'backgroundOrder' || key === 'overlayOrder') return index;
    if (key === 'name') return null;
    if (key === 'audioVizWidth' || key === 'audioVizHeight') {
      const canvasWidth = typeof doc.dimensions?.width === 'number' && doc.dimensions.width > 0 ? doc.dimensions.width : 1920;
      const width = Math.max(24, Math.round(canvasWidth * 0.62));
      if (key === 'audioVizWidth') return width;
      return Math.max(16, Math.round(width * 0.13));
    }
    return field.default;
  }
  return field.default;
};

const effectiveDefaultFor = (doc: Record<string, any>, resolved: ResolvedPath): unknown => {
  const { field } = resolved;
  if (field.domain === 'layout' && (field.key === 'paddingLeft' || field.key === 'paddingRight')) {
    const layout = isPlainObject(doc.chatLayout) ? doc.chatLayout : null;
    if (layout && typeof layout.paddingX === 'number' && Number.isFinite(layout.paddingX)) {
      return layout.paddingX;
    }
  }
  return contextDefaultFor(doc, resolved);
};

const computeEffective = (doc: Record<string, any>, resolved: ResolvedPath, explicit: { explicit: boolean; value: unknown }) => {
  const defaultValue = contextDefaultFor(doc, resolved);
  const effectiveValue = explicit.explicit ? explicit.value : effectiveDefaultFor(doc, resolved);
  return { defaultValue, effectiveValue };
};

// ---------------------------------------------------------------------------
// Discovery: list / get
// ---------------------------------------------------------------------------
export interface ListStyleOptions {
  projectPath?: string;
  domain?: StyleDomainSelection;
  speaker?: string;
  slide?: number;
}

export const listStyles = (options: ListStyleOptions = {}) => {
  const domainSelection: StyleDomainSelection = options.domain ?? 'all';
  const hasProject = options.projectPath !== undefined;
  let doc: Record<string, any> | null = null;
  let projectFilePath: string | null = null;
  if (hasProject) {
    const document = readProjectDocument(options.projectPath!);
    doc = document.parsed;
    projectFilePath = document.projectFilePath;
  }

  const domains: Record<string, any> = {};
  const selectedDomains = domainSelection === 'all'
    ? [...STYLE_DOMAIN_ORDER, 'markdown' as const]
    : [domainSelection];
  for (const domain of selectedDomains) {
    if (domain === 'markdown') {
      domains.markdown = {
        label: STYLE_DOMAIN_LABELS.markdown,
        syntax: MARKDOWN_SYNTAX.map((entry) => ({ ...entry })),
        notes: [...MARKDOWN_NOTES],
      };
    } else {
      domains[domain] = {
        label: STYLE_DOMAIN_LABELS[domain],
        fields: STYLE_FIELDS_BY_DOMAIN[domain].map(publicField),
      };
    }
  }

  const response: Record<string, any> = {
    ok: true,
    command: 'style',
    action: 'list',
  };
  if (projectFilePath) response.project = projectFilePath;
  response.catalogVersion = STYLE_CATALOG_VERSION;
  response.domain = domainSelection;
  response.domains = domains;
  if (selectedDomains.includes('speaker') || selectedDomains.includes('style') || domainSelection === 'all') {
    response.annotationDefaults = cloneJson(ANNOTATION_DEFAULTS);
  }
  response.notes = [...STYLE_LIST_NOTES];
  response.fieldCount = STYLE_FIELDS.length;
  response.markdownCount = MARKDOWN_SYNTAX.length;

  if (hasProject && doc) {
    if (options.speaker !== undefined) {
      const speakers = isPlainObject(doc.speakers) ? doc.speakers : {};
      if (!Object.prototype.hasOwnProperty.call(speakers, options.speaker) || !isPlainObject(speakers[options.speaker])) {
        const ids = Object.keys(speakers);
        const didYouMean = nearestName(options.speaker, ids);
        throw styleError('STYLE_UNKNOWN_FIELD', `Unknown speaker "${options.speaker}".${didYouMean ? ` Did you mean "${didYouMean}"?` : ''}`, { didYouMean, path: `speakers.${options.speaker}` });
      }
    }
    if (options.slide !== undefined) {
      const slides = isPlainObject(doc.background) && Array.isArray(doc.background.slides) ? doc.background.slides : [];
      if (!Number.isInteger(options.slide) || options.slide < 0 || options.slide >= slides.length || !isPlainObject(slides[options.slide])) {
        throw styleError('STYLE_INVALID_PATH', `Slide index ${options.slide} does not exist (project has ${slides.length} slide${slides.length === 1 ? '' : 's'}).`, { path: `background.slides[${options.slide}]` });
      }
    }

    const items: Array<Record<string, any>> = [];
    const includeDomain = (domain: StyleDomain) => domainSelection === 'all' || domainSelection === domain;
    const passesFilters = (concretePath: string, domain: StyleDomain, speakerId?: string, slideIndex?: number) => {
      if (!includeDomain(domain)) return false;
      if (options.speaker !== undefined && speakerId !== options.speaker) return false;
      if (options.slide !== undefined && slideIndex !== options.slide) return false;
      return Boolean(concretePath);
    };
    const pushItem = (resolved: ResolvedPath) => {
      if (!passesFilters(resolved.path, resolved.field.domain, resolved.speakerId, resolved.slideIndex)) return;
      const explicit = readExplicit(doc!, resolved.tokens);
      const { defaultValue, effectiveValue } = computeEffective(doc!, resolved, explicit);
      items.push({
        path: resolved.path,
        templatePath: resolved.field.path,
        domain: resolved.field.domain,
        key: resolved.field.key,
        type: resolved.field.type,
        explicit: explicit.explicit,
        value: explicit.explicit ? explicit.value : null,
        default: defaultValue,
        effective: effectiveValue,
        source: explicit.explicit ? 'explicit' : 'default',
        affectsRender: resolved.field.affectsRender,
        scopeNotes: resolved.field.scopeNotes,
      });
    };

    if (includeDomain('speaker') || includeDomain('style')) {
      const speakers = isPlainObject(doc.speakers) ? doc.speakers : {};
      for (const [speakerId, speaker] of Object.entries(speakers)) {
        if (!isPlainObject(speaker)) continue;
        if (options.speaker !== undefined && speakerId !== options.speaker) continue;
        for (const entry of STYLE_FIELDS_BY_DOMAIN.speaker) {
          pushItem({
            field: entry,
            tokens: ['speakers', speakerId, entry.key],
            path: `speakers.${speakerId}.${entry.key}`,
            speakerId,
          });
        }
        for (const entry of STYLE_FIELDS_BY_DOMAIN.style) {
          pushItem({
            field: entry,
            tokens: ['speakers', speakerId, 'style', entry.key],
            path: `speakers.${speakerId}.style.${entry.key}`,
            speakerId,
          });
        }
      }
    }
    if (includeDomain('layout') && options.speaker === undefined && options.slide === undefined) {
      for (const entry of STYLE_FIELDS_BY_DOMAIN.layout) {
        pushItem({ field: entry, tokens: ['chatLayout', entry.key], path: `chatLayout.${entry.key}` });
      }
    }
    if (includeDomain('background') && options.speaker === undefined && options.slide === undefined) {
      for (const entry of STYLE_FIELDS_BY_DOMAIN.background) {
        pushItem({ field: entry, tokens: ['background', entry.key], path: `background.${entry.key}` });
      }
    }
    if (includeDomain('slide') && options.speaker === undefined) {
      const slides = isPlainObject(doc.background) && Array.isArray(doc.background.slides) ? doc.background.slides : [];
      for (let index = 0; index < slides.length; index += 1) {
        if (!isPlainObject(slides[index])) continue;
        if (options.slide !== undefined && index !== options.slide) continue;
        for (const entry of STYLE_FIELDS_BY_DOMAIN.slide) {
          pushItem({
            field: entry,
            tokens: ['background', 'slides', index, entry.key],
            path: `background.slides[${index}].${entry.key}`,
            slideIndex: index,
          });
        }
      }
    }
    if (includeDomain('font') && options.speaker === undefined && options.slide === undefined) {
      const fontPresets = isPlainObject(doc.fontPresets) ? doc.fontPresets : {};
      for (const [fontId, preset] of Object.entries(fontPresets)) {
        if (!isPlainObject(preset)) continue;
        for (const entry of STYLE_FIELDS_BY_DOMAIN.font) {
          pushItem({
            field: entry,
            tokens: ['fontPresets', fontId, entry.key],
            path: `fontPresets.${fontId}.${entry.key}`,
            fontId,
          });
        }
      }
    }
    if (includeDomain('snapshot') && options.speaker === undefined && options.slide === undefined) {
      for (const entry of STYLE_FIELDS_BY_DOMAIN.snapshot) {
        pushItem({
          field: entry,
          tokens: ['ui', entry.key],
          path: `ui.${entry.key}`,
        });
      }
    }
    response.items = items;
  }

  return response;
};

export interface GetStyleOptions {
  projectPath: string;
  path: string;
  effective?: boolean;
}

export const getStyle = (options: GetStyleOptions) => {
  const document = readProjectDocument(options.projectPath);
  const doc = document.parsed;
  const resolved = resolvePathForDocument(doc, options.path);
  const explicit = readExplicit(doc, resolved.tokens);
  const { defaultValue, effectiveValue } = computeEffective(doc, resolved, explicit);
  const baseValue = explicit.explicit ? explicit.value : null;
  const response: Record<string, any> = {
    ok: true,
    command: 'style',
    action: 'get',
    project: document.projectFilePath,
    path: resolved.path,
    exists: true,
    explicit: explicit.explicit,
    value: options.effective ? effectiveValue : baseValue,
    defaultValue,
    effectiveValue,
    source: explicit.explicit ? 'explicit' : 'default',
    field: publicField(resolved.field),
  };
  if (options.effective) {
    response.explicitValue = baseValue;
    response.requestedEffective = true;
  }
  return response;
};

// ---------------------------------------------------------------------------
// Parsing CLI values
// ---------------------------------------------------------------------------
const expectedTypeText = (entry: StyleField): string => {
  switch (entry.type) {
    case 'enum': return `one of ${(entry.enum || []).join(', ')}`;
    case 'color': return 'a CSS color string';
    case 'colorArray': return 'a JSON array of CSS colors';
    case 'number':
    case 'integer': return entry.type === 'integer' ? 'an integer' : 'a number';
    case 'boolean': return 'true or false';
    case 'string':
    default: return 'a string';
  }
};

export const parseStyleValue = (entry: StyleField, raw: string, issuePath: string = entry.path): unknown => {
  if (entry.type === 'string' || entry.type === 'enum' || entry.type === 'color') {
    if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
      try {
        const parsed = JSON.parse(raw);
        if (typeof parsed === 'string') return parsed;
      } catch {
        // fall through: treat as bare string
      }
    }
    if (raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'")) {
      return raw.slice(1, -1);
    }
    return raw;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw styleError(
      'PROJECT_INVALID_TYPE',
      `Invalid value ${JSON.stringify(raw)}: expected ${expectedTypeText(entry)} (use a JSON literal for non-string fields).`,
      { path: issuePath },
    );
  }
  const typeOk = entry.type === 'boolean'
    ? typeof parsed === 'boolean'
    : entry.type === 'colorArray'
      ? Array.isArray(parsed)
      : typeof parsed === 'number' && Number.isFinite(parsed);
  if (!typeOk) {
    throw styleError(
      'PROJECT_INVALID_TYPE',
      `Invalid value ${JSON.stringify(raw)}: expected ${expectedTypeText(entry)}.`,
      { path: issuePath },
    );
  }
  return parsed;
};

// ---------------------------------------------------------------------------
// Validation diffing, warnings, atomic write
// ---------------------------------------------------------------------------
const issueKey = (issue: ValidationIssue) => `${issue.code}@${issue.path}@${issue.message}`;

const findNewErrors = (
  before: ValidationIssue[],
  after: ValidationIssue[],
): ValidationIssue[] => {
  const beforeSet = new Set(before.map(issueKey));
  return after.filter((issue) => !beforeSet.has(issueKey(issue)));
};

const dedupeWarnings = (warnings: ValidationIssue[]): ValidationIssue[] => {
  const seen = new Set<string>();
  const result: ValidationIssue[] = [];
  for (const warning of warnings) {
    const key = `${warning.code}@${warning.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(warning);
  }
  return result;
};

const contextScopeWarnings = (doc: Record<string, any>, resolved: ResolvedPath, value: unknown): ValidationIssue[] => {
  const warnings: ValidationIssue[] = [];
  const { field } = resolved;
  const { domain, key } = field;
  const { path: issuePath } = resolved;
  const add = (code: string, message: string) => warnings.push({ code, path: issuePath, message });
  const speakerType = domain === 'style' ? speakerTypeOf(doc, resolved.speakerId) : 'speaker';
  const slideType = domain === 'slide' ? slideTypeOf(doc, resolved.slideIndex) : null;

  if (!field.affectsRender || field.deprecated) {
    add('PROJECT_STYLE_FIELD_NO_EFFECT', `${issuePath} does not affect rendering${field.scopeNotes ? `: ${field.scopeNotes}` : '.'}`);
  }
  if (domain === 'style' && speakerType !== 'annotation') {
    if (key === 'margin') {
      add('PROJECT_STYLE_FIELD_LIMITED_SCOPE', 'speaker.style.margin only affects annotation speakers (type="annotation"); normal bubble spacing is controlled by chatLayout.compactSpacing.');
    } else if (['annotationBorderRadius', 'maxWidth', 'annotationPosition', 'annotationAlign', 'annotationTextAlign', 'annotationMarginX', 'annotationFollowGlobalPadding', 'animationStyle'].includes(key)) {
      add('PROJECT_STYLE_FIELD_LIMITED_SCOPE', `speaker.style.${key} only affects annotation speakers (type="annotation"); normal speakers ignore it.`);
    }
  }
  if (domain === 'slide' && (key === 'fit' || key === 'position')) {
    add('PROJECT_STYLE_FIELD_NO_EFFECT', `slides[].${key} is not read by the renderer; use intrinsicWidth/intrinsicHeight/scale/offsetX/offsetY instead.`);
  }
  if (domain === 'layout' && key === 'showMeta' && value === false) {
    const layout = isPlainObject(doc.chatLayout) ? doc.chatLayout : {};
    if (layout.showSpeakerName !== false && layout.showTimestamp !== false) {
      add('PROJECT_STYLE_FIELD_NO_EFFECT', 'showMeta is only a fallback when showSpeakerName/showTimestamp are missing (both default true); setting showMeta:false alone has no effect.');
    }
  }
  if (domain === 'slide' && key === 'audioVizSmoothing' && typeof value === 'number' && Number.isInteger(value) && value > 0) {
    add('PROJECT_AUDIO_VIZ_SMOOTHING_SUSPECTED_MS', 'audioVizSmoothing is in seconds (0-0.18); an integer > 0 looks like milliseconds (desktop UI shows ms).');
  }
  if (domain === 'slide') {
    const audioVizKeys = ['audioVizMode', 'audioVizColorMode', 'audioVizColor', 'audioVizColors', 'audioVizCornerStyle', 'audioVizAlignment', 'audioVizBars', 'audioVizGain', 'audioVizSmoothing', 'audioVizWidth', 'audioVizHeight'];
    const textKeys = ['text', 'textColor', 'textStrokeColor', 'textStrokeWidth', 'textShadowColor', 'textShadowSize', 'fontFamily', 'fontSize', 'fontWeight', 'textAlign'];
    const imageKeys = ['image', 'intrinsicWidth', 'intrinsicHeight', 'imageBorderColor', 'imageBorderWidth', 'imageShadowColor', 'imageShadowSize'];
    if (audioVizKeys.includes(key) && slideType !== 'audio-viz') {
      add('PROJECT_STYLE_FIELD_LIMITED_SCOPE', `background.slides[].${key} only affects type="audio-viz" layers (current layer type: ${slideType}).`);
    } else if (textKeys.includes(key) && slideType !== 'text') {
      add('PROJECT_STYLE_FIELD_LIMITED_SCOPE', `background.slides[].${key} only affects type="text" layers (current layer type: ${slideType}).`);
    } else if (imageKeys.includes(key) && slideType !== 'image') {
      add('PROJECT_STYLE_FIELD_LIMITED_SCOPE', `background.slides[].${key} only affects type="image" layers (current layer type: ${slideType}).`);
    }
  }
  return warnings;
};

const stringifyPreservingFormat = (originalText: string, document: Record<string, any>): string => {
  const bom = originalText.startsWith('\ufeff') ? '\ufeff' : '';
  const indentMatch = originalText.match(/\r?\n([ \t]+)"/);
  const indent = indentMatch ? indentMatch[1].slice(0, 10) : '  ';
  const newline = originalText.includes('\r\n') ? '\r\n' : '\n';
  const trailingNewline = /(?:\r?\n)$/.test(originalText);
  let text = JSON.stringify(document, null, indent);
  if (newline === '\r\n') text = text.replace(/\n/g, '\r\n');
  if (trailingNewline) text += newline;
  return bom + text;
};

const readRawProjectText = (projectFilePath: string): string => fs.readFileSync(path.resolve(projectFilePath), 'utf8');

const writeProjectAtomically = (projectFilePath: string, originalText: string, document: Record<string, any>) => {
  const absolute = path.resolve(projectFilePath);
  const text = stringifyPreservingFormat(originalText, document);
  const tempPath = `${absolute}.style-tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  fs.writeFileSync(tempPath, text, 'utf8');
  try {
    replaceExportOutput(tempPath, absolute);
  } catch (error) {
    try {
      if (fs.existsSync(tempPath)) fs.rmSync(tempPath, { force: true });
    } catch {
      // preserve original error
    }
    throw error;
  }
};

// ---------------------------------------------------------------------------
// set / set-batch / reset
// ---------------------------------------------------------------------------
export interface SetStyleOptions {
  projectPath: string;
  path: string;
  rawValue: string;
  dryRun?: boolean;
}

export const setStyle = (options: SetStyleOptions) => {
  const rawText = readRawProjectText(options.projectPath);
  const document = readProjectDocument(options.projectPath);
  const before = validateProjectDocument(document.parsed, document.projectDir);
  const resolved = resolvePathForDocument(document.parsed, options.path);
  const candidate = cloneJson(document.parsed);
  const previous = readExplicit(document.parsed, resolved.tokens);
  const value = parseStyleValue(resolved.field, options.rawValue, resolved.path);
  setExplicitValue(candidate, resolved.tokens, value);
  const after = validateProjectDocument(candidate, document.projectDir);
  const newErrors = findNewErrors(before.errors, after.errors);
  if (newErrors.length > 0) {
    const first = newErrors[0];
    throw styleError(first.code, `${first.path ? `${first.path}: ` : ''}${first.message}`, {
      path: first.path || resolved.path,
      errors: newErrors,
    });
  }
  const changed = !(previous.explicit && JSON.stringify(previous.value) === JSON.stringify(value));
  const scratch = cloneJson(document.parsed);
  const effectiveDoc = changed ? candidate : scratch;
  const scopeWarnings = contextScopeWarnings(effectiveDoc, resolved, value);
  const warnings = dedupeWarnings([...scopeWarnings, ...after.warnings]);
  if (changed && options.dryRun !== true) {
    writeProjectAtomically(document.projectFilePath, rawText, candidate);
  }
  return {
    ok: true,
    command: 'style',
    action: 'set',
    project: document.projectFilePath,
    path: resolved.path,
    previousValue: previous.explicit ? previous.value : null,
    value,
    changed,
    dryRun: options.dryRun === true,
    valid: after.errors.length === 0,
    errors: after.errors,
    warnings,
    affectedRender: resolved.field.affectsRender,
  };
};

const flattenJsonPatch = (patch: Record<string, any>): Array<{ path: string; value: unknown }> => {
  const entries: Array<{ path: string; value: unknown }> = [];
  const pathLike = (key: string) => key.includes('.') || key.includes('[');
  const topKeys = Object.keys(patch);
  if (topKeys.length > 0 && topKeys.every(pathLike)) {
    for (const key of topKeys) entries.push({ path: key, value: patch[key] });
    return entries;
  }
  const walk = (value: unknown, prefix: string) => {
    if (Array.isArray(value) || !isPlainObject(value)) {
      if (!prefix) throw styleError('STYLE_INVALID_PATH', 'JSON patch must be a non-empty object of style paths or nested objects.');
      entries.push({ path: prefix, value });
      return;
    }
    const keys = Object.keys(value);
    if (keys.length === 0) {
      if (prefix) entries.push({ path: prefix, value: {} });
      return;
    }
    for (const key of keys) {
      const next = prefix ? `${prefix}.${key}` : key;
      walk(value[key], next);
    }
  };
  walk(patch, '');
  if (entries.length === 0) {
    throw styleError('STYLE_INVALID_PATH', 'JSON patch must contain at least one style path/value.');
  }
  return entries;
};

export interface SetStyleBatchOptions {
  projectPath: string;
  patch: Record<string, any>;
  dryRun?: boolean;
}

export const setStyleBatch = (options: SetStyleBatchOptions) => {
  const rawText = readRawProjectText(options.projectPath);
  const document = readProjectDocument(options.projectPath);
  const before = validateProjectDocument(document.parsed, document.projectDir);
  const initialDoc = document.parsed;
  const patchEntries = flattenJsonPatch(options.patch);
  const candidate = cloneJson(initialDoc);
  const changes: Array<Record<string, any>> = [];
  const touched: ResolvedPath[] = [];

  for (const entry of patchEntries) {
    const resolved = resolvePathForDocument(candidate, entry.path);
    const previous = readExplicit(initialDoc, resolved.tokens);
    const value = typeof entry.value === 'string'
      ? (resolved.field.type === 'string' || resolved.field.type === 'enum' || resolved.field.type === 'color'
        ? entry.value
        : parseStyleValue(resolved.field, entry.value, resolved.path))
      : entry.value;
    // Validate patch-provided non-string types through the same path as validate.
    const current = readExplicit(candidate, resolved.tokens);
    setExplicitValue(candidate, resolved.tokens, value);
    if (current.explicit && JSON.stringify(current.value) === JSON.stringify(value)) {
      // still continue; resolved for warnings later
    }
    touched.push(resolved);
    changes.push({
      path: resolved.path,
      previousValue: previous.explicit ? previous.value : null,
      value,
      changed: !(previous.explicit && JSON.stringify(previous.value) === JSON.stringify(value)),
      affectedRender: resolved.field.affectsRender,
    });
  }

  const after = validateProjectDocument(candidate, document.projectDir);
  const newErrors = findNewErrors(before.errors, after.errors);
  if (newErrors.length > 0) {
    const first = newErrors[0];
    throw styleError(first.code, `${first.path ? `${first.path}: ` : ''}${first.message}`, {
      path: first.path,
      errors: newErrors,
    });
  }
  const scopeWarnings = touched.flatMap((resolved, index) =>
    contextScopeWarnings(candidate, resolved, changes[index]?.value));
  const warnings = dedupeWarnings([...scopeWarnings, ...after.warnings]);
  const changed = changes.some((change) => change.changed);
  if (changed && options.dryRun !== true) {
    writeProjectAtomically(document.projectFilePath, rawText, candidate);
  }
  return {
    ok: true,
    command: 'style',
    action: 'set-batch',
    project: document.projectFilePath,
    changes,
    changed,
    dryRun: options.dryRun === true,
    valid: after.errors.length === 0,
    errors: after.errors,
    warnings,
    affectedRender: changes.some((change) => change.affectedRender),
  };
};

export interface ResetStyleOptions {
  projectPath: string;
  path: string;
}

export const resetStyle = (options: ResetStyleOptions) => {
  const rawText = readRawProjectText(options.projectPath);
  const document = readProjectDocument(options.projectPath);
  const before = validateProjectDocument(document.parsed, document.projectDir);
  const resolved = resolvePathForDocument(document.parsed, options.path);
  const candidate = cloneJson(document.parsed);
  const removed = deleteExplicitValue(candidate, resolved.tokens);
  const after = validateProjectDocument(candidate, document.projectDir);
  const newErrors = findNewErrors(before.errors, after.errors);
  if (newErrors.length > 0) {
    const first = newErrors[0];
    throw styleError(first.code, `${first.path ? `${first.path}: ` : ''}${first.message}`, {
      path: first.path || resolved.path,
      errors: newErrors,
    });
  }
  const changed = removed.removed;
  if (changed) {
    writeProjectAtomically(document.projectFilePath, rawText, candidate);
  }
  const explicitAfter = readExplicit(candidate, resolved.tokens);
  const { defaultValue, effectiveValue } = computeEffective(candidate, resolved, explicitAfter);
  const warnings = dedupeWarnings(after.warnings);
  return {
    ok: true,
    command: 'style',
    action: 'reset',
    project: document.projectFilePath,
    path: resolved.path,
    previousValue: removed.removed ? removed.previous : null,
    removed: removed.removed,
    changed,
    explicit: explicitAfter.explicit,
    defaultValue,
    effectiveValue,
    value: explicitAfter.explicit ? explicitAfter.value : null,
    valid: after.errors.length === 0,
    errors: after.errors,
    warnings,
    affectedRender: resolved.field.affectsRender,
  };
};

// ---------------------------------------------------------------------------
// Presets
// ---------------------------------------------------------------------------
interface NormalizedPresetPayload {
  style: Record<string, any>;
  avatar: string;
  side: string;
}

const normalizePresetPayload = (value: unknown): NormalizedPresetPayload | null => {
  if (!isPlainObject(value)) return null;
  const hasPayloadStyle = Object.prototype.hasOwnProperty.call(value, 'style');
  const style = hasPayloadStyle ? value.style : value;
  if (!isPlainObject(style)) return null;
  return {
    style: cloneJson(style),
    avatar: typeof value.avatar === 'string' ? value.avatar : '',
    side: typeof value.side === 'string' ? value.side : 'left',
  };
};

const collectProjectPresetMaps = (doc: Record<string, any>) => {
  const ui = isPlainObject(doc.ui) ? doc.ui : {};
  const speakers = isPlainObject(ui.presets) ? ui.presets : {};
  const annotations = isPlainObject(ui.annotationPresets) ? ui.annotationPresets : {};
  return { speakers, annotations };
};

export const listPresets = (options: { projectPath?: string } = {}) => {
  const presets: Array<Record<string, any>> = BUILTIN_PRESETS.map((preset) => ({
    ...clonePreset(preset),
    source: 'builtin' as const,
  }));
  if (options.projectPath !== undefined) {
    const document = readProjectDocument(options.projectPath);
    const maps = collectProjectPresetMaps(document.parsed);
    for (const [scopeKind, map] of [['speaker', maps.speakers], ['annotation', maps.annotations]] as const) {
      for (const [name, raw] of Object.entries(map)) {
        const payload = normalizePresetPayload(raw);
        if (!payload) continue;
        presets.push({
          name,
          description: `项目预设（${scopeKind === 'annotation' ? 'ui.annotationPresets' : 'ui.presets'}）`,
          scope: scopeKind,
          style: scopeKind === 'speaker' ? payload.style : null,
          annotationStyle: scopeKind === 'annotation' ? payload.style : null,
          layout: {},
          source: 'project',
        });
      }
    }
  }
  return {
    ok: true,
    command: 'style',
    action: 'preset.list',
    ...(options.projectPath ? { project: path.resolve(options.projectPath) } : {}),
    presets,
  };
};

export const showPreset = (name: string) => {
  const preset = getBuiltinPreset(name);
  if (!preset) {
    const didYouMean = nearestName(name, BUILTIN_PRESETS.map((entry) => entry.name));
    throw styleError(
      'STYLE_UNKNOWN_PRESET',
      `Unknown built-in preset "${name}".${didYouMean ? ` Did you mean "${didYouMean}"?` : ''} Available: ${BUILTIN_PRESETS.map((entry) => entry.name).join(', ')}.`,
      { didYouMean, path: name },
    );
  }
  return {
    ok: true,
    command: 'style',
    action: 'preset.show',
    preset: { ...clonePreset(preset), source: 'builtin' },
  };
};

export interface ApplyPresetOptions {
  projectPath: string;
  presetName: string;
  target: { kind: 'speaker'; id: string } | { kind: 'annotation' };
  lock?: boolean;
  withLayout?: boolean;
}

export const applyPreset = (options: ApplyPresetOptions) => {
  const rawText = readRawProjectText(options.projectPath);
  const document = readProjectDocument(options.projectPath);
  const doc = document.parsed;
  const before = validateProjectDocument(doc, document.projectDir);
  const candidate = cloneJson(doc);

  const targetKind = options.target.kind;
  let targetId: string;
  if (targetKind === 'speaker') {
    targetId = options.target.id;
    const speakers = isPlainObject(candidate.speakers) ? candidate.speakers : null;
    const speaker = speakers && Object.prototype.hasOwnProperty.call(speakers, targetId) ? speakers[targetId] : undefined;
    if (!isPlainObject(speaker)) {
      const ids = speakers ? Object.keys(speakers) : [];
      const didYouMean = nearestName(targetId, ids);
      throw styleError('STYLE_INVALID_TARGET', `Unknown speaker "${targetId}".${didYouMean ? ` Did you mean "${didYouMean}"?` : ''}`, { didYouMean, path: `speakers.${targetId}` });
    }
  } else {
    targetId = 'ANNOTATION';
  }

  const actualKind: 'speaker' | 'annotation' = targetKind === 'annotation'
    ? 'annotation'
    : (isPlainObject(candidate.speakers?.[targetId]) && candidate.speakers[targetId].type === 'annotation' ? 'annotation' : 'speaker');

  // Resolve project preset first (project-specific overrides), then built-in.
  const projectMaps = collectProjectPresetMaps(doc);
  const projectMap = actualKind === 'annotation' ? projectMaps.annotations : projectMaps.speakers;
  const projectRaw = Object.prototype.hasOwnProperty.call(projectMap, options.presetName) ? projectMap[options.presetName] : undefined;
  const projectPayload = normalizePresetPayload(projectRaw);
  const builtin = projectPayload ? undefined : getBuiltinPreset(options.presetName);
  if (!projectPayload && !builtin) {
    const names = [
      ...Object.keys(projectMaps.speakers),
      ...Object.keys(projectMaps.annotations),
      ...BUILTIN_PRESETS.map((entry) => entry.name),
    ];
    const didYouMean = nearestName(options.presetName, names);
    throw styleError(
      'STYLE_UNKNOWN_PRESET',
      `Unknown preset "${options.presetName}".${didYouMean ? ` Did you mean "${didYouMean}"?` : ''} Run "pomchat style preset list --json" to see presets.`,
      { didYouMean, path: options.presetName },
    );
  }

  let scope: PresetScope;
  let presetStyle: Record<string, any>;
  let presetLayout: Record<string, unknown> = {};
  let payloadAvatar: string | null = null;
  let payloadSide: string | null = null;
  if (builtin) {
    scope = builtin.scope;
    const rawStyle = actualKind === 'annotation' ? builtin.annotationStyle : builtin.style;
    if (!rawStyle) {
      throw styleError(
        'STYLE_PRESET_SCOPE',
        `Preset "${options.presetName}" has scope "${builtin.scope}" and cannot be applied to a ${actualKind}.`,
        { path: options.presetName },
      );
    }
    presetStyle = cloneJson(rawStyle);
    presetLayout = cloneJson(builtin.layout);
  } else {
    scope = actualKind;
    presetStyle = projectPayload!.style;
    payloadAvatar = Object.prototype.hasOwnProperty.call(projectRaw && typeof projectRaw === 'object' ? projectRaw : {}, 'avatar')
      ? projectPayload!.avatar
      : null;
    payloadSide = Object.prototype.hasOwnProperty.call(projectRaw && typeof projectRaw === 'object' ? projectRaw : {}, 'side')
      ? projectPayload!.side
      : null;
  }
  if (scope !== 'both' && scope !== actualKind) {
    throw styleError(
      'STYLE_PRESET_SCOPE',
      `Preset "${options.presetName}" has scope "${scope}" and cannot be applied to a ${actualKind}.`,
      { path: options.presetName },
    );
  }

  const contextDefaults = actualKind === 'annotation' ? DEFAULT_ANNOTATION_STYLE : DEFAULT_BUBBLE_STYLE;
  let speaker: Record<string, any>;
  if (actualKind === 'annotation') {
    if (!isPlainObject(candidate.speakers)) candidate.speakers = {};
    if (!isPlainObject(candidate.speakers.ANNOTATION)) {
      candidate.speakers.ANNOTATION = {
        name: ANNOTATION_DEFAULTS.speaker.name,
        avatar: ANNOTATION_DEFAULTS.speaker.avatar,
        side: ANNOTATION_DEFAULTS.speaker.side,
        type: 'annotation',
        showAvatar: false,
        style: {},
      };
    }
    speaker = candidate.speakers.ANNOTATION;
    if (!isPlainObject(speaker)) {
      throw styleError('STYLE_INVALID_TARGET', 'speakers.ANNOTATION must be an object.', { path: 'speakers.ANNOTATION' });
    }
    speaker.type = 'annotation';
    if (typeof speaker.side !== 'string') speaker.side = 'center';
  } else {
    speaker = candidate.speakers[targetId];
  }
  const existingStyle = isPlainObject(speaker.style) ? speaker.style : {};
  const mergedStyle: Record<string, any> = {
    ...contextDefaults,
    ...existingStyle,
    ...presetStyle,
  };
  speaker.style = mergedStyle;
  speaker.preset = options.presetName;
  speaker.lockPreset = options.lock !== false;
  if (payloadAvatar !== null) speaker.avatar = payloadAvatar;
  if (payloadSide !== null) speaker.side = payloadSide;

  const appliedLayoutPaths: string[] = [];
  if (options.withLayout === true && Object.keys(presetLayout).length > 0) {
    if (!isPlainObject(candidate.chatLayout)) candidate.chatLayout = {};
    for (const [key, value] of Object.entries(presetLayout)) {
      candidate.chatLayout[key] = value;
      appliedLayoutPaths.push(`chatLayout.${key}`);
    }
  }

  const after = validateProjectDocument(candidate, document.projectDir);
  const newErrors = findNewErrors(before.errors, after.errors);
  if (newErrors.length > 0) {
    const first = newErrors[0];
    throw styleError(first.code, `${first.path ? `${first.path}: ` : ''}${first.message}`, {
      path: first.path,
      errors: newErrors,
    });
  }

  const styleKeys = Object.keys(mergedStyle).filter((key) => getStyleField('style', key));
  const appliedPaths = [
    ...styleKeys.map((key) => `speakers.${targetId}.style.${key}`),
    `speakers.${targetId}.preset`,
    `speakers.${targetId}.lockPreset`,
    ...(payloadAvatar !== null ? [`speakers.${targetId}.avatar`] : []),
    ...(payloadSide !== null ? [`speakers.${targetId}.side`] : []),
  ];
  const beforeRelevant = {
    speaker: doc.speakers?.[targetId] ?? null,
    chatLayout: doc.chatLayout ?? null,
  };
  const afterRelevant = {
    speaker: candidate.speakers[targetId],
    chatLayout: candidate.chatLayout ?? null,
  };
  const changed = JSON.stringify(beforeRelevant) !== JSON.stringify(afterRelevant);
  if (changed) {
    writeProjectAtomically(document.projectFilePath, rawText, candidate);
  }
  const warnings = dedupeWarnings(after.warnings);
  return {
    ok: true,
    command: 'style',
    action: 'preset.apply',
    project: document.projectFilePath,
    preset: options.presetName,
    source: builtin ? 'builtin' : 'project',
    target: { kind: actualKind, id: targetId },
    appliedPaths,
    appliedLayoutPaths,
    changed,
    valid: after.errors.length === 0,
    errors: after.errors,
    warnings,
  };
};

export interface SavePresetOptions {
  projectPath: string;
  presetName: string;
  target: { kind: 'speaker'; id: string } | { kind: 'annotation' };
}

const ensureUiMap = (doc: Record<string, any>, mapKey: 'presets' | 'annotationPresets'): Record<string, any> => {
  if (!isPlainObject(doc.ui)) doc.ui = {};
  if (!isPlainObject(doc.ui[mapKey])) doc.ui[mapKey] = {};
  return doc.ui[mapKey];
};

export const savePreset = (options: SavePresetOptions) => {
  const name = options.presetName.trim();
  if (!name) throw styleError('STYLE_INVALID_PRESET_NAME', 'Preset name must be non-empty.');
  const rawText = readRawProjectText(options.projectPath);
  const document = readProjectDocument(options.projectPath);
  const doc = document.parsed;
  const before = validateProjectDocument(doc, document.projectDir);
  const candidate = cloneJson(doc);
  const isAnnotation = options.target.kind === 'annotation';
  const targetSpeakerId = options.target.kind === 'speaker' ? options.target.id : 'ANNOTATION';
  let speaker: Record<string, any> | undefined;
  if (isAnnotation) {
    const existing = isPlainObject(candidate.speakers) && Object.prototype.hasOwnProperty.call(candidate.speakers, 'ANNOTATION')
      ? candidate.speakers.ANNOTATION
      : undefined;
    speaker = isPlainObject(existing)
      ? existing
      : {
          name: ANNOTATION_DEFAULTS.speaker.name,
          avatar: '',
          side: 'center',
          type: 'annotation',
          style: cloneJson(DEFAULT_ANNOTATION_STYLE),
        };
  } else {
    const id = targetSpeakerId;
    speaker = isPlainObject(candidate.speakers) && Object.prototype.hasOwnProperty.call(candidate.speakers, id)
      ? candidate.speakers[id]
      : undefined;
    if (!isPlainObject(speaker)) {
      const ids = isPlainObject(candidate.speakers) ? Object.keys(candidate.speakers) : [];
      const didYouMean = nearestName(id, ids);
      throw styleError('STYLE_INVALID_TARGET', `Unknown speaker "${id}".${didYouMean ? ` Did you mean "${didYouMean}"?` : ''}`, { didYouMean, path: `speakers.${id}` });
    }
  }
  const contextDefaults = isAnnotation ? DEFAULT_ANNOTATION_STYLE : DEFAULT_BUBBLE_STYLE;
  const style = {
    ...cloneJson(contextDefaults),
    ...(isPlainObject(speaker.style) ? cloneJson(speaker.style) : {}),
  };
  const payload = {
    style,
    avatar: typeof speaker.avatar === 'string' ? speaker.avatar : '',
    side: typeof speaker.side === 'string' ? speaker.side : (isAnnotation ? 'center' : 'left'),
  };
  const map = ensureUiMap(candidate, isAnnotation ? 'annotationPresets' : 'presets');
  const overwritten = Object.prototype.hasOwnProperty.call(map, name);
  map[name] = payload;
  const after = validateProjectDocument(candidate, document.projectDir);
  const newErrors = findNewErrors(before.errors, after.errors);
  if (newErrors.length > 0) {
    const first = newErrors[0];
    throw styleError(first.code, `${first.path ? `${first.path}: ` : ''}${first.message}`, {
      path: first.path,
      errors: newErrors,
    });
  }
  writeProjectAtomically(document.projectFilePath, rawText, candidate);
  return {
    ok: true,
    command: 'style',
    action: 'preset.save',
    project: document.projectFilePath,
    preset: name,
    scope: isAnnotation ? 'annotation' : 'speaker',
    target: { kind: isAnnotation ? 'annotation' : 'speaker', id: targetSpeakerId },
    collection: isAnnotation ? 'ui.annotationPresets' : 'ui.presets',
    overwritten,
    valid: after.errors.length === 0,
    errors: after.errors,
    warnings: dedupeWarnings(after.warnings),
  };
};

export interface ExportPresetsOptions {
  projectPath: string;
  outPath: string;
}

export const exportPresets = (options: ExportPresetsOptions) => {
  const document = readProjectDocument(options.projectPath);
  const doc = document.parsed;
  const maps = collectProjectPresetMaps(doc);
  const speakersOut: Record<string, any> = {};
  const annotationsOut: Record<string, any> = {};
  for (const [name, raw] of Object.entries(maps.speakers)) {
    const normalized = normalizePresetPayload(raw);
    if (normalized) speakersOut[name] = normalized;
  }
  for (const [name, raw] of Object.entries(maps.annotations)) {
    const normalized = normalizePresetPayload(raw);
    if (normalized) annotationsOut[name] = normalized;
  }
  // Also export built-in presets referenced by speakers (applied concrete style + metadata),
  // so apply -> export -> import round-trips without relying on ui.presets.
  if (isPlainObject(doc.speakers)) {
    for (const speaker of Object.values(doc.speakers)) {
      if (!isPlainObject(speaker) || typeof speaker.preset !== 'string' || !speaker.preset.trim()) continue;
      const builtin = getBuiltinPreset(speaker.preset.trim());
      if (!builtin) continue;
      const isAnnotation = speaker.type === 'annotation';
      if (isAnnotation) {
        if (Object.prototype.hasOwnProperty.call(annotationsOut, builtin.name)) continue;
        const style = { ...DEFAULT_ANNOTATION_STYLE, ...(builtin.annotationStyle || {}) };
        annotationsOut[builtin.name] = {
          style: cloneJson(style),
          avatar: typeof speaker.avatar === 'string' ? speaker.avatar : '',
          side: typeof speaker.side === 'string' ? speaker.side : 'center',
        };
      } else {
        if (Object.prototype.hasOwnProperty.call(speakersOut, builtin.name)) continue;
        const style = { ...DEFAULT_BUBBLE_STYLE, ...(builtin.style || {}) };
        speakersOut[builtin.name] = {
          style: cloneJson(style),
          avatar: typeof speaker.avatar === 'string' ? speaker.avatar : '',
          side: typeof speaker.side === 'string' ? speaker.side : 'left',
        };
      }
    }
  }
  const outPath = path.resolve(options.outPath);
  const output = { speakers: speakersOut, annotations: annotationsOut };
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(output, null, 2)}\n`, 'utf8');
  return {
    ok: true,
    command: 'style',
    action: 'preset.export',
    project: document.projectFilePath,
    output: outPath,
    speakers: Object.keys(speakersOut),
    annotations: Object.keys(annotationsOut),
  };
};

export interface ImportPresetsOptions {
  projectPath: string;
  presetFilePath: string;
}

export const importPresets = (options: ImportPresetsOptions) => {
  const presetPath = path.resolve(options.presetFilePath);
  let rawPresetText: string;
  try {
    rawPresetText = fs.readFileSync(presetPath, 'utf8');
  } catch (error: any) {
    throw new ProjectError(`Cannot read preset file: ${presetPath} (${error?.code || error?.message || 'read error'})`, 'PROJECT_NOT_FOUND');
  }
  let parsedPreset: any;
  try {
    parsedPreset = JSON.parse(rawPresetText.replace(/^\uFEFF/, ''));
  } catch (error: any) {
    throw new ProjectError(`Preset file is not valid JSON: ${presetPath} (${error?.message || 'parse error'})`, 'PROJECT_INVALID_JSON');
  }
  if (!isPlainObject(parsedPreset)) {
    throw styleError('STYLE_PRESET_FILE_INVALID', `Preset file must contain a JSON object: ${presetPath}`);
  }

  const rawText = readRawProjectText(options.projectPath);
  const document = readProjectDocument(options.projectPath);
  const doc = document.parsed;
  const before = validateProjectDocument(doc, document.projectDir);
  const candidate = cloneJson(doc);
  const existingUi = isPlainObject(candidate.ui) ? candidate.ui : {};
  const existingSpeakers = isPlainObject(existingUi.presets) ? { ...existingUi.presets } : {};
  const existingAnnotations = isPlainObject(existingUi.annotationPresets) ? { ...existingUi.annotationPresets } : {};
  const importedSpeakers: Record<string, any> = {};
  const importedAnnotations: Record<string, any> = {};

  const addPreset = (
    target: Record<string, any>,
    existing: Record<string, any>,
    requestedName: string,
    value: unknown,
  ) => {
    const baseName = (typeof requestedName === 'string' ? requestedName : String(requestedName ?? '')).trim() || 'Preset';
    let name = baseName;
    let counter = 2;
    while (
      Object.prototype.hasOwnProperty.call(existing, name)
      || Object.prototype.hasOwnProperty.call(target, name)
    ) {
      name = `${baseName} (${counter})`;
      counter += 1;
    }
    const normalized = normalizePresetPayload(value) || { style: {}, avatar: '', side: 'left' };
    target[name] = normalized;
  };

  const uiPresets = isPlainObject(parsedPreset.ui?.presets) && Object.keys(parsedPreset.ui.presets).length > 0
    ? parsedPreset.ui.presets
    : null;
  const uiAnnotationPresets = isPlainObject(parsedPreset.ui?.annotationPresets) && Object.keys(parsedPreset.ui.annotationPresets).length > 0
    ? parsedPreset.ui.annotationPresets
    : null;
  const annotations = isPlainObject(parsedPreset.annotations) && Object.keys(parsedPreset.annotations).length > 0
    ? parsedPreset.annotations
    : null;
  const topSpeakers = isPlainObject(parsedPreset.speakers) ? parsedPreset.speakers : null;

  if (uiPresets) {
    for (const [name, value] of Object.entries(uiPresets)) addPreset(importedSpeakers, existingSpeakers, name, value);
  }
  if (uiAnnotationPresets) {
    for (const [name, value] of Object.entries(uiAnnotationPresets)) addPreset(importedAnnotations, existingAnnotations, name, value);
  }
  if (topSpeakers) {
    for (const [key, value] of Object.entries(topSpeakers)) {
      const speaker = value as any;
      const isAnnotation = key === 'ANNOTATION' || speaker?.type === 'annotation';
      if (isAnnotation) {
        if (!uiAnnotationPresets && !annotations) {
          addPreset(importedAnnotations, existingAnnotations, speaker?.name || key, speaker);
        }
      } else if (!uiPresets) {
        addPreset(importedSpeakers, existingSpeakers, speaker?.name || key, speaker);
      }
    }
  }
  if (annotations && !uiAnnotationPresets) {
    for (const [name, value] of Object.entries(annotations)) addPreset(importedAnnotations, existingAnnotations, name, value);
  }
  const hasStructuredSource = Boolean(uiPresets || uiAnnotationPresets || topSpeakers || annotations);
  if (!hasStructuredSource) {
    for (const [name, value] of Object.entries(parsedPreset)) addPreset(importedSpeakers, existingSpeakers, name, value);
  }

  const importedNames = { speakers: Object.keys(importedSpeakers), annotations: Object.keys(importedAnnotations) };
  if (importedNames.speakers.length === 0 && importedNames.annotations.length === 0) {
    throw styleError('STYLE_PRESET_FILE_INVALID', `Preset file contains no speaker/annotation presets: ${presetPath}`);
  }
  if (!isPlainObject(candidate.ui)) candidate.ui = {};
  if (importedNames.speakers.length > 0) {
    candidate.ui.presets = { ...existingSpeakers, ...importedSpeakers };
  }
  if (importedNames.annotations.length > 0) {
    candidate.ui.annotationPresets = { ...existingAnnotations, ...importedAnnotations };
  }
  const after = validateProjectDocument(candidate, document.projectDir);
  const newErrors = findNewErrors(before.errors, after.errors);
  if (newErrors.length > 0) {
    const first = newErrors[0];
    throw styleError(first.code, `${first.path ? `${first.path}: ` : ''}${first.message}`, {
      path: first.path,
      errors: newErrors,
    });
  }
  writeProjectAtomically(document.projectFilePath, rawText, candidate);
  return {
    ok: true,
    command: 'style',
    action: 'preset.import',
    project: document.projectFilePath,
    sourceFile: presetPath,
    imported: importedNames,
    valid: after.errors.length === 0,
    errors: after.errors,
    warnings: dedupeWarnings(after.warnings),
  };
};
