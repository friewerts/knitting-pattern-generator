import type { SyncApi } from './engine';
import { DEVICE_HEADER, type ChangesResponse, type ItemResponse, type PutChartRequest, type PutProgressRequest, type SyncItem } from './protocol';

/** Anmeldung ungültig oder abgelaufen (auch nach erneuertem Token). */
export class SyncAuthError extends Error {}
/** Server oder Netzwerk nicht erreichbar. */
export class SyncNetworkError extends Error {}
/** Unerwartete Antwort des Servers. */
export class SyncHttpError extends Error {
  status: number;
  constructor(status: number, code: string) {
    super(`${status} ${code}`);
    this.status = status;
  }
}

/**
 * Liefert ein Zugriffstoken für den Sync-Server. `refresh`: zwischengespeichertes Token verwerfen
 * (der Server hat es abgelehnt) und ein neues holen.
 */
export type TokenProvider = (refresh: boolean) => Promise<string>;

/** Höchstdauer einer Anfrage, damit ein hängender Abgleich nicht alles blockiert */
const REQUEST_TIMEOUT = 60_000;

export class HttpSyncApi implements SyncApi {
  private base: string;
  private token: TokenProvider;
  private deviceId: string;
  private fetchFn: typeof fetch;

  /** @param base Adresse der API, z. B. https://example.com/api/ */
  constructor(base: string, token: TokenProvider, deviceId: string, fetchFn: typeof fetch = (...args) => fetch(...args)) {
    this.base = base.endsWith('/') ? base : `${base}/`;
    this.token = token;
    this.deviceId = deviceId;
    this.fetchFn = fetchFn;
  }

  private async request<T>(method: string, path: string, body?: unknown, okStatuses: number[] = []): Promise<{ status: number; data: T }> {
    const send = async (refresh: boolean) => {
      const token = await this.token(refresh);
      try {
        return await this.fetchFn(`${this.base}${path}`, {
          method,
          cache: 'no-store',
          signal: AbortSignal.timeout(REQUEST_TIMEOUT),
          headers: {
            authorization: `Bearer ${token}`,
            [DEVICE_HEADER]: this.deviceId,
            ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
      } catch (err) {
        throw new SyncNetworkError(err instanceof Error ? err.message : String(err));
      }
    };
    let res = await send(false);
    if (res.status === 401) res = await send(true);
    if (res.status === 401) throw new SyncAuthError('unauthorized');
    let data: unknown = null;
    try {
      data = await res.json();
    } catch {
      // kein JSON (z. B. Fehlerseite eines Proxys)
    }
    if (res.ok || okStatuses.includes(res.status)) return { status: res.status, data: data as T };
    const code = data && typeof data === 'object' && 'error' in data ? String((data as { error: unknown }).error) : 'unknown';
    // Gateway-Fehler und Wartung wie „nicht erreichbar“ behandeln
    if (res.status === 502 || res.status === 503 || res.status === 504) throw new SyncNetworkError(`${res.status} ${code}`);
    throw new SyncHttpError(res.status, code);
  }

  async changes(since: number): Promise<ChangesResponse> {
    return (await this.request<ChangesResponse>('GET', `sync/changes?since=${since}`)).data;
  }

  async getChart(id: string): Promise<SyncItem | null> {
    const r = await this.request<ItemResponse>('GET', `sync/charts/${encodeURIComponent(id)}`, undefined, [404]);
    return r.status === 404 ? null : r.data.item;
  }

  async putChart(id: string, body: PutChartRequest): Promise<{ ok: boolean; item: SyncItem }> {
    const r = await this.request<ItemResponse>('PUT', `sync/charts/${encodeURIComponent(id)}`, body, [409]);
    return { ok: r.status !== 409, item: r.data.item };
  }

  async putProgress(id: string, body: PutProgressRequest): Promise<SyncItem | null> {
    const r = await this.request<ItemResponse>('PUT', `sync/charts/${encodeURIComponent(id)}/progress`, body, [404]);
    return r.status === 404 ? null : r.data.item;
  }

  async deleteChart(id: string, baseContentRev: number): Promise<{ ok: boolean; item: SyncItem | null }> {
    const r = await this.request<ItemResponse>('DELETE', `sync/charts/${encodeURIComponent(id)}?baseContentRev=${baseContentRev}`, undefined, [404, 409]);
    if (r.status === 404) return { ok: true, item: null };
    return { ok: r.status !== 409, item: r.data.item };
  }
}
