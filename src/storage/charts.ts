import type { ChartDoc } from '../model/types';
import { cellAspect } from '../model/doc';
import { renderThumbnail } from '../render/chartRender';
import { getStore, requestPersistence, type ChartStore } from './db';
import { useApp } from '../state/app';

let persistenceRequested = false;
const inflight = new Set<Promise<void>>();
const listeners = new Set<() => void>();

/** Meldet lokale Änderungen an Mustern (für die Synchronisierung). */
export function onLocalChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function notify() {
  for (const fn of listeners) fn();
}

function track(p: Promise<void>): Promise<void> {
  inflight.add(p);
  const done = () => inflight.delete(p);
  p.then(done, done);
  return p;
}

/** Wartet, bis alle laufenden Speichervorgänge abgeschlossen sind (z. B. vor dem erneuten Laden). */
export async function flushPendingSaves(): Promise<void> {
  while (inflight.size) await Promise.allSettled([...inflight]);
}

/**
 * Speichert ein Muster inklusive Vorschaubild.
 * `fromSync`: Stand kommt vom Server, keine erneute Synchronisierung anstoßen.
 */
export function saveDoc(doc: ChartDoc, opts: { store?: ChartStore; fromSync?: boolean } = {}): Promise<void> {
  return track(saveDocNow(doc, opts));
}

async function saveDocNow(doc: ChartDoc, opts: { store?: ChartStore; fromSync?: boolean }): Promise<void> {
  const store = opts.store ?? (await getStore());
  const thumb = renderThumbnail(doc.grid, cellAspect(doc.settings));
  await store.save(doc, thumb);
  if (!opts.fromSync) notify();
  if (!persistenceRequested && !opts.store) {
    persistenceRequested = true;
    requestPersistence().then((p) => useApp.setState({ persistent: p && store.persistent }));
  }
}

/** Löscht ein Muster (bei synchronisierten Mustern auch auf dem Server, beim nächsten Abgleich). */
export function removeDoc(id: string): Promise<void> {
  return track(
    (async () => {
      const store = await getStore();
      await store.remove(id);
      notify();
    })(),
  );
}
