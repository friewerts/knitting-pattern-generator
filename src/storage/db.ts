import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { ChartDoc, ChartMeta } from '../model/types';
import { newId } from '../model/doc';
import { cloneGrid } from '../model/grid';

/** Synchronisierungsstand eines Musters (nur relevant, wenn mit einem Konto synchronisiert wird). */
export interface SyncMeta {
  id: string;
  /** contentRev des Servers, auf der der lokale Inhalt beruht (0 = noch nie hochgeladen) */
  contentRev: number;
  /** updatedAt des zuletzt abgeglichenen Inhalts; weicht der lokale Wert ab, muss hochgeladen werden */
  syncedUpdatedAt: number | null;
  /** progressAt des zuletzt abgeglichenen Strickfortschritts */
  syncedProgressAt: number;
  /** lokal gelöscht, Löschung noch nicht beim Server angekommen */
  deleted?: boolean;
  /** Server hat neueren Inhalt, der noch nicht übernommen werden konnte (z. B. weil der Editor offen war) */
  stale?: boolean;
}

interface KnitDB extends DBSchema {
  charts: { key: string; value: ChartDoc };
  meta: { key: string; value: ChartMeta; indexes: { 'by-updated': number } };
  syncCharts: { key: string; value: SyncMeta };
  syncState: { key: string; value: unknown };
}

export interface ChartStore {
  list(): Promise<ChartMeta[]>;
  get(id: string): Promise<ChartDoc | undefined>;
  getAll(): Promise<ChartDoc[]>;
  save(doc: ChartDoc, thumbnail: string): Promise<void>;
  /**
   * Löscht ein Muster. Ist es bereits mit dem Konto synchronisiert, bleibt ein Vermerk, damit die Löschung
   * beim nächsten Abgleich auch auf dem Server ankommt. `fromSync`: Löschung kommt vom Server, kein Vermerk.
   */
  remove(id: string, opts?: { fromSync?: boolean }): Promise<void>;
  /** Löscht alle Muster und Synchronisierungsdaten auf diesem Gerät. */
  clearAll(): Promise<void>;

  getSyncMeta(id: string): Promise<SyncMeta | undefined>;
  allSyncMeta(): Promise<SyncMeta[]>;
  putSyncMeta(meta: SyncMeta): Promise<void>;
  deleteSyncMeta(id: string): Promise<void>;
  getSyncState<T>(key: string): Promise<T | undefined>;
  setSyncState(key: string, value: unknown): Promise<void>;
  /** Vergisst den Synchronisierungsstand (z. B. bei Anmeldung mit einem anderen Konto). Muster bleiben. */
  resetSync(): Promise<void>;

  /** true, wenn dauerhaft gespeichert wird (IndexedDB verfügbar) */
  readonly persistent: boolean;
}

export function metaFor(doc: ChartDoc, thumbnail: string): ChartMeta {
  return {
    id: doc.id,
    name: doc.name,
    width: doc.grid.width,
    height: doc.grid.height,
    colorCount: doc.grid.palette.length,
    createdAt: doc.createdAt,
    // Zuletzt bearbeitet oder gestrickt
    updatedAt: Math.max(doc.updatedAt, doc.progressAt ?? 0),
    contentAt: doc.updatedAt,
    progressAt: doc.progressAt ?? 0,
    thumbnail,
  };
}

/** Synchronisierungsvermerk nach lokalem Löschen, oder undefined, wenn keiner nötig ist. */
function tombstoneFor(meta: SyncMeta | undefined): SyncMeta | undefined {
  if (!meta || meta.contentRev === 0) return undefined;
  return { ...meta, deleted: true, stale: false, syncedUpdatedAt: null };
}

/** Wird ein lokal gelöschtes Muster wiederhergestellt, muss es erneut hochgeladen werden. */
function revived(meta: SyncMeta | undefined): SyncMeta | undefined {
  return meta?.deleted ? { ...meta, deleted: false, syncedUpdatedAt: null } : undefined;
}

const DEVICE_KEY = 'deviceId';

class IdbStore implements ChartStore {
  readonly persistent = true;
  constructor(private db: IDBPDatabase<KnitDB>) {}

  async list(): Promise<ChartMeta[]> {
    const all = await this.db.getAllFromIndex('meta', 'by-updated');
    return all.reverse();
  }

  get(id: string): Promise<ChartDoc | undefined> {
    return this.db.get('charts', id);
  }

  getAll(): Promise<ChartDoc[]> {
    return this.db.getAll('charts');
  }

  async save(doc: ChartDoc, thumbnail: string): Promise<void> {
    const tx = this.db.transaction(['charts', 'meta', 'syncCharts'], 'readwrite');
    const sync = tx.objectStore('syncCharts');
    const writes: Promise<unknown>[] = [tx.objectStore('charts').put(doc), tx.objectStore('meta').put(metaFor(doc, thumbnail))];
    const back = revived(await sync.get(doc.id));
    if (back) writes.push(sync.put(back));
    await Promise.all([...writes, tx.done]);
  }

  async remove(id: string, opts: { fromSync?: boolean } = {}): Promise<void> {
    const tx = this.db.transaction(['charts', 'meta', 'syncCharts'], 'readwrite');
    const sync = tx.objectStore('syncCharts');
    const writes: Promise<unknown>[] = [tx.objectStore('charts').delete(id), tx.objectStore('meta').delete(id)];
    const tomb = opts.fromSync ? undefined : tombstoneFor(await sync.get(id));
    writes.push(tomb ? sync.put(tomb) : sync.delete(id));
    await Promise.all([...writes, tx.done]);
  }

  async clearAll(): Promise<void> {
    const tx = this.db.transaction(['charts', 'meta', 'syncCharts', 'syncState'], 'readwrite');
    const state = tx.objectStore('syncState');
    const device = await state.get(DEVICE_KEY);
    await Promise.all([tx.objectStore('charts').clear(), tx.objectStore('meta').clear(), tx.objectStore('syncCharts').clear(), state.clear()]);
    if (device) await state.put(device, DEVICE_KEY);
    await tx.done;
  }

  getSyncMeta(id: string) {
    return this.db.get('syncCharts', id);
  }
  allSyncMeta() {
    return this.db.getAll('syncCharts');
  }
  async putSyncMeta(meta: SyncMeta) {
    await this.db.put('syncCharts', meta);
  }
  deleteSyncMeta(id: string) {
    return this.db.delete('syncCharts', id);
  }
  async getSyncState<T>(key: string): Promise<T | undefined> {
    return (await this.db.get('syncState', key)) as T | undefined;
  }
  async setSyncState(key: string, value: unknown) {
    await this.db.put('syncState', value, key);
  }
  async resetSync() {
    const tx = this.db.transaction(['syncCharts', 'syncState'], 'readwrite');
    const state = tx.objectStore('syncState');
    const device = await state.get(DEVICE_KEY);
    await Promise.all([tx.objectStore('syncCharts').clear(), state.clear()]);
    if (device) await state.put(device, DEVICE_KEY);
    await tx.done;
  }
}

/** Fallback, falls IndexedDB nicht verfügbar ist (z. B. in manchen privaten Fenstern). */
export class MemoryStore implements ChartStore {
  readonly persistent = false;
  private charts = new Map<string, ChartDoc>();
  private metas = new Map<string, ChartMeta>();
  private sync = new Map<string, SyncMeta>();
  private state = new Map<string, unknown>();

  async list(): Promise<ChartMeta[]> {
    return [...this.metas.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  }
  async get(id: string): Promise<ChartDoc | undefined> {
    const d = this.charts.get(id);
    return d ? { ...d, grid: cloneGrid(d.grid) } : undefined;
  }
  async getAll(): Promise<ChartDoc[]> {
    return [...this.charts.values()];
  }
  async save(doc: ChartDoc, thumbnail: string): Promise<void> {
    this.charts.set(doc.id, { ...doc, grid: cloneGrid(doc.grid), settings: { ...doc.settings } });
    this.metas.set(doc.id, metaFor(doc, thumbnail));
    const back = revived(this.sync.get(doc.id));
    if (back) this.sync.set(doc.id, back);
  }
  async remove(id: string, opts: { fromSync?: boolean } = {}): Promise<void> {
    this.charts.delete(id);
    this.metas.delete(id);
    const tomb = opts.fromSync ? undefined : tombstoneFor(this.sync.get(id));
    if (tomb) this.sync.set(id, tomb);
    else this.sync.delete(id);
  }
  async clearAll(): Promise<void> {
    const device = this.state.get(DEVICE_KEY);
    this.charts.clear();
    this.metas.clear();
    this.sync.clear();
    this.state.clear();
    if (device) this.state.set(DEVICE_KEY, device);
  }
  async getSyncMeta(id: string) {
    const m = this.sync.get(id);
    return m ? { ...m } : undefined;
  }
  async allSyncMeta() {
    return [...this.sync.values()].map((m) => ({ ...m }));
  }
  async putSyncMeta(meta: SyncMeta) {
    this.sync.set(meta.id, { ...meta });
  }
  async deleteSyncMeta(id: string) {
    this.sync.delete(id);
  }
  async getSyncState<T>(key: string): Promise<T | undefined> {
    return this.state.get(key) as T | undefined;
  }
  async setSyncState(key: string, value: unknown) {
    this.state.set(key, value);
  }
  async resetSync() {
    const device = this.state.get(DEVICE_KEY);
    this.sync.clear();
    this.state.clear();
    if (device) this.state.set(DEVICE_KEY, device);
  }
}

export async function openChartStore(name = 'maschenwerk'): Promise<ChartStore> {
  try {
    if (typeof indexedDB === 'undefined') throw new Error('no indexedDB');
    const db = await openDB<KnitDB>(name, 2, {
      upgrade(db, oldVersion) {
        if (oldVersion < 1) {
          db.createObjectStore('charts', { keyPath: 'id' });
          const meta = db.createObjectStore('meta', { keyPath: 'id' });
          meta.createIndex('by-updated', 'updatedAt');
        }
        if (oldVersion < 2) {
          db.createObjectStore('syncCharts', { keyPath: 'id' });
          db.createObjectStore('syncState');
        }
      },
      blocked() {
        console.warn('Datenbank-Aktualisierung wartet, bis andere Maschenwerk-Tabs geschlossen sind.');
      },
    });
    // Eine neuere Version der App (anderer Tab) möchte die Datenbank aktualisieren → diese Seite neu laden
    db.addEventListener('versionchange', () => {
      db.close();
      if (typeof location !== 'undefined') location.reload();
    });
    return new IdbStore(db);
  } catch (err) {
    console.warn('IndexedDB nicht verfügbar, Muster werden nur temporär gespeichert.', err);
    return new MemoryStore();
  }
}

let storePromise: Promise<ChartStore> | null = null;

export function getStore(): Promise<ChartStore> {
  if (!storePromise) storePromise = openChartStore();
  return storePromise;
}

/** Zufällige, dauerhafte Kennung dieses Geräts (Browserprofils) für den Abgleich. */
export async function getDeviceId(store: ChartStore): Promise<string> {
  let id = await store.getSyncState<string>(DEVICE_KEY);
  if (!id) {
    id = newId();
    await store.setSyncState(DEVICE_KEY, id);
  }
  return id;
}

/** Bittet den Browser, die Daten nicht automatisch zu löschen. */
export async function requestPersistence(): Promise<boolean> {
  try {
    if (navigator.storage?.persisted && (await navigator.storage.persisted())) return true;
    if (navigator.storage?.persist) return await navigator.storage.persist();
  } catch {
    // ignorieren
  }
  return false;
}

/** Kopie eines Musters mit neuer ID. */
export function duplicateDoc(doc: ChartDoc, name: string): ChartDoc {
  const now = Date.now();
  return {
    ...doc,
    id: newId(),
    name,
    createdAt: now,
    updatedAt: now,
    grid: cloneGrid(doc.grid),
    settings: { ...doc.settings },
  };
}
