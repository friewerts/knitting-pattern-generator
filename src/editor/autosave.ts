import type { EditorActions } from './store';
import type { ChartDoc, ChartGrid } from '../model/types';
import { saveDoc } from '../storage/charts';

/** Teile des Dokuments, deren Änderung als Inhaltsänderung zählt (nicht der Strickfortschritt). */
function sameContent(a: ChartDoc, b: ChartDoc): boolean {
  return a.name === b.name && a.notes === b.notes && a.settings === b.settings;
}

/**
 * Speichert Änderungen automatisch (entprellt) in IndexedDB.
 * `updatedAt` wird nur bei Änderungen am Inhalt neu gesetzt, nicht beim Weiterstricken –
 * so lassen sich Inhalt und Fortschritt getrennt synchronisieren.
 */
export function startAutosave(actions: EditorActions): () => void {
  const store = actions.store;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let saving = false;
  let pending = false;

  // Zuletzt gespeicherter Inhalt
  let lastGrid: ChartGrid = store.getState().committed;
  let lastDoc: ChartDoc = store.getState().doc;
  let lastUpdatedAt = lastDoc.updatedAt;

  const run = async () => {
    timer = null;
    if (saving) {
      pending = true;
      return;
    }
    const s = store.getState();
    const savedCommitted = s.committed;
    const savedDoc = s.doc;
    const contentChanged = savedCommitted !== lastGrid || !sameContent(savedDoc, lastDoc);
    const updatedAt = contentChanged ? Math.max(Date.now(), lastUpdatedAt + 1) : lastUpdatedAt;
    saving = true;
    store.setState({ saveState: 'saving' });
    try {
      await saveDoc({ ...savedDoc, grid: savedCommitted, updatedAt });
      lastGrid = savedCommitted;
      lastDoc = savedDoc;
      lastUpdatedAt = updatedAt;
      const now = store.getState();
      if (now.committed === savedCommitted && now.doc === savedDoc) store.setState({ saveState: 'saved' });
      else {
        store.setState({ saveState: 'dirty' });
        schedule();
      }
    } catch (err) {
      console.error('Speichern fehlgeschlagen', err);
      store.setState({ saveState: 'error' });
    } finally {
      saving = false;
      if (pending) {
        // Während des Speicherns angefordert (z. B. beim Verlassen der Seite): sofort nachspeichern
        pending = false;
        if (timer) clearTimeout(timer);
        timer = null;
        void run();
      }
    }
  };

  function schedule() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void run(), 600);
  }

  const flush = () => {
    if (timer) {
      clearTimeout(timer);
      void run();
    }
  };

  const unsub = store.subscribe((s, p) => {
    if (s.committed === p.committed && s.doc === p.doc) return;
    if (actions.applyingRemote) {
      // Stand eines anderen Geräts: ist schon gespeichert. Neuer Inhalt (nur bei sauberem Editor möglich)
      // gilt ab jetzt als Ausgangspunkt; ein übernommener Fortschritt ändert am Inhalt nichts.
      if (s.committed !== p.committed || !sameContent(s.doc, p.doc) || s.doc.updatedAt !== p.doc.updatedAt) {
        lastGrid = s.committed;
        lastDoc = s.doc;
        lastUpdatedAt = s.doc.updatedAt;
      }
      return;
    }
    schedule();
  });
  const onVisibility = () => {
    if (document.visibilityState === 'hidden') flush();
  };
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', onVisibility);
  return () => {
    unsub();
    window.removeEventListener('pagehide', flush);
    document.removeEventListener('visibilitychange', onVisibility);
    flush();
  };
}
