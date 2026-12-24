import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describeBinary } from './binaries.js';
import { getCacheRoot, isRegularFile, PACKAGE_ROOT, readPackageVersion } from './paths.js';

const require = createRequire(import.meta.url);

const readDependencyVersion = (packageName: string): string | null => {
  try {
    const pkgPath = require.resolve(`${packageName}/package.json`);
    const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    return typeof parsed.version === 'string' ? parsed.version : null;
  } catch {
    return null;
  }
};

const getRemotionPlatform = (): string => {
  if (process.platform === 'win32') return 'win64';
  if (process.platform === 'darwin') return process.arch === 'arm64' ? 'mac-arm64' : 'mac-x64';
  return process.arch === 'arm64' ? 'linux-arm64' : 'linux64';
};

const managedExecutableSubpath = (platform: string): string => {
  const folder = `chrome-headless-shell-${platform}`;
  const executable = process.platform === 'win32' ? 'chrome-headless-shell.exe' : 'chrome-headless-shell';
  return path.join(folder, executable);
};

export interface BrowserInfo {
  mode: 'env' | 'managed';
  installed: boolean;
  path: string | null;
  version: string | null;
  downloadsDir: string;
  source: 'POMCHAT_BROWSER_EXECUTABLE' | 'remotion-ensure-browser';
}

export const inspectBrowser = (): BrowserInfo => {
  const downloadsDir = path.join(PACKAGE_ROOT, 'node_modules', '.remotion');
  const envExecutable = process.env.POMCHAT_BROWSER_EXECUTABLE?.trim();
  if (envExecutable) {
    const resolved = path.resolve(envExecutable);
    return {
      mode: 'env',
      installed: isRegularFile(resolved),
      path: resolved,
      version: null,
      downloadsDir,
      source: 'POMCHAT_BROWSER_EXECUTABLE',
    };
  }

  const platform = getRemotionPlatform();
  const modeDir = path.join(downloadsDir, 'chrome-headless-shell');
  try {
    if (fs.existsSync(modeDir)) {
      const versions = fs.readdirSync(modeDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => {
          const versionFolder = path.join(modeDir, entry.name);
          const executable = path.join(versionFolder, platform, managedExecutableSubpath(platform));
          let mtimeMs = 0;
          try { mtimeMs = fs.statSync(versionFolder).mtimeMs; } catch { /* ignore */ }
          return { version: entry.name, executable, mtimeMs };
        })
        .filter((entry) => isRegularFile(entry.executable))
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
      if (versions.length > 0) {
        return {
          mode: 'managed',
          installed: true,
          path: versions[0].executable,
          version: versions[0].version,
          downloadsDir,
          source: 'remotion-ensure-browser',
        };
      }
    }
  } catch {
    // Fall through to "not installed".
  }

  return {
    mode: 'managed',
    installed: false,
    path: null,
    version: null,
    downloadsDir,
    source: 'remotion-ensure-browser',
  };
};

/**
 * Download the Remotion-managed Chrome Headless Shell in a child process whose cwd is the
 * package root, so it lands in <package>/node_modules/.remotion. Returns an error string
 * instead of throwing so doctor can report it.
 */
export const ensureManagedBrowser = (quiet = false): string | null => {
  const script = [
    "import { ensureBrowser } from '@remotion/renderer';",
    'const status = await ensureBrowser({',
    "  logLevel: 'error',",
    '  onBrowserDownload: () => ({',
    '    version: null,',
    '    onProgress: (p) => {',
    "      if (p.percent === 1) process.stderr.write('Chrome Headless Shell download complete\\n');",
    '    },',
    '  }),',
    '});',
    'console.log(JSON.stringify(status));',
  ].join('\n');
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: PACKAGE_ROOT,
    encoding: 'utf8',
    timeout: 15 * 60 * 1000,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (!quiet && result.stderr?.trim()) {
    process.stderr.write(`${result.stderr.trim()}\n`);
  }
  if (result.error) {
    return result.error.message;
  }
  if (result.status !== 0) {
    return (result.stderr || result.stdout || `ensureBrowser exited with code ${result.status}`).trim().slice(-2000);
  }
  return null;
};

export const runDoctor = (options: { ensureBrowser?: boolean } = {}) => {
  const warnings: string[] = [];
  let ensureError: string | null = null;

  if (options.ensureBrowser) {
    ensureError = ensureManagedBrowser(false);
    if (ensureError) {
      warnings.push(`Failed to ensure Chrome Headless Shell: ${ensureError}`);
    }
  }

  const ffmpeg = describeBinary('ffmpeg');
  const ffprobe = describeBinary('ffprobe');
  const browser = inspectBrowser();
  if (!browser.installed && !ensureError) {
    warnings.push('Chrome Headless Shell is not downloaded yet. The first render downloads it via Remotion (ensureBrowser), or run `pomchat doctor --ensure-browser` first.');
  }
  if (ffmpeg.error) warnings.push(`ffmpeg unavailable: ${ffmpeg.error}`);
  if (ffprobe.error) warnings.push(`ffprobe unavailable: ${ffprobe.error}`);

  const ok = !ffmpeg.error && !ffprobe.error && !(options.ensureBrowser && ensureError);
  return {
    ok,
    pomchatCli: readPackageVersion(),
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    packageRoot: PACKAGE_ROOT,
    cacheDir: getCacheRoot(),
    remotion: readDependencyVersion('remotion'),
    react: readDependencyVersion('react'),
    binaries: { ffmpeg, ffprobe },
    browser,
    warnings,
  };
};
