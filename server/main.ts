/**
 * Maschenwerk-Server: liefert die App aus und synchronisiert Muster angemeldeter Personen.
 *
 * Umgebungsvariablen:
 *   PORT                 Port (Standard 8080)
 *   DATABASE_PATH        SQLite-Datei (Standard /data/maschenwerk.db bzw. ./data/maschenwerk.db)
 *   STATIC_DIR           gebaute App (Standard ./dist), leer = nur API
 *   BASE_PATH            Pfad der App, wie beim Bauen (Standard /)
 *   LOGTO_ENDPOINT       Logto-Adresse, z. B. https://auth.example.com – ohne: kein Login, keine Synchronisierung
 *   LOGTO_APP_ID         App-ID der Single-Page-App in Logto
 *   LOGTO_API_RESOURCE   API-Ressource (Indicator) in Logto, z. B. https://maschenwerk.example.com/api
 *   LOGTO_ISSUER         optional, Standard <LOGTO_ENDPOINT>/oidc
 *   LOGTO_JWKS_URL       optional, Standard <LOGTO_ENDPOINT>/oidc/jwks (z. B. interne Adresse im Swarm)
 *   MAX_CHART_MB, MAX_CHARTS_PER_USER, MAX_STORAGE_MB_PER_USER   Grenzen je Konto
 */
import { createServer } from 'node:http';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { SyncDb } from './db.ts';
import { createApp, DEFAULT_LIMITS } from './app.ts';
import { createVerifier, type Verifier } from './auth.ts';
import type { RuntimeConfig } from '../src/sync/protocol.ts';

const env = process.env;

function numberEnv(name: string, fallback: number): number {
  const v = Number(env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

const port = numberEnv('PORT', 8080);
const dbPath = env.DATABASE_PATH || (existsSync('/data') ? '/data/maschenwerk.db' : path.resolve('data/maschenwerk.db'));
const staticDir = env.STATIC_DIR === '' ? null : path.resolve(env.STATIC_DIR || 'dist');
const basePath = env.BASE_PATH || '/';

const endpoint = (env.LOGTO_ENDPOINT || '').replace(/\/+$/, '');
const appId = env.LOGTO_APP_ID || '';
const resource = env.LOGTO_API_RESOURCE || '';

let verify: Verifier | null = null;
const config: RuntimeConfig = { auth: null };
if (endpoint && appId && resource) {
  verify = createVerifier({
    issuer: env.LOGTO_ISSUER || `${endpoint}/oidc`,
    audience: resource,
    jwks: new URL(env.LOGTO_JWKS_URL || `${endpoint}/oidc/jwks`),
  });
  config.auth = { endpoint, appId, resource };
} else if (endpoint || appId || resource) {
  console.warn('Login unvollständig eingerichtet: LOGTO_ENDPOINT, LOGTO_APP_ID und LOGTO_API_RESOURCE werden alle benötigt. Synchronisierung ist aus.');
}

mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new SyncDb(dbPath);

const handler = createApp({
  db,
  verify,
  config,
  staticDir,
  basePath,
  limits: {
    maxChartBytes: numberEnv('MAX_CHART_MB', DEFAULT_LIMITS.maxChartBytes / 1024 / 1024) * 1024 * 1024,
    maxCharts: numberEnv('MAX_CHARTS_PER_USER', DEFAULT_LIMITS.maxCharts),
    maxTotalBytes: numberEnv('MAX_STORAGE_MB_PER_USER', DEFAULT_LIMITS.maxTotalBytes / 1024 / 1024) * 1024 * 1024,
  },
});

const server = createServer((req, res) => void handler(req, res));
server.requestTimeout = 60_000;
server.headersTimeout = 20_000;
server.listen(port, () => {
  console.log(`Maschenwerk läuft auf Port ${port} (App: ${staticDir ?? '–'}, Datenbank: ${dbPath}, Synchronisierung: ${verify ? 'an' : 'aus'})`);
});

function shutdown(signal: string) {
  console.log(`${signal} empfangen, beende …`);
  server.close(() => {
    db.close();
    process.exit(0);
  });
  server.closeIdleConnections();
  setTimeout(() => process.exit(0), 8000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
