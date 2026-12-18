import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ChangesResponse, PutChartRequest, PutProgressRequest, RuntimeConfig, SyncChartPayload } from '../src/sync/protocol.ts';
import { DEVICE_HEADER } from '../src/sync/protocol.ts';
import { AuthError, AuthUnavailableError, type Verifier } from './auth.ts';
import type { SyncDb } from './db.ts';
import { createStaticHandler } from './static.ts';

export interface Limits {
  /** Höchstgröße eines Musters (JSON, Bytes) */
  maxChartBytes: number;
  /** Höchstzahl Muster je Konto */
  maxCharts: number;
  /** Speicherplatz je Konto (Bytes) */
  maxTotalBytes: number;
}

export const DEFAULT_LIMITS: Limits = {
  maxChartBytes: 4 * 1024 * 1024,
  maxCharts: 2000,
  maxTotalBytes: 500 * 1024 * 1024,
};

export interface AppOptions {
  db: SyncDb;
  /** null: Synchronisierung nicht eingerichtet */
  verify: Verifier | null;
  config: RuntimeConfig;
  /** Verzeichnis der gebauten App; null = nur API */
  staticDir?: string | null;
  /** Pfad, unter dem die App liegt (wie BASE_PATH beim Bauen), Standard '/' */
  basePath?: string;
  limits?: Partial<Limits>;
}

class HttpError extends Error {
  status: number;
  code: string;
  extra: Record<string, unknown>;
  constructor(status: number, code: string, extra: Record<string, unknown> = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_SIZE = 500;

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': String(Buffer.byteLength(data)),
    ...headers,
  });
  res.end(data);
}

async function readJson(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared > maxBytes) throw new HttpError(413, 'too_large');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > maxBytes) throw new HttpError(413, 'too_large');
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'invalid_json');
  }
}

const isInt = (v: unknown, min: number, max = Number.MAX_SAFE_INTEGER): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 8.64e15;

function validateChart(id: string, chart: unknown): SyncChartPayload {
  const c = chart as Partial<SyncChartPayload> | null;
  if (!c || typeof c !== 'object' || Array.isArray(c)) throw new HttpError(400, 'invalid_chart');
  if (c.format !== 'maschenwerk-chart' || c.id !== id) throw new HttpError(400, 'invalid_chart');
  if (!isInt(c.width, 1, MAX_SIZE) || !isInt(c.height, 1, MAX_SIZE)) throw new HttpError(400, 'invalid_chart');
  if (typeof c.name !== 'string' || !isTime(c.updatedAt)) throw new HttpError(400, 'invalid_chart');
  if (typeof c.colors !== 'string' || typeof c.symbols !== 'string' || !Array.isArray(c.palette)) throw new HttpError(400, 'invalid_chart');
  return c as SyncChartPayload;
}

export function createApp(opts: AppOptions) {
  const limits: Limits = { ...DEFAULT_LIMITS, ...opts.limits };
  const basePath = (opts.basePath ?? '/').replace(/\/?$/, '/');
  const apiPrefix = `${basePath}api/`;
  const serveStatic = opts.staticDir ? createStaticHandler(opts.staticDir, basePath) : null;
  const { db } = opts;

  async function user(req: IncomingMessage): Promise<string> {
    if (!opts.verify) throw new HttpError(404, 'sync_disabled');
    try {
      return await opts.verify(req.headers.authorization);
    } catch (err) {
      if (err instanceof AuthUnavailableError) throw new HttpError(503, 'auth_unavailable');
      if (err instanceof AuthError) throw new HttpError(401, err.message);
      throw err;
    }
  }

  function device(req: IncomingMessage): string | null {
    const d = req.headers[DEVICE_HEADER];
    return typeof d === 'string' && ID_RE.test(d) ? d : null;
  }

  async function handleApi(req: IncomingMessage, res: ServerResponse, route: string, url: URL): Promise<void> {
    const method = req.method ?? 'GET';

    if (route === 'health') {
      sendJson(res, 200, { ok: true });
      return;
    }
    if (route === 'config' && method === 'GET') {
      sendJson(res, 200, opts.config);
      return;
    }

    if (route === 'sync/changes' && method === 'GET') {
      const userId = await user(req);
      const since = Number(url.searchParams.get('since') ?? 0);
      if (!isInt(since, 0)) throw new HttpError(400, 'invalid_since');
      const result: ChangesResponse = db.changes(userId, since, device(req), 200, 8 * 1024 * 1024);
      sendJson(res, 200, result);
      return;
    }

    const m = route.match(/^sync\/charts\/([^/]+)(\/progress)?$/);
    if (m) {
      const id = m[1];
      if (!ID_RE.test(id)) throw new HttpError(400, 'invalid_id');
      const userId = await user(req);

      if (m[2]) {
        if (method !== 'PUT') throw new HttpError(405, 'method_not_allowed');
        const body = (await readJson(req, 4096)) as Partial<PutProgressRequest>;
        if (!isInt(body?.progressRow, 0, MAX_SIZE + 1) || !isTime(body.progressAt)) throw new HttpError(400, 'invalid_progress');
        const r = db.putProgress(userId, id, body.progressRow, body.progressAt);
        if (!r.ok) throw new HttpError(404, 'not_found');
        sendJson(res, 200, { item: r.item });
        return;
      }

      if (method === 'GET') {
        const item = db.get(userId, id);
        if (!item) throw new HttpError(404, 'not_found');
        sendJson(res, 200, { item });
        return;
      }

      if (method === 'PUT') {
        const body = (await readJson(req, limits.maxChartBytes + 4096)) as Partial<PutChartRequest>;
        if (!body || typeof body !== 'object' || !isInt(body.baseContentRev, 0)) throw new HttpError(400, 'invalid_request');
        const chart = validateChart(id, body.chart);
        const progressRow = isInt(body.progressRow, 0, chart.height + 1) ? body.progressRow : 0;
        const progressAt = isTime(body.progressAt) ? body.progressAt : 0;
        const data = JSON.stringify(chart);
        if (Buffer.byteLength(data) > limits.maxChartBytes) throw new HttpError(413, 'too_large');
        const usage = db.usage(userId);
        const previous = db.sizeOf(userId, id);
        if (previous === 0 && usage.charts >= limits.maxCharts) throw new HttpError(507, 'quota_charts');
        if (usage.bytes - previous + data.length > limits.maxTotalBytes) throw new HttpError(507, 'quota_bytes');
        const r = db.putChart(userId, id, { baseContentRev: body.baseContentRev, data, updatedAt: chart.updatedAt, progressRow, progressAt, device: device(req) });
        if (!r.ok) {
          if (r.reason === 'conflict') throw new HttpError(409, 'conflict', { item: r.item });
          throw new HttpError(404, 'not_found');
        }
        sendJson(res, 200, { item: r.item });
        return;
      }

      if (method === 'DELETE') {
        const base = Number(url.searchParams.get('baseContentRev'));
        if (!isInt(base, 0)) throw new HttpError(400, 'invalid_request');
        const r = db.deleteChart(userId, id, base);
        if (!r.ok) {
          if (r.reason === 'conflict') throw new HttpError(409, 'conflict', { item: r.item });
          throw new HttpError(404, 'not_found');
        }
        sendJson(res, 200, { item: r.item });
        return;
      }
      throw new HttpError(405, 'method_not_allowed');
    }

    throw new HttpError(404, 'not_found');
  }

  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      res.writeHead(400).end();
      return;
    }
    try {
      if (url.pathname.startsWith(apiPrefix)) {
        await handleApi(req, res, url.pathname.slice(apiPrefix.length), url);
        return;
      }
      if (serveStatic) {
        await serveStatic(req, res, url.pathname);
        return;
      }
      throw new HttpError(404, 'not_found');
    } catch (err) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (err instanceof HttpError) {
        const headers: Record<string, string> = err.status === 401 ? { 'www-authenticate': 'Bearer' } : {};
        // Zu große Anfragen nicht weiter einlesen
        if (err.status === 413) headers.connection = 'close';
        sendJson(res, err.status, { error: err.code, ...err.extra }, headers);
        // Restlichen Anfragekörper verwerfen, damit die Verbindung sauber endet
        if (!req.readableEnded && err.status !== 413) req.resume();
        return;
      }
      console.error('Unerwarteter Fehler', req.method, url.pathname, err);
      sendJson(res, 500, { error: 'internal' });
    }
  };
}
