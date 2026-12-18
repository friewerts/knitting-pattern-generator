/**
 * Minimaler Logto-Ersatz für die End-to-End-Tests (nur lokal, keine echte Sicherheit).
 * Bietet dieselben Endpunkte wie Logto unter /oidc/… und eine einfache Anmeldeseite mit Benutzername.
 *
 *   node e2e/mock-oidc.ts   (Port über MOCK_OIDC_PORT, Standard 4180)
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

const port = Number(process.env.MOCK_OIDC_PORT ?? 4180);
const origin = `http://localhost:${port}`;
const issuer = `${origin}/oidc`;

const { publicKey, privateKey } = await generateKeyPair('ES384');
const jwk = { ...(await exportJWK(publicKey)), kid: 'mock', alg: 'ES384', use: 'sig' };

interface Grant {
  username: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
}
const codes = new Map<string, Grant>();
const refreshTokens = new Map<string, { username: string; clientId: string }>();

const token = () => randomBytes(24).toString('base64url');
const sub = (username: string) => `user-${username}`;

function cors(res: ServerResponse) {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-headers', 'content-type, authorization');
  res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function form(req: IncomingMessage): Promise<URLSearchParams> {
  let body = '';
  for await (const chunk of req) body += chunk;
  return new URLSearchParams(body);
}

async function idToken(username: string, clientId: string) {
  return new SignJWT({ name: `Test ${username}`, username, email: `${username}@example.test` })
    .setProtectedHeader({ alg: 'ES384', kid: 'mock' })
    .setIssuer(issuer)
    .setAudience(clientId)
    .setSubject(sub(username))
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(privateKey);
}

async function accessToken(username: string, clientId: string, resource: string) {
  return new SignJWT({ scope: '', client_id: clientId })
    .setProtectedHeader({ alg: 'ES384', kid: 'mock', typ: 'at+jwt' })
    .setIssuer(issuer)
    .setAudience(resource)
    .setSubject(sub(username))
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(privateKey);
}

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const server = createServer(async (req, res) => {
  cors(res);
  const url = new URL(req.url ?? '/', origin);
  try {
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end();
      return;
    }
    switch (url.pathname) {
      case '/oidc/.well-known/openid-configuration':
        return json(res, 200, {
          issuer,
          authorization_endpoint: `${issuer}/auth`,
          token_endpoint: `${issuer}/token`,
          userinfo_endpoint: `${issuer}/me`,
          end_session_endpoint: `${issuer}/session/end`,
          revocation_endpoint: `${issuer}/token/revocation`,
          jwks_uri: `${issuer}/jwks`,
        });
      case '/oidc/jwks':
        return json(res, 200, { keys: [jwk] });
      case '/oidc/auth': {
        const p = url.searchParams;
        if (p.get('code_challenge_method') !== 'S256' || !p.get('code_challenge')) return json(res, 400, { error: 'invalid_request' });
        const hidden = ['client_id', 'redirect_uri', 'state', 'code_challenge']
          .map((k) => `<input type="hidden" name="${k}" value="${escape(p.get(k) ?? '')}">`)
          .join('');
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><title>Test-Anmeldung</title><form method="post" action="/oidc/login">${hidden}
          <label>Benutzername <input name="username" autofocus></label><button>Weiter</button></form>`);
        return;
      }
      case '/oidc/login': {
        const p = await form(req);
        const code = token();
        codes.set(code, { username: p.get('username') || 'anna', clientId: p.get('client_id')!, redirectUri: p.get('redirect_uri')!, codeChallenge: p.get('code_challenge')! });
        const target = new URL(p.get('redirect_uri')!);
        target.searchParams.set('code', code);
        target.searchParams.set('state', p.get('state') ?? '');
        res.writeHead(302, { location: target.toString() }).end();
        return;
      }
      case '/oidc/token': {
        const p = await form(req);
        const clientId = p.get('client_id') ?? '';
        if (p.get('grant_type') === 'authorization_code') {
          const grant = codes.get(p.get('code') ?? '');
          codes.delete(p.get('code') ?? '');
          const challenge = createHash('sha256').update(p.get('code_verifier') ?? '').digest('base64url');
          if (!grant || grant.clientId !== clientId || grant.redirectUri !== p.get('redirect_uri') || grant.codeChallenge !== challenge) {
            return json(res, 400, { code: 'oidc.invalid_grant', message: 'invalid grant' });
          }
          const refresh = token();
          refreshTokens.set(refresh, { username: grant.username, clientId });
          return json(res, 200, {
            access_token: token(),
            id_token: await idToken(grant.username, clientId),
            refresh_token: refresh,
            expires_in: 3600,
            scope: p.get('scope') ?? 'openid offline_access profile',
            token_type: 'Bearer',
          });
        }
        if (p.get('grant_type') === 'refresh_token') {
          const entry = refreshTokens.get(p.get('refresh_token') ?? '');
          if (!entry || entry.clientId !== clientId) return json(res, 400, { code: 'oidc.invalid_grant', message: 'invalid refresh token' });
          const resource = p.get('resource');
          return json(res, 200, {
            access_token: resource ? await accessToken(entry.username, clientId, resource) : token(),
            expires_in: 3600,
            scope: '',
            token_type: 'Bearer',
          });
        }
        return json(res, 400, { code: 'oidc.unsupported_grant_type', message: 'unsupported' });
      }
      case '/oidc/token/revocation': {
        const p = await form(req);
        refreshTokens.delete(p.get('token') ?? '');
        res.writeHead(200).end();
        return;
      }
      case '/oidc/session/end': {
        const back = url.searchParams.get('post_logout_redirect_uri');
        if (back) res.writeHead(302, { location: back }).end();
        else res.writeHead(200, { 'content-type': 'text/plain' }).end('Abgemeldet');
        return;
      }
      default:
        return json(res, 404, { error: 'not_found' });
    }
  } catch (err) {
    console.error(err);
    json(res, 500, { error: 'internal' });
  }
});

server.listen(port, () => console.log(`Mock-OIDC auf ${origin}`));
