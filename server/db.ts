import { DatabaseSync } from 'node:sqlite';
import type { SyncChartPayload, SyncItem } from '../src/sync/protocol.ts';

interface Row {
  id: string;
  rev: number;
  content_rev: number;
  deleted: number;
  updated_at: number;
  progress_row: number;
  progress_at: number;
  content_device: string | null;
  data: string | null;
}

export type WriteResult = { ok: true; item: SyncItem } | { ok: false; reason: 'conflict'; item: SyncItem } | { ok: false; reason: 'missing' };

export interface Usage {
  charts: number;
  bytes: number;
}

/**
 * Speicher des Sync-Servers (SQLite). Alle Methoden sind synchron; da Node nur einen Thread hat,
 * laufen Lesen, Prüfen und Schreiben einer Anfrage ohne Unterbrechung ab.
 */
export class SyncDb {
  private db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS counter (id INTEGER PRIMARY KEY CHECK (id = 1), value INTEGER NOT NULL);
      INSERT OR IGNORE INTO counter (id, value) VALUES (1, 0);
      CREATE TABLE IF NOT EXISTS charts (
        user_id TEXT NOT NULL,
        id TEXT NOT NULL,
        rev INTEGER NOT NULL,
        content_rev INTEGER NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        progress_row INTEGER NOT NULL DEFAULT 0,
        progress_at INTEGER NOT NULL DEFAULT 0,
        content_device TEXT,
        size INTEGER NOT NULL DEFAULT 0,
        data TEXT,
        PRIMARY KEY (user_id, id)
      );
      CREATE INDEX IF NOT EXISTS charts_by_rev ON charts (user_id, rev);
    `);
  }

  close(): void {
    this.db.close();
  }

  private nextRev(): number {
    const row = this.db.prepare('UPDATE counter SET value = value + 1 WHERE id = 1 RETURNING value').get() as { value: number };
    return row.value;
  }

  private row(userId: string, id: string): Row | undefined {
    return this.db
      .prepare('SELECT id, rev, content_rev, deleted, updated_at, progress_row, progress_at, content_device, data FROM charts WHERE user_id = ? AND id = ?')
      .get(userId, id) as Row | undefined;
  }

  private toItem(r: Row, withChart: boolean): SyncItem {
    const item: SyncItem = {
      id: r.id,
      rev: r.rev,
      contentRev: r.content_rev,
      deleted: r.deleted === 1,
      updatedAt: r.updated_at,
      progressRow: r.progress_row,
      progressAt: r.progress_at,
    };
    if (withChart && r.data && !item.deleted) item.chart = JSON.parse(r.data) as SyncChartPayload;
    return item;
  }

  private transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  get(userId: string, id: string): SyncItem | undefined {
    const r = this.row(userId, id);
    return r ? this.toItem(r, true) : undefined;
  }

  /**
   * Änderungen seit `since` in Reihenfolge. Den Inhalt gibt es nur, wenn er sich nach `since` geändert hat
   * und nicht vom abrufenden Gerät selbst stammt.
   */
  changes(userId: string, since: number, device: string | null, maxItems: number, maxBytes: number): { items: SyncItem[]; cursor: number; more: boolean } {
    const rows = this.db
      .prepare(
        'SELECT id, rev, content_rev, deleted, updated_at, progress_row, progress_at, content_device, data FROM charts WHERE user_id = ? AND rev > ? ORDER BY rev LIMIT ?',
      )
      .all(userId, since, maxItems + 1) as unknown as Row[];
    const items: SyncItem[] = [];
    let bytes = 0;
    let more = rows.length > maxItems;
    for (const r of rows.slice(0, maxItems)) {
      const withChart = r.content_rev > since && (!device || r.content_device !== device);
      const size = withChart && r.data ? r.data.length : 200;
      if (items.length > 0 && bytes + size > maxBytes) {
        more = true;
        break;
      }
      bytes += size;
      items.push(this.toItem(r, withChart));
    }
    const cursor = items.length ? items[items.length - 1].rev : since;
    return { items, cursor, more };
  }

  usage(userId: string): Usage {
    const r = this.db.prepare('SELECT COUNT(*) AS charts, COALESCE(SUM(size), 0) AS bytes FROM charts WHERE user_id = ? AND deleted = 0').get(userId) as {
      charts: number;
      bytes: number;
    };
    return { charts: Number(r.charts), bytes: Number(r.bytes) };
  }

  /** Größe eines vorhandenen (nicht gelöschten) Musters in Bytes, sonst 0. */
  sizeOf(userId: string, id: string): number {
    const r = this.db.prepare('SELECT size, deleted FROM charts WHERE user_id = ? AND id = ?').get(userId, id) as { size: number; deleted: number } | undefined;
    return r && r.deleted === 0 ? Number(r.size) : 0;
  }

  putChart(
    userId: string,
    id: string,
    input: { baseContentRev: number; data: string; updatedAt: number; progressRow: number; progressAt: number; device: string | null },
  ): WriteResult {
    return this.transaction(() => {
      const existing = this.row(userId, id);
      const currentContentRev = existing ? existing.content_rev : 0;
      if (currentContentRev !== input.baseContentRev) return { ok: false, reason: 'conflict', item: this.toItem(existing!, true) };
      const rev = this.nextRev();
      // Fortschritt: der neuere Zeitstempel gewinnt
      const keepProgress = existing && existing.deleted === 0 && existing.progress_at > input.progressAt;
      const progressRow = keepProgress ? existing.progress_row : input.progressRow;
      const progressAt = keepProgress ? existing.progress_at : input.progressAt;
      this.db
        .prepare(
          `INSERT INTO charts (user_id, id, rev, content_rev, deleted, updated_at, progress_row, progress_at, content_device, size, data)
           VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (user_id, id) DO UPDATE SET rev = excluded.rev, content_rev = excluded.content_rev, deleted = 0,
             updated_at = excluded.updated_at, progress_row = excluded.progress_row, progress_at = excluded.progress_at,
             content_device = excluded.content_device, size = excluded.size, data = excluded.data`,
        )
        .run(userId, id, rev, rev, input.updatedAt, progressRow, progressAt, input.device, input.data.length, input.data);
      return { ok: true, item: this.toItem(this.row(userId, id)!, false) };
    });
  }

  putProgress(userId: string, id: string, progressRow: number, progressAt: number): WriteResult {
    return this.transaction(() => {
      const existing = this.row(userId, id);
      if (!existing || existing.deleted === 1) return { ok: false, reason: 'missing' };
      if (progressAt > existing.progress_at) {
        const rev = this.nextRev();
        this.db.prepare('UPDATE charts SET rev = ?, progress_row = ?, progress_at = ? WHERE user_id = ? AND id = ?').run(rev, progressRow, progressAt, userId, id);
      }
      return { ok: true, item: this.toItem(this.row(userId, id)!, false) };
    });
  }

  deleteChart(userId: string, id: string, baseContentRev: number): WriteResult {
    return this.transaction(() => {
      const existing = this.row(userId, id);
      if (!existing) return { ok: false, reason: 'missing' };
      if (existing.deleted === 1) return { ok: true, item: this.toItem(existing, false) };
      if (existing.content_rev !== baseContentRev) return { ok: false, reason: 'conflict', item: this.toItem(existing, true) };
      const rev = this.nextRev();
      this.db
        .prepare('UPDATE charts SET rev = ?, content_rev = ?, deleted = 1, data = NULL, size = 0, content_device = NULL WHERE user_id = ? AND id = ?')
        .run(rev, rev, userId, id);
      return { ok: true, item: this.toItem(this.row(userId, id)!, false) };
    });
  }
}
