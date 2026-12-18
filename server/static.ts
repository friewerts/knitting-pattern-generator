import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { brotliCompressSync, gzipSync, constants as zlib } from 'node:zlib';
import type { IncomingMessage, ServerResponse } from 'node:http';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
};

const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.webmanifest', '.svg', '.txt', '.map']);

interface CachedFile {
  body: Buffer;
  type: string;
  etag: string;
  gzip?: Buffer;
  br?: Buffer;
}

/** Liefert die gebaute App (dist/) aus; unbekannte Seitenpfade (z. B. /callback) bekommen index.html. */
export function createStaticHandler(root: string, basePath = '/') {
  const rootDir = path.resolve(root);
  // Nur gefundene Dateien zwischenspeichern (das Image ändert sich zur Laufzeit nicht)
  const cache = new Map<string, CachedFile>();

  async function load(rel: string): Promise<CachedFile | null> {
    const hit = cache.get(rel);
    if (hit) return hit;
    const file = path.join(rootDir, rel);
    let entry: CachedFile | null = null;
    if (file.startsWith(rootDir + path.sep)) {
      try {
        const st = await stat(file);
        if (st.isFile()) {
          const body = await readFile(file);
          const ext = path.extname(file).toLowerCase();
          entry = { body, type: TYPES[ext] ?? 'application/octet-stream', etag: `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"` };
          if (COMPRESSIBLE.has(ext) && body.length > 1024) {
            entry.gzip = gzipSync(body, { level: 9 });
            entry.br = brotliCompressSync(body, { params: { [zlib.BROTLI_PARAM_QUALITY]: 11 } });
          }
        }
      } catch {
        entry = null;
      }
    }
    if (entry) cache.set(rel, entry);
    return entry;
  }

  function cacheControl(rel: string): string {
    if (rel.startsWith('assets/')) return 'public, max-age=31536000, immutable';
    if (rel === 'index.html' || rel === 'sw.js' || rel.startsWith('workbox-') || rel === 'registerSW.js' || rel.endsWith('.webmanifest')) return 'no-cache';
    return 'public, max-age=3600';
  }

  return async function serve(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' }).end();
      return;
    }
    let rel = pathname.startsWith(basePath) ? pathname.slice(basePath.length) : null;
    if (rel === null) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found');
      return;
    }
    try {
      rel = decodeURIComponent(rel);
    } catch {
      res.writeHead(400).end();
      return;
    }
    rel = path.posix.normalize(rel).replace(/^(\.\.(\/|$))+/, '').replace(/^\/+/, '');
    if (rel === '' || rel === '.') rel = 'index.html';

    let file = await load(rel);
    // Seitenpfade ohne Dateiendung (z. B. /callback nach der Anmeldung) → App
    if (!file && !path.posix.extname(rel)) {
      rel = 'index.html';
      file = await load(rel);
    }
    if (!file) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found');
      return;
    }

    const headers: Record<string, string> = {
      'content-type': file.type,
      'cache-control': cacheControl(rel),
      etag: file.etag,
      vary: 'accept-encoding',
    };
    if (rel === 'index.html') {
      headers['x-frame-options'] = 'DENY';
      headers['referrer-policy'] = 'strict-origin-when-cross-origin';
    }
    if (req.headers['if-none-match'] === file.etag) {
      res.writeHead(304, headers).end();
      return;
    }
    const accept = String(req.headers['accept-encoding'] ?? '');
    let body = file.body;
    if (file.br && /\bbr\b/.test(accept)) {
      body = file.br;
      headers['content-encoding'] = 'br';
    } else if (file.gzip && /\bgzip\b/.test(accept)) {
      body = file.gzip;
      headers['content-encoding'] = 'gzip';
    }
    headers['content-length'] = String(body.length);
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : body);
  };
}
