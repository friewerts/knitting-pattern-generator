import { create } from 'zustand';
import type { AuthConfig, RuntimeConfig } from './protocol';
import { Auth, hasStoredSession, isCallbackUrl, type AccountUser } from './auth';
import { HttpSyncApi, SyncAuthError, SyncNetworkError } from './api';
import { SyncEngine } from './engine';
import { getOpenChart } from './openChart';
import { getDeviceId, getStore } from '../storage/db';
import { flushPendingSaves, onLocalChange, saveDoc } from '../storage/charts';
import { toast } from '../state/app';
import { translate, useLang, type MessageKey, type Params } from '../i18n';

export type AccountStatus =
  /** Kein Login eingerichtet (z. B. reine statische Auslieferung) */
  | 'unavailable'
  | 'signed-out'
  | 'signing-in'
  | 'signed-in'
  /** Anmeldung abgelaufen: Muster bleiben lokal, Abgleich pausiert bis zur erneuten Anmeldung */
  | 'expired';

export type SyncStatus = 'idle' | 'syncing' | 'offline' | 'error';

interface AccountState {
  status: AccountStatus;
  user: AccountUser | null;
  sync: SyncStatus;
  lastSyncAt: number | null;
  /** Erhöht sich, wenn der Abgleich lokale Muster verändert hat (Übersicht neu laden) */
  revision: number;
}

export const useAccount = create<AccountState>(() => ({
  status: 'unavailable',
  user: null,
  sync: 'idle',
  lastSyncAt: null,
  revision: 0,
}));

const BASE = import.meta.env.BASE_URL;
const CONFIG_KEY = 'maschenwerk.authConfig';
const SYNC_INTERVAL = 30_000;
const LOCAL_DELAY = 1500;

const tr = (key: MessageKey, params?: Params) => translate(useLang.getState().lang, key, params);

let auth: Auth | null = null;
let engine: SyncEngine | null = null;
let detach: (() => void) | null = null;

function isAuthConfig(v: unknown): v is AuthConfig {
  const c = v as AuthConfig | null;
  return !!c && typeof c.endpoint === 'string' && typeof c.appId === 'string' && typeof c.resource === 'string' && !!c.endpoint && !!c.appId && !!c.resource;
}

/** Laufzeit-Konfiguration vom Server; offline die zuletzt bekannte. */
async function loadConfig(): Promise<AuthConfig | null> {
  try {
    const res = await fetch(`${BASE}api/config`, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    if (res.ok && res.headers.get('content-type')?.includes('json')) {
      const cfg = ((await res.json()) as RuntimeConfig).auth;
      const valid = isAuthConfig(cfg) ? cfg : null;
      localStorage.setItem(CONFIG_KEY, JSON.stringify(valid));
      return valid;
    }
    // Statische Auslieferung ohne Server (z. B. Entwicklung) → kein Login
    if (res.ok || res.status === 404) {
      localStorage.removeItem(CONFIG_KEY);
      return null;
    }
  } catch {
    // offline → zuletzt bekannte Konfiguration
  }
  try {
    const cached: unknown = JSON.parse(localStorage.getItem(CONFIG_KEY) ?? 'null');
    return isAuthConfig(cached) ? cached : null;
  } catch {
    return null;
  }
}

/** Fehler beim Holen eines Tokens einordnen: Netz weg oder Anmeldung ungültig? */
function classifyTokenError(err: unknown): Error {
  const e = err as { name?: string; cause?: unknown; code?: string };
  if (err instanceof TypeError || e?.name === 'TimeoutError' || e?.name === 'AbortError') return new SyncNetworkError(String(err));
  if (e?.name === 'LogtoRequestError') {
    const status = e.cause instanceof Response ? e.cause.status : 0;
    if (status >= 500 || status === 429 || status === 0) return new SyncNetworkError(`token ${status}`);
    return new SyncAuthError(String(e.code));
  }
  if (e?.name === 'LogtoClientError') return new SyncAuthError(String(e.code));
  return err instanceof Error ? err : new Error(String(err));
}

/** Beim Start aufrufen: Konfiguration laden, Rückkehr von der Anmeldung verarbeiten, Abgleich starten. */
export async function initAccount(): Promise<void> {
  const callback = isCallbackUrl();
  const cfg = await loadConfig();
  if (!cfg) {
    if (callback) history.replaceState(null, '', `${BASE}#/`);
    return;
  }
  auth = new Auth(cfg);
  useAccount.setState({ status: 'signed-out' });
  if (callback) {
    useAccount.setState({ status: 'signing-in' });
    let ok = false;
    try {
      await auth.handleCallback(location.href);
      ok = true;
    } catch (err) {
      console.error('Anmeldung fehlgeschlagen', err);
    }
    history.replaceState(null, '', `${BASE}#/`);
    if (!ok) {
      useAccount.setState({ status: 'signed-out' });
      toast(tr('account.signInFailed'));
      return;
    }
    await startSession(true);
    return;
  }
  if (hasStoredSession(cfg)) await startSession(false);
}

async function startSession(fresh: boolean): Promise<void> {
  if (!auth) return;
  const a = auth;
  let user: AccountUser | null = null;
  try {
    user = await a.user();
  } catch (err) {
    console.warn('Anmeldedaten nicht lesbar', err);
  }
  if (!user) {
    useAccount.setState({ status: 'signed-out', user: null });
    return;
  }
  useAccount.setState({ status: 'signed-in', user });
  const store = await getStore();
  const deviceId = await getDeviceId(store);
  const api = new HttpSyncApi(
    `${BASE}api/`,
    async (refresh) => {
      try {
        return await a.accessToken(refresh);
      } catch (err) {
        throw classifyTokenError(err);
      }
    },
    deviceId,
  );
  engine = new SyncEngine({
    store,
    api,
    save: (doc) => saveDoc(doc, { fromSync: true }),
    openChart: getOpenChart,
    conflictCopyName: (name) => tr('sync.conflictCopy', { name }),
    onChanged: () => useAccount.setState((s) => ({ revision: s.revision + 1 })),
    onConflict: (name) => toast(tr('sync.conflict', { name }), { duration: 8000 }),
    onRestored: (name) => toast(tr('sync.restored', { name }), { duration: 8000 }),
  });
  await engine.useAccount(user.id);
  if (fresh) toast(tr('account.signedIn', { name: user.name || user.email || '' }));
  attachTriggers();
  void syncNow();
}

function attachTriggers() {
  detach?.();
  let localTimer: ReturnType<typeof setTimeout> | null = null;
  const offLocal = onLocalChange(() => {
    if (localTimer) clearTimeout(localTimer);
    localTimer = setTimeout(() => void syncNow(), LOCAL_DELAY);
  });
  const onOnline = () => void syncNow();
  const onOffline = () => useAccount.setState({ sync: 'offline' });
  const onVisible = () => {
    const last = useAccount.getState().lastSyncAt ?? 0;
    if (document.visibilityState === 'visible' && Date.now() - last > 5000) void syncNow();
  };
  const interval = setInterval(() => {
    if (document.visibilityState === 'visible') void syncNow();
  }, SYNC_INTERVAL);
  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);
  document.addEventListener('visibilitychange', onVisible);
  detach = () => {
    offLocal();
    if (localTimer) clearTimeout(localTimer);
    clearInterval(interval);
    window.removeEventListener('online', onOnline);
    window.removeEventListener('offline', onOffline);
    document.removeEventListener('visibilitychange', onVisible);
    detach = null;
  };
}

/** Abgleich jetzt starten (über Tabs hinweg nacheinander). */
export async function syncNow(): Promise<void> {
  const e = engine;
  if (!e || useAccount.getState().status !== 'signed-in') return;
  if (!navigator.onLine) {
    useAccount.setState({ sync: 'offline' });
    return;
  }
  useAccount.setState({ sync: 'syncing' });
  try {
    const run = () => e.sync();
    if (navigator.locks?.request) await navigator.locks.request('maschenwerk-sync', run);
    else await run();
    useAccount.setState({ sync: 'idle', lastSyncAt: Date.now() });
  } catch (err) {
    if (err instanceof SyncNetworkError) {
      useAccount.setState({ sync: 'offline' });
    } else if (err instanceof SyncAuthError) {
      console.warn('Anmeldung abgelaufen', err);
      detach?.();
      useAccount.setState({ status: 'expired', sync: 'idle' });
      toast(tr('account.expired'), { duration: 8000 });
    } else {
      console.error('Synchronisierung fehlgeschlagen', err);
      useAccount.setState({ sync: 'error' });
    }
  }
}

export async function signIn(): Promise<void> {
  if (!auth) return;
  await flushPendingSaves();
  useAccount.setState({ status: 'signing-in' });
  try {
    await auth.signIn();
  } catch (err) {
    console.error('Anmeldung nicht möglich', err);
    useAccount.setState({ status: 'signed-out' });
    toast(tr(navigator.onLine ? 'account.signInFailed' : 'account.offline'));
  }
}

/**
 * Abmelden. `removeLocal`: Muster auch von diesem Gerät entfernen (sie bleiben im Konto).
 * Sonst bleiben sie hier und werden bei der nächsten Anmeldung mit demselben Konto weiter abgeglichen.
 */
export async function signOut(removeLocal: boolean): Promise<void> {
  if (!auth) return;
  await flushPendingSaves();
  // Letzte Änderungen noch hochladen, solange die Anmeldung gilt
  if (useAccount.getState().status === 'signed-in' && navigator.onLine) await syncNow();
  detach?.();
  engine = null;
  if (removeLocal) await (await getStore()).clearAll();
  useAccount.setState({ status: 'signed-out', user: null, sync: 'idle', lastSyncAt: null, revision: useAccount.getState().revision + 1 });
  try {
    await auth.signOut();
  } catch (err) {
    console.warn('Abmelden beim Login-Dienst fehlgeschlagen, lokal abgemeldet', err);
    await auth.forget().catch(() => undefined);
  }
}
