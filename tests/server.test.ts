// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { SyncDb } from '../server/db';
import { createApp } from '../server/app';
import { createVerifier } from '../server/auth';
import type { SyncItem } from '../src/sync/protocol';

const ISSUER = 'https://auth.test/oidc';
const AUDIENCE = 'https://maschenwerk.test/api';

let server: Server;
let base: string;
let sign: (sub: string, opts?: { aud?: string; iss?: string; exp?: string }) => Promise<string>;
let otherKeyToken: string;
let db: SyncDb;
let staticDir: string;

beforeAll(async () => {
  const { publicKey, privateKey } = await generateKeyPair('ES384');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'ES384' };
  sign = (sub, opts = {}) =>
    new SignJWT({ scope: '' })
      .setProtectedHeader({ alg: 'ES384', kid: 'k1', typ: 'at+jwt' })
      .setSubject(sub)
      .setIssuer(opts.iss ?? ISSUER)
      .setAudience(opts.aud ?? AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(opts.exp ?? '1h')
      .sign(privateKey);
  const other = await generateKeyPair('ES384');
  otherKeyToken = await new SignJWT({})
    .setProtectedHeader({ alg: 'ES384', kid: 'k1' })
    .setSubject('mallory')
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(other.privateKey);

  staticDir = mkdtempSync(path.join(tmpdir(), 'mw-static-'));
  writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><title>App</title>');
  mkdirSync(path.join(staticDir, 'assets'));
  writeFileSync(path.join(staticDir, 'assets', 'app-123.js'), 'console.log(1);'.repeat(200));

  db = new SyncDb(':memory:');
  const handler = createApp({
    db,
    verify: createVerifier({ issuer: ISSUER, audience: AUDIENCE, jwks: createLocalJWKSet({ keys: [jwk] }) }),
    config: { auth: { endpoint: 'https://auth.test', appId: 'app', resource: AUDIENCE } },
    staticDir,
    limits: { maxChartBytes: 20_000, maxCharts: 3, maxTotalBytes: 50_000 },
  });
  server = createServer((req, res) => void handler(req, res));
  await new Promise<void>((r) => server.listen(0, r));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});

afterAll(() => {
  server.close();
  db.close();
});

function chart(id: string, extra: Record<string, unknown> = {}) {
  return {
    format: 'maschenwerk-chart',
    version: 1,
    id,
    name: `Muster ${id}`,
    createdAt: 1,
    updatedAt: 1000,
    width: 2,
    height: 2,
    palette: [{ hex: '#ffffff', name: '' }],
    colors: 'AAQ=',
    symbols: 'AAQ=',
    settings: {},
    progressRow: 0,
    notes: '',
    ...extra,
  };
}

async function api(user: string | null, method: string, p: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}/api/${p}`, {
    method,
    headers: {
      ...(user ? { authorization: `Bearer ${await sign(user)}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const put = (user: string, id: string, baseContentRev: number, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  api(user, 'PUT', `sync/charts/${id}`, { baseContentRev, chart: chart(id, extra), progressRow: 0, progressAt: 0 }, headers);

describe('Sync-Server', () => {
  it('liefert Gesundheit und Konfiguration ohne Anmeldung', async () => {
    expect((await api(null, 'GET', 'health')).body).toEqual({ ok: true });
    expect((await api(null, 'GET', 'config')).body.auth.appId).toBe('app');
  });

  it('verlangt ein gültiges Token', async () => {
    expect((await api(null, 'GET', 'sync/changes')).status).toBe(401);
    const bad = async (token: string) =>
      (await fetch(`${base}/api/sync/changes`, { headers: { authorization: `Bearer ${token}` } })).status;
    expect(await bad('nonsense')).toBe(401);
    expect(await bad(otherKeyToken)).toBe(401);
    expect(await bad(await sign('alice', { aud: 'https://other/api' }))).toBe(401);
    expect(await bad(await sign('alice', { iss: 'https://evil/oidc' }))).toBe(401);
    expect(await bad(await sign('alice', { exp: '-10m' }))).toBe(401);
  });

  it('speichert, liefert Änderungen und erkennt Konflikte', async () => {
    const created = await put('alice', 'c1', 0);
    expect(created.status).toBe(200);
    const item: SyncItem = created.body.item;
    expect(item.contentRev).toBe(item.rev);
    expect(item.chart).toBeUndefined();

    const changes = await api('alice', 'GET', 'sync/changes?since=0');
    expect(changes.body.items).toHaveLength(1);
    expect(changes.body.items[0].chart.name).toBe('Muster c1');
    expect(changes.body.cursor).toBe(item.rev);
    expect(changes.body.more).toBe(false);

    // Veraltete Basis → 409 mit aktuellem Stand
    const stale = await put('alice', 'c1', 0, { name: 'Anders' });
    expect(stale.status).toBe(409);
    expect(stale.body.item.chart.name).toBe('Muster c1');

    const updated = await put('alice', 'c1', item.contentRev, { name: 'Neu', updatedAt: 2000 });
    expect(updated.status).toBe(200);
    expect(updated.body.item.contentRev).toBeGreaterThan(item.contentRev);
    expect(updated.body.item.updatedAt).toBe(2000);

    const after = await api('alice', 'GET', `sync/changes?since=${changes.body.cursor}`);
    expect(after.body.items.map((i: SyncItem) => i.chart?.name)).toEqual(['Neu']);
  });

  it('trennt die Daten verschiedener Konten', async () => {
    await put('bob', 'b1', 0);
    const alice = await api('alice', 'GET', 'sync/changes?since=0');
    expect(alice.body.items.map((i: SyncItem) => i.id)).not.toContain('b1');
    expect((await api('alice', 'GET', 'sync/charts/b1')).status).toBe(404);
    // Gleiche ID bei anderem Konto ist ein eigenes Muster
    expect((await put('alice', 'b1', 0)).status).toBe(200);
    expect((await api('bob', 'GET', 'sync/charts/b1')).body.item.contentRev).toBeLessThan((await api('alice', 'GET', 'sync/charts/b1')).body.item.contentRev);
  });

  it('führt den Strickfortschritt nach Zeitstempel zusammen', async () => {
    const c = (await put('carol', 'p1', 0)).body.item as SyncItem;
    const p1 = await api('carol', 'PUT', 'sync/charts/p1/progress', { progressRow: 5, progressAt: 5000 });
    expect(p1.body.item.progressRow).toBe(5);
    expect(p1.body.item.rev).toBeGreaterThan(c.rev);
    expect(p1.body.item.contentRev).toBe(c.contentRev);
    // Älterer Stand wird ignoriert
    const p2 = await api('carol', 'PUT', 'sync/charts/p1/progress', { progressRow: 3, progressAt: 4000 });
    expect(p2.body.item.progressRow).toBe(5);
    // Inhalt hochladen mit älterem Fortschritt behält den neueren
    const p3 = await api('carol', 'PUT', 'sync/charts/p1', { baseContentRev: c.contentRev, chart: chart('p1', { name: 'x' }), progressRow: 1, progressAt: 100 });
    expect(p3.body.item.progressRow).toBe(5);
    // Nur Fortschritt geändert → Abruf enthält keinen Inhalt mehr für Geräte, die ihn schon kennen
    const since = p3.body.item.rev;
    await api('carol', 'PUT', 'sync/charts/p1/progress', { progressRow: 6, progressAt: 6000 });
    const changes = await api('carol', 'GET', `sync/changes?since=${since}`);
    expect(changes.body.items[0].progressRow).toBe(6);
    expect(changes.body.items[0].chart).toBeUndefined();
    expect((await api('carol', 'PUT', 'sync/charts/nope/progress', { progressRow: 1, progressAt: 1 })).status).toBe(404);
  });

  it('schickt eigene Uploads nicht zurück an dasselbe Gerät', async () => {
    const r = await put('dave', 'd1', 0, {}, { 'x-maschenwerk-device': 'dev-a' });
    const own = await api('dave', 'GET', 'sync/changes?since=0', undefined, { 'x-maschenwerk-device': 'dev-a' });
    expect(own.body.items[0].chart).toBeUndefined();
    expect(own.body.items[0].contentRev).toBe(r.body.item.contentRev);
    const other = await api('dave', 'GET', 'sync/changes?since=0', undefined, { 'x-maschenwerk-device': 'dev-b' });
    expect(other.body.items[0].chart.id).toBe('d1');
  });

  it('löscht mit Grabstein und kann wiederherstellen', async () => {
    const c = (await put('erin', 'e1', 0)).body.item as SyncItem;
    const edited = (await put('erin', 'e1', c.contentRev, { name: 'geändert' })).body.item as SyncItem;
    // Löschen auf Basis eines veralteten Stands → Konflikt
    const conflict = await api('erin', 'DELETE', `sync/charts/e1?baseContentRev=${c.contentRev}`);
    expect(conflict.status).toBe(409);
    expect(conflict.body.item.chart.name).toBe('geändert');
    const del = await api('erin', 'DELETE', `sync/charts/e1?baseContentRev=${edited.contentRev}`);
    expect(del.status).toBe(200);
    expect(del.body.item.deleted).toBe(true);
    const changes = await api('erin', 'GET', `sync/changes?since=${edited.rev}`);
    expect(changes.body.items).toEqual([expect.objectContaining({ id: 'e1', deleted: true })]);
    expect(changes.body.items[0].chart).toBeUndefined();
    // Erneutes Hochladen auf Basis des Grabsteins belebt das Muster wieder
    const revived = await put('erin', 'e1', del.body.item.contentRev, { name: 'zurück' });
    expect(revived.status).toBe(200);
    expect(revived.body.item.deleted).toBe(false);
    expect((await api('erin', 'DELETE', 'sync/charts/unbekannt?baseContentRev=0')).status).toBe(404);
  });

  it('prüft Eingaben und Grenzen', async () => {
    expect((await api('frank', 'PUT', 'sync/charts/f1', { baseContentRev: 0, chart: { ...chart('f1'), id: 'anders' } })).status).toBe(400);
    expect((await api('frank', 'PUT', 'sync/charts/f1', { baseContentRev: 0, chart: { ...chart('f1'), width: 9999 } })).status).toBe(400);
    expect((await api('frank', 'PUT', 'sync/charts/f1', { baseContentRev: -1, chart: chart('f1') })).status).toBe(400);
    expect((await api('frank', 'PUT', 'sync/charts/bad%20id', { baseContentRev: 0, chart: chart('bad id') })).status).toBe(400);
    expect((await api('frank', 'GET', 'sync/changes?since=abc')).status).toBe(400);
    const res = await fetch(`${base}/api/sync/charts/f1`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${await sign('frank')}`, 'content-type': 'application/json' },
      body: '{kaputt',
    });
    expect(res.status).toBe(400);
    // Zu groß
    expect((await put('frank', 'f1', 0, { notes: 'x'.repeat(30_000) })).status).toBe(413);
    // Höchstzahl Muster (3)
    for (const id of ['f1', 'f2', 'f3']) expect((await put('frank', id, 0)).status).toBe(200);
    expect((await put('frank', 'f4', 0)).status).toBe(507);
    // Vorhandenes Muster ändern geht weiterhin
    const f1 = (await api('frank', 'GET', 'sync/charts/f1')).body.item as SyncItem;
    expect((await put('frank', 'f1', f1.contentRev, { name: 'ok' })).status).toBe(200);
    // Speicherplatz (50 kB)
    for (const id of ['g1', 'g2', 'g3']) expect((await put('gina', id, 0, { notes: 'x'.repeat(18_000) })).status).toBe(id === 'g3' ? 507 : 200);
  });

  it('teilt viele Änderungen auf mehrere Abrufe auf', async () => {
    const big = new SyncDb(':memory:');
    for (let i = 0; i < 5; i++) big.putChart('u', `x${i}`, { baseContentRev: 0, data: JSON.stringify(chart(`x${i}`)), updatedAt: 1, progressRow: 0, progressAt: 0, device: null });
    const first = big.changes('u', 0, null, 3, 1e9);
    expect(first.items).toHaveLength(3);
    expect(first.more).toBe(true);
    const second = big.changes('u', first.cursor, null, 3, 1e9);
    expect(second.items.map((i) => i.id)).toEqual(['x3', 'x4']);
    expect(second.more).toBe(false);
    // Byte-Grenze: mindestens ein Eintrag je Abruf
    const tiny = big.changes('u', 0, null, 100, 10);
    expect(tiny.items).toHaveLength(1);
    expect(tiny.more).toBe(true);
    big.close();
  });

  it('liefert die App aus, auch für Seitenpfade, aber keine Dateien außerhalb', async () => {
    const index = await fetch(`${base}/callback?code=1&state=2`);
    expect(index.status).toBe(200);
    expect(await index.text()).toContain('<title>App</title>');
    expect(index.headers.get('cache-control')).toBe('no-cache');
    const asset = await fetch(`${base}/assets/app-123.js`, { headers: { 'accept-encoding': 'gzip' } });
    expect(asset.headers.get('cache-control')).toContain('immutable');
    expect(asset.headers.get('content-encoding')).toBe('gzip');
    expect(await asset.text()).toContain('console.log(1);');
    expect((await fetch(`${base}/assets/fehlt.js`)).status).toBe(404);
    const traversal = await fetch(`${base}/%2e%2e/%2e%2e/%2e%2e/etc/hostname`);
    expect(await traversal.text()).toContain('<title>App</title>');
    expect((await fetch(`${base}/api/unbekannt`)).status).toBe(404);
  });
});
