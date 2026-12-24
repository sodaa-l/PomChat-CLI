import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import {
  getCacheRoot,
  getRemotionCompositorCacheDir,
  isRegularFile,
  PACKAGE_ROOT,
  pruneCacheSubdirs,
} from './paths.js';

const require = createRequire(import.meta.url);

let cachedPatchedBinariesDir: string | null = null;

const binaryName = (name: 'ffmpeg' | 'ffprobe') => (process.platform === 'win32' ? `${name}.exe` : name);

const getRemotionCompositorRoots = (): string[] => {
  const roots: Array<string | null> = [];
  try {
    const rendererPkg = require.resolve('@remotion/renderer/package.json');
    roots.push(path.resolve(path.dirname(rendererPkg), '..'));
  } catch {
    // Fall through to package-root lookup.
  }
  roots.push(
    path.join(PACKAGE_ROOT, 'node_modules', '@remotion'),
    path.join(process.cwd(), 'node_modules', '@remotion'),
  );
  return [...new Set(roots.filter((entry): entry is string => Boolean(entry)))];
};

const findCompositorBinary = (name: 'ffmpeg' | 'ffprobe'): string | null => {
  const fileName = binaryName(name);
  const preferredCompositorNames = [
    `compositor-${process.platform}-${process.arch}`,
    `compositor-${process.platform}-${process.arch}-msvc`,
    `compositor-${process.platform}-${process.arch}-gnu`,
    `compositor-${process.platform}-${process.arch}-musl`,
  ];
  for (const compositorRoot of getRemotionCompositorRoots()) {
    if (!fs.existsSync(compositorRoot)) continue;
    const candidates: string[] = preferredCompositorNames.map((compositorName) => path.join(compositorRoot, compositorName, fileName));
    try {
      for (const entry of fs.readdirSync(compositorRoot)) {
        if (entry.startsWith(`compositor-${process.platform}-${process.arch}`)) {
          candidates.push(path.join(compositorRoot, entry, fileName));
        }
      }
    } catch {
      // Ignore unreadable directories.
    }
    const found = candidates.find(isRegularFile);
    if (found) return found;
  }
  return null;
};

/**
 * macOS: Remotion's compositor binaries ship with dylibs referenced by absolute build paths.
 * Upstream copies, rewrites and re-signs them into a cache dir. Windows/Linux return null.
 */
export const patchMacCompositorBinaries = (): string | null => {
  if (process.platform !== 'darwin') {
    return null;
  }
  if (cachedPatchedBinariesDir) {
    return cachedPatchedBinariesDir;
  }

  const compositorPkgName = process.arch === 'arm64'
    ? '@remotion/compositor-darwin-arm64/package.json'
    : '@remotion/compositor-darwin-x64/package.json';
  const pkgJsonPath = require.resolve(compositorPkgName);
  const sourceDir = path.dirname(pkgJsonPath);
  let compositorVersion = 'unknown';
  try {
    compositorVersion = String(JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')).version || 'unknown').replace(/[^a-zA-Z0-9._-]/g, '_');
  } catch {
    // Fall back to source-dir + binary stat hash.
  }
  const hashInput = [sourceDir, compositorVersion];
  for (const binary of ['ffmpeg', 'ffprobe', 'remotion']) {
    const binaryPath = path.join(sourceDir, binary);
    try {
      const stat = fs.statSync(binaryPath);
      hashInput.push(`${binary}:${stat.size}:${stat.mtimeMs}`);
    } catch {
      hashInput.push(`${binary}:missing`);
    }
  }
  const hash = crypto.createHash('sha1').update(hashInput.join('|')).digest('hex').slice(0, 12);
  const cacheRoot = getRemotionCompositorCacheDir();
  const dirName = `${process.arch}-${compositorVersion}-${hash}`;
  const targetDir = path.join(cacheRoot, dirName);
  const marker = path.join(targetDir, '.patched-v2');

  if (!fs.existsSync(marker)) {
    const stagingDir = path.join(cacheRoot, `${dirName}.tmp-${process.pid}-${Date.now()}`);
    try {
      fs.rmSync(stagingDir, { recursive: true, force: true });
      fs.cpSync(sourceDir, stagingDir, { recursive: true });

      const dylibs = fs.readdirSync(stagingDir).filter((name) => name.endsWith('.dylib'));
      const patchTarget = (filePath: string) => {
        dylibs.forEach((libName) => {
          execFileSync('install_name_tool', ['-change', libName, `@loader_path/${libName}`, filePath]);
        });
      };
      dylibs.forEach((libName) => {
        const dylibPath = path.join(stagingDir, libName);
        execFileSync('install_name_tool', ['-id', `@loader_path/${libName}`, dylibPath]);
        patchTarget(dylibPath);
      });
      ['ffmpeg', 'ffprobe', 'remotion'].forEach((binary) => {
        patchTarget(path.join(stagingDir, binary));
      });
      const signTarget = (filePath: string) => {
        execFileSync('codesign', ['--force', '--sign', '-', '--timestamp=none', filePath]);
      };
      dylibs.forEach((libName) => {
        signTarget(path.join(stagingDir, libName));
      });
      ['ffmpeg', 'ffprobe', 'remotion'].forEach((binary) => {
        signTarget(path.join(stagingDir, binary));
      });
      fs.writeFileSync(path.join(stagingDir, '.patched-v2'), 'ok');
      try {
        fs.renameSync(stagingDir, targetDir);
      } catch (renameError) {
        fs.rmSync(stagingDir, { recursive: true, force: true });
        if (!fs.existsSync(marker)) {
          throw renameError;
        }
      }
      pruneCacheSubdirs(cacheRoot, dirName, 2);
    } catch (error) {
      fs.rmSync(stagingDir, { recursive: true, force: true });
      throw error;
    }
  }

  cachedPatchedBinariesDir = targetDir;
  return cachedPatchedBinariesDir;
};

export type BinarySource = 'env' | 'remotion-compositor' | 'patched-compositor' | 'package-local' | 'system-path';

export interface ResolvedBinary {
  path: string;
  source: BinarySource;
}

const resolveBinary = (name: 'ffmpeg' | 'ffprobe'): ResolvedBinary => {
  const fileName = binaryName(name);

  const envValue = (name === 'ffmpeg' ? process.env.POMCHAT_FFMPEG : process.env.POMCHAT_FFPROBE)?.trim();
  if (envValue) {
    const resolvedEnv = path.resolve(envValue);
    if (!isRegularFile(resolvedEnv)) {
      throw new Error(`${name === 'ffmpeg' ? 'POMCHAT_FFMPEG' : 'POMCHAT_FFPROBE'} points to a missing file: ${resolvedEnv}`);
    }
    return { path: resolvedEnv, source: 'env' };
  }

  const patchedDir = patchMacCompositorBinaries();
  if (patchedDir) {
    const patchedPath = path.join(patchedDir, fileName);
    if (isRegularFile(patchedPath)) {
      return { path: patchedPath, source: 'patched-compositor' };
    }
  }

  const compositorBinary = findCompositorBinary(name);
  if (compositorBinary) {
    return { path: compositorBinary, source: 'remotion-compositor' };
  }

  // Manually bundled binary next to the package.
  const localCandidates = [
    path.join(PACKAGE_ROOT, fileName),
    path.join(PACKAGE_ROOT, 'bin', fileName),
    path.join(PACKAGE_ROOT, 'electron', fileName),
  ];
  for (const candidate of localCandidates) {
    if (isRegularFile(candidate)) {
      return { path: candidate, source: 'package-local' };
    }
  }

  // System-installed FFmpeg resolved to an absolute path.
  for (const directory of (process.env.PATH || '').split(path.delimiter)) {
    if (!directory) continue;
    const candidate = path.join(directory, fileName);
    if (isRegularFile(candidate)) {
      return { path: candidate, source: 'system-path' };
    }
  }

  throw new Error(`${name === 'ffmpeg' ? 'FFmpeg' : 'FFprobe'} executable not found. Install Remotion's compositor package, put it on PATH, or set POMCHAT_${name.toUpperCase()}.`);
};

export const resolveFfmpegBinary = (_binariesDirectory?: string | null): string => {
  // _binariesDirectory is accepted for signature compatibility with upstream callers;
  // Remotion derives its own binaries directory from @remotion/compositor-* packages.
  return resolveBinary('ffmpeg').path;
};

export const resolveFfprobeBinary = (binariesDirectory?: string | null): string => {
  const ffmpeg = resolveBinary('ffmpeg').path;
  const siblingPath = path.join(path.dirname(ffmpeg), binaryName('ffprobe'));
  if (isRegularFile(siblingPath)) {
    return siblingPath;
  }
  return resolveBinary('ffprobe').path;
};

export const describeBinary = (name: 'ffmpeg' | 'ffprobe'): ResolvedBinary & { version: string | null; error?: string } => {
  try {
    const resolved = name === 'ffprobe' ? (() => {
      const ffmpeg = resolveBinary('ffmpeg');
      const sibling = path.join(path.dirname(ffmpeg.path), binaryName('ffprobe'));
      if (isRegularFile(sibling)) {
        return { path: sibling, source: ffmpeg.source };
      }
      return resolveBinary('ffprobe');
    })() : resolveBinary('ffmpeg');
    let version: string | null = null;
    try {
      const output = execFileSync(resolved.path, ['-version'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        timeout: 15000,
      }).toString();
      version = output.split(/\r?\n/)[0]?.trim() || null;
    } catch {
      version = null;
    }
    return { ...resolved, version };
  } catch (error) {
    return {
      path: '',
      source: 'system-path',
      version: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
};

export const probeHasAudioStream = (inputPath: string, binariesDirectory?: string | null): boolean => {
  try {
    const output = execFileSync(resolveFfprobeBinary(binariesDirectory), [
      '-v', 'error',
      '-select_streams', 'a:0',
      '-show_entries', 'stream=index',
      '-of', 'csv=p=0',
      inputPath,
    ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
    return output.length > 0;
  } catch {
    return false;
  }
};

export interface OutputMediaStream {
  index: number;
  codecType: string | null;
  codecName: string | null;
  pixelFormat: string | null;
  encoder: string | null;
  alphaMode: string | null;
}

export interface OutputMediaInfo {
  durationSeconds: number | null;
  streams: OutputMediaStream[];
}

export const probeOutputMedia = (outputPath: string, binariesDirectory?: string | null): OutputMediaInfo | null => {
  if (!outputPath || !isRegularFile(outputPath)) {
    return null;
  }
  try {
    const raw = execFileSync(resolveFfprobeBinary(binariesDirectory), [
      '-v', 'error',
      '-show_entries', 'stream=index,codec_type,codec_name,pix_fmt:stream_tags=encoder,alpha_mode:format=duration',
      '-of', 'json',
      outputPath,
    ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
    const parsed = JSON.parse(raw);
    const streams: OutputMediaStream[] = Array.isArray(parsed?.streams)
      ? parsed.streams.map((stream: any) => {
          const tags = stream.tags || {};
          return {
            index: stream.index,
            codecType: stream.codec_type || null,
            codecName: stream.codec_name || null,
            pixelFormat: stream.pix_fmt || null,
            encoder: tags.encoder || tags.ENCODER || null,
            alphaMode: tags.alpha_mode || tags.ALPHA_MODE || null,
          };
        })
      : [];
    const duration = Number(parsed?.format?.duration);
    return {
      durationSeconds: Number.isFinite(duration) ? duration : null,
      streams,
    };
  } catch {
    return null;
  }
};

export const getFfmpegProbeJson = (ffprobePath: string, inputPath: string): any => {
  try {
    const raw = execFileSync(ffprobePath, [
      '-v', 'error',
      '-show_entries', 'stream=index,codec_type,codec_name,width,height,pix_fmt,r_frame_rate,avg_frame_rate,nb_frames,duration:format=duration,size,bit_rate:format_tags=encoder',
      '-of', 'json',
      inputPath,
    ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 }).toString();
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

export const getCacheRootForDiagnostics = () => getCacheRoot();
