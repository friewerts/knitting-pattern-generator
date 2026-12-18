import { createRemoteJWKSet, jwtVerify, errors, type JWTVerifyGetKey } from 'jose';

export interface AuthOptions {
  /** Aussteller der Tokens, bei Logto `<endpoint>/oidc` */
  issuer: string;
  /** API-Ressource (Indicator), für die das Token ausgestellt sein muss */
  audience: string;
  /** Schlüssel zum Prüfen: Adresse des JWKS oder (in Tests) eine fertige Schlüsselfunktion */
  jwks: URL | JWTVerifyGetKey;
}

/** Token fehlt oder ist ungültig (→ 401). */
export class AuthError extends Error {}

/** Schlüssel des Login-Dienstes nicht abrufbar (→ 503, das Token ist nicht unbedingt ungültig). */
export class AuthUnavailableError extends Error {}

export type Verifier = (authorization: string | undefined) => Promise<string>;

/** Prüft ein Logto-Zugriffstoken (JWT) und liefert die Benutzer-ID (`sub`). */
export function createVerifier(opts: AuthOptions): Verifier {
  const keys = opts.jwks instanceof URL ? createRemoteJWKSet(opts.jwks, { cooldownDuration: 30_000, cacheMaxAge: 10 * 60_000 }) : opts.jwks;
  return async (authorization) => {
    const m = authorization?.match(/^Bearer\s+(\S+)$/i);
    if (!m) throw new AuthError('missing_token');
    let sub: unknown;
    try {
      const { payload } = await jwtVerify(m[1], keys, { issuer: opts.issuer, audience: opts.audience, clockTolerance: 60 });
      sub = payload.sub;
    } catch (err) {
      // Zeitüberschreitung, Netzwerkfehler oder keine 200-Antwort beim Abruf der Schlüssel
      if (err instanceof errors.JWKSTimeout || !(err instanceof errors.JOSEError) || (err as errors.JOSEError).code === 'ERR_JOSE_GENERIC') {
        console.error('Schlüssel des Login-Dienstes nicht abrufbar:', err instanceof Error ? err.message : err);
        throw new AuthUnavailableError('jwks_unavailable');
      }
      throw new AuthError('invalid_token');
    }
    if (typeof sub !== 'string' || !sub) throw new AuthError('missing_sub');
    return sub;
  };
}
