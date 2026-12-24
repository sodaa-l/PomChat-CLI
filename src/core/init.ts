// `pomchat init`: scaffold a minimal, complete, valid `.pomchat` project.
// The template/audio helpers are shared with `pomchat from-subs`.
import fs from 'node:fs';
import path from 'node:path';
import { ProjectError } from './project.js';
import { validateProjectFile, type ValidationIssue, type ValidationSummary } from './validate.js';
import { DEFAULT_BUBBLE_STYLE, DEFAULT_CHAT_LAYOUT } from '../schema/constants.js';

export interface InitOptions {
  target?: string;
  title?: string;
  audio?: string;
  force?: boolean;
}

export interface InitResult {
  ok: true;
  command: 'init';
  project: string;
  title: string;
  created: string[];
  audio: { path: string; source: string; copied: boolean } | null;
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  summary: ValidationSummary;
  nextSteps: string[];
}

export interface InstalledAudio {
  audio: { path: string; source: string; copied: boolean };
  audioPath: string;
  /** Destination asset path when the file was copied, otherwise null. */
  createdPath: string | null;
}

export const DEFAULT_INIT_TARGET = 'pomchat-project';
export const DEFAULT_INIT_FILENAME = 'project.pomchat';

export const resolveInitTarget = (target?: string): { projectFilePath: string; projectDir: string; directoryMode: boolean } => {
  const raw = target && target.trim() ? target.trim() : DEFAULT_INIT_TARGET;
  const looksLikeFile = /\.(pomchat|json)$/i.test(raw);
  if (looksLikeFile) {
    const projectFilePath = path.resolve(raw);
    return { projectFilePath, projectDir: path.dirname(projectFilePath), directoryMode: false };
  }
  const projectDir = path.resolve(raw);
  return { projectFilePath: path.join(projectDir, DEFAULT_INIT_FILENAME), projectDir, directoryMode: true };
};

/** Minimal complete project skeleton (defaults mirrored from init/loadProject); speakers/content empty. */
export const buildProjectTemplate = (options: {
  title: string;
  audioPath?: string;
  exportRange?: { start: number; end: number };
}): Record<string, any> => ({
  projectId: 'pomchat-project',
  projectTitle: options.title,
  fps: 30,
  dimensions: { width: 1280, height: 720 },
  chatLayout: { ...DEFAULT_CHAT_LAYOUT },
  background: {
    image: '',
    blur: 0,
    brightness: 1,
    fit: 'cover',
    position: 'center',
    slides: [],
  },
  audioPath: options.audioPath ?? '',
  assPath: '',
  subtitleFormat: 'ass',
  exportRange: options.exportRange ? { ...options.exportRange } : { start: 0, end: 6 },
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
  speakers: {},
  content: [],
});

/** Refuse to overwrite an existing project file/directory unless --force was passed. */
export const assertProjectFileWritable = (projectFilePath: string, force: boolean): void => {
  if (!fs.existsSync(projectFilePath)) return;
  if (fs.statSync(projectFilePath).isDirectory()) {
    throw new ProjectError(`Cannot write project file: a directory exists at ${projectFilePath}.`, 'CLI_INVALID_OPTION');
  }
  if (!force) {
    throw new ProjectError(`Project file already exists: ${projectFilePath}. Pass --force to overwrite.`, 'CLI_TARGET_EXISTS');
  }
};

/**
 * Validate the --audio source, copy it to `<projectDir>/assets/<basename>` and return the
 * metadata used in JSON output. Same conflict rules/messages as `init`.
 */
export const installAudioAsset = (projectDir: string, audio: string | undefined, force: boolean): InstalledAudio => {
  if (audio === undefined) {
    throw new ProjectError('installAudioAsset requires an audio path.', 'CLI_INVALID_OPTION');
  }
  const source = path.resolve(audio);
  let sourceIsFile = false;
  try {
    sourceIsFile = fs.statSync(source).isFile();
  } catch {
    sourceIsFile = false;
  }
  if (!sourceIsFile) {
    throw new ProjectError(`Audio file not found: ${source}`, 'PROJECT_NOT_FOUND');
  }
  const dest = path.join(projectDir, 'assets', path.basename(source));
  const sameFile = path.resolve(dest) === source;
  let createdPath: string | null = null;
  if (!sameFile) {
    if (fs.existsSync(dest) && !force) {
      throw new ProjectError(`Audio asset already exists: ${dest}. Pass --force to overwrite.`, 'CLI_TARGET_EXISTS');
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(source, dest);
    createdPath = dest;
  }
  const audioPath = `assets/${path.basename(source)}`;
  return {
    audio: { path: audioPath, source, copied: !sameFile },
    audioPath,
    createdPath,
  };
};

const buildMinimalProject = (title: string, audioPath: string) => {
  const document = buildProjectTemplate({ title, audioPath });
  document.speakers = {
    A: {
      name: 'Speaker A',
      avatar: '',
      side: 'left',
      type: 'speaker',
      showAvatar: true,
      style: {
        ...DEFAULT_BUBBLE_STYLE,
        bgColor: '#2563eb',
        textColor: '#ffffff',
        borderRadius: 24,
        fontSize: 24,
      },
    },
    B: {
      name: 'Speaker B',
      avatar: '',
      side: 'right',
      type: 'speaker',
      showAvatar: true,
      style: {
        ...DEFAULT_BUBBLE_STYLE,
        bgColor: '#f8fafc',
        textColor: '#0f172a',
        nameColor: '#e2e8f0',
        borderRadius: 24,
        fontSize: 24,
      },
    },
  };
  document.content = [
    {
      start: 0.5,
      end: 2.8,
      speaker: 'A',
      type: 'text',
      text: 'Hello from **PomChat CLI**!',
      visible: true,
      clearBubblesBefore: false,
    },
    {
      start: 3.2,
      end: 5.5,
      speaker: 'B',
      type: 'text',
      text: 'Edit this project, then validate and render.',
      visible: true,
      clearBubblesBefore: false,
    },
  ];
  return document;
};

export const initProject = (options: InitOptions = {}): InitResult => {
  const { projectFilePath, projectDir, directoryMode } = resolveInitTarget(options.target);

  if (options.title !== undefined && options.title.trim().length === 0) {
    throw new ProjectError('--name must be a non-empty string.', 'CLI_INVALID_OPTION');
  }
  const defaultTitle = directoryMode
    ? path.basename(projectDir)
    : path.basename(projectFilePath, path.extname(projectFilePath));
  const title = options.title?.trim() || defaultTitle || 'PomChat Project';

  assertProjectFileWritable(projectFilePath, options.force === true);

  let audio: InitResult['audio'] = null;
  let audioPath = '';
  const created: string[] = [];

  if (options.audio !== undefined) {
    const installed = installAudioAsset(projectDir, options.audio, options.force === true);
    audio = installed.audio;
    audioPath = installed.audioPath;
    if (installed.createdPath) created.push(installed.createdPath);
  }

  fs.mkdirSync(projectDir, { recursive: true });
  if (fs.existsSync(projectFilePath) && fs.statSync(projectFilePath).isDirectory()) {
    throw new ProjectError(`Cannot write project file: a directory exists at ${projectFilePath}.`, 'CLI_INVALID_OPTION');
  }
  const document = buildMinimalProject(title, audioPath);
  fs.writeFileSync(projectFilePath, `${JSON.stringify(document, null, 2)}\n`, 'utf8');
  created.unshift(projectFilePath);

  const validation = validateProjectFile(projectFilePath);
  const nextSteps = [
    audio
      ? `Audio is copied to "${audioPath}". Replace it with --audio <path> (with --force) or edit "audioPath".`
      : 'No audio configured. Re-run init with --audio <path> (with --force), or set "audioPath" in the project JSON.',
    `Edit the project file (speakers, content, background, exportRange): ${projectFilePath}`,
    `Validate: node bin/pomchat.mjs validate ${projectFilePath} --json`,
    `Preview a frame: node bin/pomchat.mjs still ${projectFilePath} -o .tmp/still.png --frame 30 --json`,
    `Render: node bin/pomchat.mjs render ${projectFilePath} -o out.mp4 --json`,
  ];

  return {
    ok: true,
    command: 'init',
    project: projectFilePath,
    title,
    created,
    audio,
    valid: validation.valid,
    errors: validation.errors,
    warnings: validation.warnings,
    summary: validation.summary,
    nextSteps,
  };
};
