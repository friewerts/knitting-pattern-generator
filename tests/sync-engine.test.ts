import 'fake-indexeddb/auto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { SyncDb } from '../server/db';
import { createApp } from '../server/app';
import { createVerifier } from '../server/auth';
import { openChartStore, type ChartStore } from '../src/storage/db';
import { saveDoc } from '../src/storage/charts';
import { createDoc } from '../src/model/doc';
import { SyncEngine, type OpenChartHandler } from '../src/sync/engine';
import { HttpSyncApi } from '../src/sync/api';
import type { ChartDoc } from '../src/model/types';

const ISSUER = 'https://auth.test/oidc';
const AUDIENCE = 'https://maschenwerk.test/api';

let server: Server;
let apiBase: string;
let sign: (sub: string) => Promise<string>;

beforeAll(async () => {
  const { publicKey, privateKey } = await generateKeyPair('ES384');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k', alg: 'ES384' };
  sign = (sub) =>
    new SignJWT({}).setProtectedHeader({ alg: 'ES384', kid: 'k' }).setSubject(sub).setIssuer(ISSUER).setAudience(AUDIENCE).setIssuedAt().setExpirationTime('1h').sign(privateKey);
  const handler = createApp({
    db: new SyncDb(':memory:'),
    verify: createVerifier({ issuer: ISSUER, audience: AUDIENCE, jwks: createLocalJWKSet({ keys: [jwk] }) }),
    config: { auth: null },
  });
  server = createServer((req, res) => void handler(req, res));
  await new Promise<void>((r) => server.listen(0, r));
  const addr = server.address();
  apiBase = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/api/`;
});

afterAll(() => {
  server.close();
});

let dbCounter = 0;

interface Device {
  store: ChartStore;
  engine: SyncEngine;
  conflicts: string[];
  restored: string[];
  open: Map<string, OpenChartHandler>;
  sync(): Promise<void>;
  edit(id: string, fn: (d: ChartDoc) => void): Promise<ChartDoc>;
  doc(id: string): Promise<ChartDoc | undefined>;
  names(): Promise<string[]>;
}

async function device(user: string, name: string): Promise<Device> {
  const store = await openChartStore(`sync-test-${name}-${dbCounter++}`);
  let currentUser = user;
  const api = new HttpSyncApi(apiBase, () => sign(currentUser), `device-${name}-${dbCounter}`);
  const conflicts: string[] = [];
  const restored: string[] = [];
  const open = new Map<string, OpenChartHandler>();
  const engine = new SyncEngine({
    store,
    api,
    save: (doc) => saveDoc(doc, { store, fromSync: true }),
    openChart: (id) => open.get(id),
    conflictCopyName: (n) => `${n} (Konflikt)`,
    onConflict: (n) => conflicts.push(n),
    onRestored: (n) => restored.push(n),
  });
  await engine.useAccount(user);
  return {
    store,
    engine,
    conflicts,
    restored,
    open,
    sync: () => engine.sync(),
    async edit(id, fn) {
      const d = (await store.get(id))!;
      fn(d);
      await saveDoc(d, { store });
      return d;
    },
    doc: (id) => store.get(id),
    async names() {
      return (await store.list()).map((m) => m.name).sort();
    },
  };
}

let clock = 1_000_000;
const tick = () => (clock += 1000);

function newChart(name: string): ChartDoc {
  const d = createDoc({ name, width: 4, height: 3 });
  d.updatedAt = tick();
  return d;
}

describe('Synchronisierung zwischen zwei Geräten', () => {
  it('überträgt neue Muster, Inhaltsänderungen und Fortschritt', async () => {
    const a = await device('alice', 'a1');
    const b = await device('alice', 'b1');
    const chart = newChart('Mütze');
    chart.grid.colors[2] = 1;
    await saveDoc(chart, { store: a.store });
    await a.sync();
    await b.sync();
    const onB = await b.doc(chart.id);
    expect(onB?.name).toBe('Mütze');
    expect(onB?.grid.colors[2]).toBe(1);
    expect(await b.store.list()).toHaveLength(1);

    // Fortschritt auf B ändert nichts am Inhalt
    await b.edit(chart.id, (d) => {
      d.progressRow = 2;
      d.progressAt = tick();
    });
    await b.sync();
    const metaBefore = await a.store.getSyncMeta(chart.id);
    await a.sync();
    const onA = await a.doc(chart.id);
    expect(onA?.progressRow).toBe(2);
    expect(onA?.updatedAt).toBe(chart.updatedAt);
    expect((await a.store.getSyncMeta(chart.id))?.contentRev).toBe(metaBefore?.contentRev);

    // Inhalt auf A ändern
    await a.edit(chart.id, (d) => {
      d.name = 'Mütze rot';
      d.grid.colors[0] = 1;
      d.updatedAt = tick();
    });
    await a.sync();
    await b.sync();
    const again = await b.doc(chart.id);
    expect(again?.name).toBe('Mütze rot');
    expect(again?.grid.colors[0]).toBe(1);
    expect(again?.progressRow).toBe(2);
    expect(a.conflicts).toEqual([]);
    expect(b.conflicts).toEqual([]);
  });

  it('löst gleichzeitige Änderungen ohne Datenverlust: neuere Fassung gewinnt, andere wird Kopie', async () => {
    const a = await device('bob', 'a2');
    const b = await device('bob', 'b2');
    const chart = newChart('Schal');
    await saveDoc(chart, { store: a.store });
    await a.sync();
    await b.sync();

    await a.edit(chart.id, (d) => {
      d.name = 'Schal A';
      d.updatedAt = tick();
    });
    await b.edit(chart.id, (d) => {
      d.name = 'Schal B';
      d.updatedAt = tick();
    });
    await a.sync();
    await b.sync();
    await a.sync();

    expect(b.conflicts).toEqual(['Schal B']);
    expect(await a.names()).toEqual(['Schal A (Konflikt)', 'Schal B']);
    expect(await b.names()).toEqual(['Schal A (Konflikt)', 'Schal B']);
    expect((await a.doc(chart.id))?.name).toBe('Schal B');
  });

  it('erzeugt keinen Konflikt, wenn beide Geräte denselben Inhalt haben', async () => {
    const a = await device('carol', 'a3');
    const b = await device('carol', 'b3');
    const chart = newChart('Socke');
    await saveDoc(chart, { store: a.store });
    // Gleiches Muster (z. B. aus derselben Datei importiert) auf beiden Geräten
    await saveDoc({ ...chart, grid: { ...chart.grid, colors: chart.grid.colors.slice() } }, { store: b.store });
    await a.sync();
    await b.sync();
    expect(b.conflicts).toEqual([]);
    expect(await b.names()).toEqual(['Socke']);
  });

  it('überträgt Löschungen und stellt anderswo geänderte Muster wieder her', async () => {
    const a = await device('dave', 'a4');
    const b = await device('dave', 'b4');
    const one = newChart('Eins');
    const two = newChart('Zwei');
    await saveDoc(one, { store: a.store });
    await saveDoc(two, { store: a.store });
    await a.sync();
    await b.sync();
    expect(await b.names()).toEqual(['Eins', 'Zwei']);

    await a.store.remove(one.id);
    await a.sync();
    await b.sync();
    expect(await b.names()).toEqual(['Zwei']);

    // B ändert „Zwei“, A löscht es mit altem Stand → Löschung wird verworfen
    await b.edit(two.id, (d) => {
      d.notes = 'wichtig';
      d.updatedAt = tick();
    });
    await b.sync();
    await a.store.remove(two.id);
    await a.sync();
    expect(a.restored).toEqual(['Zwei']);
    expect((await a.doc(two.id))?.notes).toBe('wichtig');
    await b.sync();
    expect(await b.names()).toEqual(['Zwei']);
  });

  it('übernimmt Änderungen in einen offenen Editor nur, wenn dort nichts ungespeichert ist', async () => {
    const a = await device('erin', 'a5');
    const b = await device('erin', 'b5');
    const chart = newChart('Pulli');
    await saveDoc(chart, { store: a.store });
    await a.sync();
    await b.sync();

    let clean = false;
    const applied: ChartDoc[] = [];
    const progress: number[] = [];
    b.open.set(chart.id, {
      applyRemote: (doc) => {
        if (!clean) return false;
        applied.push(doc);
        return true;
      },
      applyProgress: (row) => progress.push(row),
      remoteDeleted: () => clean,
    });

    await a.edit(chart.id, (d) => {
      d.name = 'Pulli neu';
      d.updatedAt = tick();
    });
    await a.sync();
    await b.sync();
    // Editor hatte ungespeicherte Änderungen → nicht übernommen, aber vorgemerkt
    expect(applied).toHaveLength(0);
    expect((await b.doc(chart.id))?.name).toBe('Pulli');
    expect((await b.store.getSyncMeta(chart.id))?.stale).toBe(true);

    // Fortschritt wird immer übernommen
    await a.edit(chart.id, (d) => {
      d.progressRow = 3;
      d.progressAt = tick();
    });
    await a.sync();
    await b.sync();
    expect(progress).toEqual([3]);

    clean = true;
    await b.sync();
    expect(applied.map((d) => d.name)).toEqual(['Pulli neu']);
    expect((await b.doc(chart.id))?.name).toBe('Pulli neu');
    expect((await b.doc(chart.id))?.progressRow).toBe(3);
    expect((await b.store.getSyncMeta(chart.id))?.stale).toBeFalsy();
  });

  it('behandelt alle Muster als neu, wenn sich ein anderes Konto anmeldet', async () => {
    const a = await device('frank', 'a6');
    const chart = newChart('Decke');
    await saveDoc(chart, { store: a.store });
    await a.sync();
    expect((await a.store.getSyncMeta(chart.id))?.contentRev).toBeGreaterThan(0);

    await a.engine.useAccount('gina');
    expect(await a.store.getSyncMeta(chart.id)).toBeUndefined();
    const g = await device('gina', 'g6');
    // Engine von A gehört jetzt zu gina
    const api = new HttpSyncApi(apiBase, () => sign('gina'), 'x');
    const engine = new SyncEngine({ store: a.store, api, save: (d) => saveDoc(d, { store: a.store, fromSync: true }), openChart: () => undefined, conflictCopyName: (n) => n });
    await engine.sync();
    await g.sync();
    expect(await g.names()).toEqual(['Decke']);
  });

  it('nimmt beim Fortschritt den neueren Stand', async () => {
    const a = await device('hans', 'a7');
    const b = await device('hans', 'b7');
    const chart = newChart('Tuch');
    await saveDoc(chart, { store: a.store });
    await a.sync();
    await b.sync();
    await a.edit(chart.id, (d) => {
      d.progressRow = 4;
      d.progressAt = tick();
    });
    await b.edit(chart.id, (d) => {
      d.progressRow = 2;
      d.progressAt = tick();
    });
    await a.sync();
    await b.sync();
    await a.sync();
    expect((await a.doc(chart.id))?.progressRow).toBe(2);
    expect((await b.doc(chart.id))?.progressRow).toBe(2);
    expect(a.conflicts).toEqual([]);
  });
});
