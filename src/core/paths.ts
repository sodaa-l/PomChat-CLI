import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));

/**
 * Repository / package root that contains package.json, src/remotion and node_modules.
 * When bundled, this module lives in <root>/dist/*.js; when type-checked it lives in
 * <root>/src/core/paths.ts. Both resolve to the package root.
 */
const isPackageRoot = (candidate: string): boolean => {
  try {
    return fs.existsSync(path.join(candidate, 'package.json'))
      && fs.existsSync(path.join(candidate, 'src', 'remotion', 'Root.tsx'));
  } catch {
    return false;
  }
};

const findPackageRoot = (): string => {
  const fromEnv = process.env.POMCHAT_ROOT?.trim();
  if (fromEnv && isPackageRoot(path.resolve(fromEnv))) {
    return path.resolve(fromEnv);
  }
  // Bundled output lives in <root>/dist/*.js; source lives in <root>/src/core/paths.ts.
  // Walk up from this module and the caller cwd so bundles built to other locations
  // (tests, embedders) still resolve the package that owns src/remotion.
  for (const start of [moduleDir, process.cwd()]) {
    let dir = path.resolve(start);
    for (let depth = 0; depth < 8; depth += 1) {
      if (isPackageRoot(dir)) {
        return dir;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return path.resolve(moduleDir, '..');
};

export const PACKAGE_ROOT = findPackageRoot();

export const REMOTION_ENTRY_POINT = path.join(PACKAGE_ROOT, 'src', 'remotion', 'Root.tsx');
export const SNAPSHOT_ENTRY_POINT = path.join(PACKAGE_ROOT, 'src', 'snapshot', 'Root.tsx');

export const readPackageVersion = (): string => {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'));
    return typeof parsed.version === 'string' ? parsed.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
};

/**
 * Root for regenerable render caches (Remotion bundle cache, avatar/background transcodes,
 * remote asset cache). Override with POMCHAT_CACHE_DIR (used by tests / CI).
 */
export const getCacheRoot = (): string => {
  const override = process.env.POMCHAT_CACHE_DIR?.trim();
  if (override) {
    return path.resolve(override);
  }
  return path.join(os.homedir(), '.config', 'pomchat-cli', 'cache');
};

export const getCacheSubdir = (name: string): string => {
  const dir = path.join(getCacheRoot(), name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

export const getRemotionBundleCacheDir = () => getCacheSubdir('remotion-bundles');
export const getAvatarGifTranscodeDir = () => getCacheSubdir('avatar-gif-transcodes');
export const getBackgroundVideoTranscodeDir = () => getCacheSubdir('background-video-transcodes');
export const getRemoteAssetCacheDir = () => getCacheSubdir('remote-assets');
export const getRemotionCompositorCacheDir = () => getCacheSubdir('remotion-compositor-bin');

export const getWorkerPath = (): string => {
  const candidates = [
    path.join(moduleDir, 'worker.js'),
    path.join(PACKAGE_ROOT, 'dist', 'worker.js'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(`Export worker not found. Run "npm run build" first. Tried: ${candidates.join(', ')}`);
};

export const pruneCacheSubdirs = (parentDir: string, keepName: string, maxKeep = 2) => {
  try {
    const now = Date.now();
    const entries = fs.readdirSync(parentDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name !== keepName)
      .map((entry) => {
        const fullPath = path.join(parentDir, entry.name);
        let mtimeMs = 0;
        try { mtimeMs = fs.statSync(fullPath).mtimeMs; } catch { /* ignore */ }
        return { name: entry.name, fullPath, mtimeMs, isTemp: entry.name.includes('.tmp-') };
      });
    for (const entry of entries) {
      if (entry.isTemp && now - entry.mtimeMs > 10 * 60 * 1000) {
        fs.rmSync(entry.fullPath, { recursive: true, force: true });
      }
    }
    const stableEntries = entries
      .filter((entry) => !entry.isTemp)
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const entry of stableEntries.slice(Math.max(0, maxKeep - 1))) {
      fs.rmSync(entry.fullPath, { recursive: true, force: true });
    }
  } catch {
    // Cache pruning is best-effort only.
  }
};

export const isRegularFile = (filePath: string | null | undefined): boolean => {
  try {
    return Boolean(filePath) && fs.statSync(filePath as string).isFile();
  } catch {
    return false;
  }
};

/** Mirror of upstream main.ts replaceExportOutput (Windows rename cannot overwrite atomically). */
export const replaceExportOutput = (sourcePath: string, outputPath: string) => {
  if (path.resolve(sourcePath) === path.resolve(outputPath)) {
    return;
  }

  if (process.platform !== 'win32' || !fs.existsSync(outputPath)) {
    fs.renameSync(sourcePath, outputPath);
    return;
  }

  const backupPath = `${outputPath}.pomchat-previous-${process.pid}-${Date.now()}`;
  fs.renameSync(outputPath, backupPath);
  try {
    fs.renameSync(sourcePath, outputPath);
    fs.rmSync(backupPath, { force: true });
  } catch (error) {
    try {
      if (fs.existsSync(outputPath)) fs.rmSync(outputPath, { force: true });
      if (fs.existsSync(backupPath)) fs.renameSync(backupPath, outputPath);
    } catch {
      // Preserve the original error; the failed replacement is reported to the caller.
    }
    throw error;
  }
};
