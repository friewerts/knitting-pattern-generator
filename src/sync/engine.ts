import type { ChartDoc } from '../model/types';
import { deserializeDoc, sanitizeSettings, serializeDoc } from '../model/doc';
import { duplicateDoc, type ChartStore, type SyncMeta } from '../storage/db';
import type { ChangesResponse, PutChartRequest, PutProgressRequest, SyncItem } from './protocol';

/** Zugriff auf den Sync-Server. */
export interface SyncApi {
  changes(since: number): Promise<ChangesResponse>;
  /** null, wenn der Server das Muster nicht kennt */
  getChart(id: string): Promise<SyncItem | null>;
  /** ok: false bei Konflikt (409), `item` ist dann der aktuelle Stand mit Inhalt */
  putChart(id: string, body: PutChartRequest): Promise<{ ok: boolean; item: SyncItem }>;
  /** null, wenn der Server das Muster nicht (mehr) hat */
  putProgress(id: string, body: PutProgressRequest): Promise<SyncItem | null>;
  /** ok: false bei Konflikt (409, anderswo geändert), `item` ist dann der aktuelle Stand mit Inhalt */
  deleteChart(id: string, baseContentRev: number): Promise<{ ok: boolean; item: SyncItem | null }>;
}

/** Der im Editor geöffnete Stand eines Musters. */
export interface OpenChartHandler {
  /** Inhalt eines anderen Geräts übernehmen; false, wenn der Editor ungespeicherte Änderungen hat. */
  applyRemote(doc: ChartDoc): boolean;
  /** Strickfortschritt eines anderen Geräts übernehmen (sofern neuer als der eigene). */
  applyProgress(progressRow: number, progressAt: number): void;
  /** Muster wurde anderswo gelöscht; false, wenn der Editor ungespeicherte Änderungen hat. */
  remoteDeleted(): boolean;
}

export interface SyncEngineDeps {
  store: ChartStore;
  api: SyncApi;
  /** Speichert ein Muster lokal (mit Vorschaubild), ohne einen neuen Abgleich anzustoßen. */
  save(doc: ChartDoc): Promise<void>;
  openChart(id: string): OpenChartHandler | undefined;
  conflictCopyName(name: string): string;
  /** Lokale Muster wurden durch den Abgleich verändert. */
  onChanged?(): void;
  /** Ein Muster wurde auf zwei Geräten geändert; die andere Fassung liegt als Kopie vor. */
  onConflict?(name: string): void;
  /** Eine lokale Löschung wurde verworfen, weil das Muster anderswo geändert wurde. */
  onRestored?(name: string): void;
}

const CURSOR_KEY = 'cursor';
const USER_KEY = 'userId';

const progressAtOf = (doc: ChartDoc) => doc.progressAt ?? 0;

/** Lehnt der Server ein einzelnes Muster dauerhaft ab (ungültig, zu groß, Speicher voll)? */
function isRejection(err: unknown): boolean {
  const status = (err as { status?: unknown })?.status;
  return typeof status === 'number' && ((status >= 400 && status < 500 && status !== 401 && status !== 409) || status === 507);
}

/** Muss der Inhalt hochgeladen werden? */
export function isContentDirty(doc: ChartDoc, meta: SyncMeta | undefined): boolean {
  return !meta || meta.contentRev === 0 || meta.syncedUpdatedAt !== doc.updatedAt;
}

function contentKey(doc: ChartDoc): string {
  const s = serializeDoc(doc);
  return JSON.stringify([s.name, s.width, s.height, s.palette, s.colors, s.symbols, sanitizeSettings(s.settings), s.notes]);
}

/** Gleicher Inhalt (ohne Zeitstempel und Strickfortschritt)? */
export function sameContent(a: ChartDoc, b: ChartDoc): boolean {
  return contentKey(a) === contentKey(b);
}

function clampRow(row: number, doc: ChartDoc): number {
  return Math.max(0, Math.min(doc.grid.height + 1, Math.round(row)));
}

/** Gleicht die lokalen Muster mit dem Server ab: erst Änderungen abholen, dann eigene hochladen. */
export class SyncEngine {
  private running: Promise<void> | null = null;
  private again = false;
  private changed = false;

  constructor(private deps: SyncEngineDeps) {}

  /** Stellt sicher, dass der gespeicherte Abgleichsstand zum angemeldeten Konto gehört. */
  async useAccount(userId: string): Promise<void> {
    const { store } = this.deps;
    const previous = await store.getSyncState<string>(USER_KEY);
    if (previous !== userId) {
      // Anderes Konto: alle lokalen Muster gelten für dieses Konto als neu
      await store.resetSync();
      await store.setSyncState(USER_KEY, userId);
    }
  }

  /** Startet einen Abgleich; läuft schon einer, folgt direkt danach ein weiterer. */
  sync(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        // Mehrere Durchläufe, falls währenddessen etwas Neues anfällt (begrenzt, damit nichts endlos kreist)
        for (let i = 0; i < 5; i++) {
          this.again = false;
          await this.cycle();
          if (!this.again) break;
        }
      } finally {
        this.running = null;
        if (this.changed) {
          this.changed = false;
          this.deps.onChanged?.();
        }
      }
    })();
    return this.running;
  }

  private async cycle(): Promise<void> {
    await this.pull();
    await this.push();
  }

  // ---------- Abholen ----------

  private async pull(): Promise<void> {
    const { store, api } = this.deps;
    let since = (await store.getSyncState<number>(CURSOR_KEY)) ?? 0;
    for (;;) {
      const res = await api.changes(since);
      for (const item of res.items) await this.applyItem(item);
      if (res.cursor !== since) {
        since = res.cursor;
        await store.setSyncState(CURSOR_KEY, since);
      }
      if (!res.more) break;
    }
  }

  private decode(item: SyncItem): ChartDoc | null {
    if (!item.chart || item.deleted) return null;
    try {
      const doc = deserializeDoc(item.chart);
      if (doc.id !== item.id) return null;
      return { ...doc, progressRow: clampRow(item.progressRow, doc), progressAt: item.progressAt };
    } catch (err) {
      console.warn('Ungültiges Muster vom Server ignoriert', item.id, err);
      return null;
    }
  }

  /** Übernimmt einen Eintrag vom Server, sofern das ohne Verlust lokaler Änderungen geht. */
  private async applyItem(incoming: SyncItem): Promise<void> {
    const { store, api } = this.deps;
    let item = incoming;
    const known = await store.getSyncMeta(item.id);
    // Inhalt fehlt (eigener Upload oder schon einmal gesehen), wird aber gebraucht → nachladen
    if (!item.deleted && !item.chart && item.contentRev !== (known?.contentRev ?? 0)) {
      const full = await api.getChart(item.id);
      if (!full) return;
      item = full;
      if (item.deleted) return this.applyItem(item);
    }

    // Ab hier ohne Netzwerkzugriffe, damit der lokale Stand zwischen Prüfen und Schreiben aktuell bleibt
    const meta = await store.getSyncMeta(item.id);
    const local = await store.get(item.id);

    if (item.deleted) {
      if (!local) {
        if (meta) await store.deleteSyncMeta(item.id);
        return;
      }
      // Lokal geändert → beim Hochladen wiederbeleben
      if (isContentDirty(local, meta)) return;
      const open = this.deps.openChart(item.id);
      if (open && !open.remoteDeleted()) {
        await store.putSyncMeta({ ...meta!, stale: true });
        return;
      }
      await store.remove(item.id, { fromSync: true });
      this.changed = true;
      return;
    }

    if (!local) {
      // Lokal gelöscht: wird beim Hochladen der Löschung geklärt
      if (meta?.deleted) return;
      const doc = this.decode(item);
      if (!doc) return;
      await this.deps.save(doc);
      await store.putSyncMeta({ id: doc.id, contentRev: item.contentRev, syncedUpdatedAt: doc.updatedAt, syncedProgressAt: item.progressAt });
      this.changed = true;
      return;
    }

    let doc = local;
    let next: SyncMeta = meta ?? { id: item.id, contentRev: 0, syncedUpdatedAt: null, syncedProgressAt: 0 };
    const open = this.deps.openChart(item.id);

    if (item.contentRev !== next.contentRev) {
      // Lokale, noch nicht hochgeladene Änderungen → Konflikt wird beim Hochladen gelöst
      if (isContentDirty(local, meta)) return;
      const remote = this.decode(item);
      if (!remote) return;
      if (sameContent(local, remote)) {
        next = { ...next, contentRev: item.contentRev, syncedUpdatedAt: local.updatedAt, stale: false };
      } else {
        const merged = progressAtOf(local) > item.progressAt ? { ...remote, progressRow: clampRow(local.progressRow, remote), progressAt: local.progressAt } : remote;
        if (open && !open.applyRemote(merged)) {
          // Editor hat ungespeicherte Änderungen: Inhalt später erneut versuchen, Fortschritt trotzdem übernehmen
          next = { ...next, stale: true };
        } else {
          await this.deps.save(merged);
          this.changed = true;
          doc = merged;
          next = { id: item.id, contentRev: item.contentRev, syncedUpdatedAt: merged.updatedAt, syncedProgressAt: Math.max(next.syncedProgressAt, item.progressAt) };
        }
      }
    } else if (next.stale) {
      next = { ...next, stale: false };
    }

    if (item.progressAt > progressAtOf(doc)) {
      const row = clampRow(item.progressRow, doc);
      open?.applyProgress(row, item.progressAt);
      doc = { ...doc, progressRow: row, progressAt: item.progressAt };
      await this.deps.save(doc);
      this.changed = true;
    }
    if (item.progressAt > next.syncedProgressAt && item.progressAt <= progressAtOf(doc)) next = { ...next, syncedProgressAt: item.progressAt };
    await store.putSyncMeta(next);
  }

  // ---------- Hochladen ----------

  private async push(): Promise<void> {
    const { store } = this.deps;
    const metas = new Map((await store.allSyncMeta()).map((m) => [m.id, m]));
    // Ein einzelnes Muster, das der Server ablehnt (z. B. zu groß), soll die anderen nicht aufhalten
    let rejected: unknown = null;
    const guarded = async (fn: () => Promise<void>) => {
      try {
        await fn();
      } catch (err) {
        if (!isRejection(err)) throw err;
        console.warn('Muster vom Server abgelehnt', err);
        rejected ??= err;
      }
    };
    for (const m of metas.values()) if (m.deleted) await guarded(() => this.pushDelete(m.id));
    for (const entry of await store.list()) {
      const known = metas.get(entry.id);
      // Unverändert seit dem letzten Abgleich → Muster gar nicht erst laden
      if (known && !known.stale && known.contentRev !== 0 && entry.contentAt !== undefined && entry.contentAt === known.syncedUpdatedAt && (entry.progressAt ?? 0) <= known.syncedProgressAt) continue;
      await guarded(async () => {
        const doc = await store.get(entry.id);
        if (!doc) return;
        const meta = await store.getSyncMeta(entry.id);
        if (isContentDirty(doc, meta)) await this.pushContent(entry.id, 0);
        else if (meta && progressAtOf(doc) > meta.syncedProgressAt) await this.pushProgress(entry.id);
        else if (meta?.stale) await this.refetch(entry.id);
      });
    }
    if (rejected) throw rejected;
  }

  private async pushContent(id: string, attempt: number, baseOverride?: number): Promise<void> {
    const { store, api } = this.deps;
    const doc = await store.get(id);
    if (!doc) return;
    const meta = await store.getSyncMeta(id);
    const res = await api.putChart(id, {
      baseContentRev: baseOverride ?? meta?.contentRev ?? 0,
      chart: serializeDoc(doc) as unknown as PutChartRequest['chart'],
      progressRow: doc.progressRow,
      progressAt: progressAtOf(doc),
    });
    if (res.ok) {
      await store.putSyncMeta({ id, contentRev: res.item.contentRev, syncedUpdatedAt: doc.updatedAt, syncedProgressAt: Math.min(progressAtOf(doc), res.item.progressAt) });
      await this.takeNewerProgress(res.item);
      return;
    }
    await this.resolveConflict(doc, res.item, attempt);
  }

  /** Lokaler und entfernter Inhalt haben sich unabhängig voneinander geändert. */
  private async resolveConflict(doc: ChartDoc, remote: SyncItem, attempt: number): Promise<void> {
    const { store } = this.deps;
    // Höchstens ein erneuter Versuch je Durchlauf
    if (attempt > 0) {
      this.again = true;
      return;
    }
    const remoteDoc = this.decode(remote);
    if (!remoteDoc) {
      // Anderswo gelöscht (oder unlesbar), hier aber geändert → lokale Fassung behalten
      await this.pushContent(doc.id, attempt + 1, remote.contentRev);
      return;
    }
    if (sameContent(doc, remoteDoc)) {
      await store.putSyncMeta({ id: doc.id, contentRev: remote.contentRev, syncedUpdatedAt: doc.updatedAt, syncedProgressAt: Math.min(progressAtOf(doc), remote.progressAt) });
      await this.takeNewerProgress(remote);
      return;
    }
    const newerProgress = progressAtOf(doc) >= remote.progressAt ? { progressRow: doc.progressRow, progressAt: progressAtOf(doc) } : { progressRow: remote.progressRow, progressAt: remote.progressAt };
    const open = this.deps.openChart(doc.id);
    // Die zuletzt bearbeitete Fassung behält das Muster, die andere wird als Kopie gesichert.
    // Ist das Muster gerade im Editor offen, gewinnt immer die Fassung auf diesem Gerät.
    const localWins = !!open || doc.updatedAt >= remoteDoc.updatedAt;
    if (localWins) {
      const copy = duplicateDoc(remoteDoc, this.deps.conflictCopyName(remoteDoc.name));
      await this.deps.save({ ...copy, progressRow: 0, progressAt: 0 });
      const current = (await store.get(doc.id)) ?? doc;
      if (progressAtOf(current) < newerProgress.progressAt) {
        open?.applyProgress(clampRow(newerProgress.progressRow, current), newerProgress.progressAt);
        await this.deps.save({ ...current, progressRow: clampRow(newerProgress.progressRow, current), progressAt: newerProgress.progressAt });
      }
      await this.pushContent(doc.id, attempt + 1, remote.contentRev);
    } else {
      const copy = duplicateDoc(doc, this.deps.conflictCopyName(doc.name));
      await this.deps.save({ ...copy, progressRow: 0, progressAt: 0 });
      const merged: ChartDoc = { ...remoteDoc, progressRow: clampRow(newerProgress.progressRow, remoteDoc), progressAt: newerProgress.progressAt };
      await this.deps.save(merged);
      await store.putSyncMeta({ id: doc.id, contentRev: remote.contentRev, syncedUpdatedAt: merged.updatedAt, syncedProgressAt: remote.progressAt });
    }
    this.changed = true;
    // Die Kopie wird im nächsten Durchlauf hochgeladen
    this.again = true;
    this.deps.onConflict?.(doc.name);
  }

  private async pushProgress(id: string): Promise<void> {
    const { store, api } = this.deps;
    const doc = await store.get(id);
    const meta = await store.getSyncMeta(id);
    if (!doc || !meta) return;
    const item = await api.putProgress(id, { progressRow: doc.progressRow, progressAt: progressAtOf(doc) });
    // Nicht (mehr) auf dem Server: Der nächste Abruf klärt, ob es anderswo gelöscht wurde
    if (!item) return;
    await store.putSyncMeta({ ...meta, syncedProgressAt: Math.max(meta.syncedProgressAt, Math.min(progressAtOf(doc), item.progressAt)) });
    await this.takeNewerProgress(item);
  }

  /** Übernimmt den Fortschritt des Servers, falls er neuer ist als der lokale. */
  private async takeNewerProgress(item: SyncItem): Promise<void> {
    const { store } = this.deps;
    const current = await store.get(item.id);
    if (!current || item.progressAt <= progressAtOf(current)) return;
    const row = clampRow(item.progressRow, current);
    this.deps.openChart(item.id)?.applyProgress(row, item.progressAt);
    await this.deps.save({ ...current, progressRow: row, progressAt: item.progressAt });
    const meta = await store.getSyncMeta(item.id);
    if (meta) await store.putSyncMeta({ ...meta, syncedProgressAt: Math.max(meta.syncedProgressAt, item.progressAt) });
    this.changed = true;
  }

  private async pushDelete(id: string): Promise<void> {
    const { store, api } = this.deps;
    const meta = await store.getSyncMeta(id);
    if (!meta?.deleted) return;
    const res = await api.deleteChart(id, meta.contentRev);
    const now = await store.getSyncMeta(id);
    if (res.ok) {
      if (now?.deleted) await store.deleteSyncMeta(id);
      // Inzwischen lokal wiederhergestellt (Rückgängig) → wird als neue Fassung hochgeladen
      else if (now) await store.putSyncMeta({ ...now, contentRev: res.item?.contentRev ?? 0, syncedUpdatedAt: null });
      return;
    }
    // Anderswo geändert → Löschung verwerfen, Fassung des Servers wiederherstellen
    const doc = res.item ? this.decode(res.item) : null;
    if (!doc || !res.item) return;
    if (!(await store.get(id))) {
      await this.deps.save(doc);
      await store.putSyncMeta({ id, contentRev: res.item.contentRev, syncedUpdatedAt: doc.updatedAt, syncedProgressAt: res.item.progressAt });
      this.changed = true;
      this.deps.onRestored?.(doc.name);
    }
  }

  /** Neuerer Inhalt des Servers konnte zuvor nicht übernommen werden → erneut versuchen. */
  private async refetch(id: string): Promise<void> {
    const item = await this.deps.api.getChart(id);
    if (item) {
      await this.applyItem(item);
      return;
    }
    // Server kennt das Muster nicht mehr → neu hochladen
    const meta = await this.deps.store.getSyncMeta(id);
    if (meta) await this.deps.store.putSyncMeta({ ...meta, contentRev: 0, stale: false, syncedUpdatedAt: null });
    this.again = true;
  }
}
