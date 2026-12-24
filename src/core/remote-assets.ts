import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AVATAR_PLACEHOLDER } from '../utils/avatarFallback';
import { getRemoteAssetCacheDir } from './paths.js';

const guessExtensionFromContentType = (contentType: string | null): string => {
  const type = (contentType || '').toLowerCase();
  if (type.includes('image/png')) return '.png';
  if (type.includes('image/jpeg')) return '.jpg';
  if (type.includes('image/webp')) return '.webp';
  if (type.includes('image/gif')) return '.gif';
  if (type.includes('image/svg')) return '.svg';
  return '';
};

const fetchRemoteAsset = (urlString: string, timeoutMs: number, cancel?: AbortSignal): Promise<Response> => {
  const url = new URL(urlString);
  const timeout = AbortSignal.timeout(timeoutMs);
  return fetch(urlString, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 PomChat/1.0',
      'Accept': 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
      'Referer': `${url.origin}/`,
    },
    redirect: 'follow',
    signal: cancel ? AbortSignal.any([timeout, cancel]) : timeout,
  });
};

/** Download a remote asset (speaker avatar) into the cache dir; port of upstream main.ts. */
export const cacheRemoteAssetToDisk = async (assetUrl: string, timeoutMs = 12000, cancel?: AbortSignal): Promise<string | null> => {
  if (!assetUrl || !/^https?:\/\//i.test(assetUrl)) {
    return null;
  }
  const url = new URL(assetUrl);
  const cacheDir = getRemoteAssetCacheDir();
  const hash = crypto.createHash('sha1').update(assetUrl).digest('hex');
  const urlExtension = path.extname(url.pathname || '').toLowerCase();

  const existing = fs.readdirSync(cacheDir).find((name) => name.startsWith(`${hash}.`));
  if (existing) {
    return path.join(cacheDir, existing);
  }

  const response = await fetchRemoteAsset(assetUrl, timeoutMs, cancel);
  if (!response.ok) {
    throw new Error(`Failed to cache remote asset: ${response.status} ${response.statusText}`);
  }

  const contentType = response.headers.get('content-type');
  const extension = guessExtensionFromContentType(contentType) || urlExtension || '.bin';
  const outputPath = path.join(cacheDir, `${hash}${extension}`);
  const arrayBuffer = await response.arrayBuffer();
  fs.writeFileSync(outputPath, Buffer.from(arrayBuffer));
  return outputPath;
};

/**
 * Resolve each remote speaker avatar once before rendering (upstream prepareExportAvatars).
 * Unavailable avatars fall back to the bundled SVG placeholder, matching the desktop app.
 */
export const prepareExportAvatars = async (
  speakers: Record<string, { avatar?: string }>,
  signal: AbortSignal,
  onWarning?: (message: string) => void,
): Promise<void> => {
  const downloads = new Map<string, Promise<string | null>>();
  await Promise.all(Object.values(speakers).map(async (speaker) => {
    const url = speaker.avatar?.trim();
    if (!url || !/^https?:\/\//i.test(url)) return;
    let download = downloads.get(url);
    if (!download) {
      download = cacheRemoteAssetToDisk(url, 8000, signal).catch(() => {
        if (!signal.aborted) onWarning?.('[export] Avatar unavailable, using placeholder');
        return null;
      });
      downloads.set(url, download);
    }
    speaker.avatar = (await download) ?? AVATAR_PLACEHOLDER;
  }));
};
