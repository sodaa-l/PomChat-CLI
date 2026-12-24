import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface LocalMediaServer {
  close: () => Promise<void>;
  urlForPath: (filePath: string) => string;
}

const getContentType = (filePath: string): string => {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.mp3': return 'audio/mpeg';
    case '.aac':
    case '.adts': return 'audio/aac';
    case '.m4a': return 'audio/mp4';
    case '.wav': return 'audio/wav';
    case '.flac': return 'audio/flac';
    case '.ogg': return 'audio/ogg';
    case '.opus': return 'audio/opus';
    case '.mp4': return 'video/mp4';
    case '.webm': return 'video/webm';
    case '.mov': return 'video/quicktime';
    case '.mkv': return 'video/x-matroska';
    case '.png': return 'image/png';
    case '.jpg':
    case '.jpeg': return 'image/jpeg';
    case '.webp': return 'image/webp';
    case '.gif': return 'image/gif';
    case '.svg': return 'image/svg+xml';
    case '.ttf': return 'font/ttf';
    case '.otf': return 'font/otf';
    case '.woff': return 'font/woff';
    case '.woff2': return 'font/woff2';
    case '.json': return 'application/json';
    case '.bin': return 'application/octet-stream';
    default: return 'application/octet-stream';
  }
};

/** Upstream worker's Vite `/@fs/` URL support, kept so exported configs that used Vite URLs still resolve. */
export const resolveAppFilePath = (filePath: string | undefined | null): string => {
  if (!filePath) {
    return filePath as unknown as string;
  }
  const normalized = filePath.replace(/\\/g, '/');
  if (normalized.startsWith('/@fs/')) {
    const fsPath = normalized.slice('/@fs'.length);
    try {
      return decodeURIComponent(fsPath);
    } catch {
      return fsPath;
    }
  }
  return filePath;
};

/** Resolve a config media value to a local absolute file path, or null for remote/data URLs. */
export const resolveLocalMediaPath = (value: string | undefined | null): string | null => {
  if (!value) return null;
  if (/^file:/i.test(value)) {
    try {
      return fileURLToPath(value);
    } catch {
      return null;
    }
  }
  if (/^(https?:|data:)/i.test(value)) {
    return null;
  }
  const resolved = resolveAppFilePath(value);
  return path.isAbsolute(resolved) ? resolved : null;
};

export const toMediaUrl = (value: string | undefined | null, mediaServer: LocalMediaServer): string => {
  if (!value) {
    return '';
  }
  if (/^file:/i.test(value)) {
    try {
      return mediaServer.urlForPath(fileURLToPath(value));
    } catch {
      return value;
    }
  }
  if (/^(https?:|data:)/i.test(value)) {
    return value;
  }
  const resolved = resolveAppFilePath(value);
  if (path.isAbsolute(resolved)) {
    return mediaServer.urlForPath(resolved);
  }
  return resolved;
};

export const createLocalMediaServer = async (): Promise<LocalMediaServer> => {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': '*',
        'Cross-Origin-Resource-Policy': 'cross-origin',
      });
      res.end();
      return;
    }

    if (url.pathname !== '/media') {
      res.writeHead(404);
      res.end('Not found');
      return;
    }

    const requestedPath = url.searchParams.get('path');
    if (!requestedPath) {
      res.writeHead(400);
      res.end('Missing path');
      return;
    }

    const resolvedPath = resolveAppFilePath(requestedPath);
    const stream = fs.createReadStream(resolvedPath);
    stream.on('open', () => {
      res.writeHead(200, {
        'Content-Type': getContentType(resolvedPath),
        'Cache-Control': 'no-cache',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': '*',
        'Cross-Origin-Resource-Policy': 'cross-origin',
      });
    });
    stream.on('error', () => {
      res.writeHead(404);
      res.end('Not found');
    });
    stream.pipe(res);
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Could not start local media server');
  }

  return {
    close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
    urlForPath: (filePath: string) => `http://127.0.0.1:${address.port}/media?path=${encodeURIComponent(filePath)}`,
  };
};
