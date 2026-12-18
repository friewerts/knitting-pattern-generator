import type LogtoClient from '@logto/browser';
import type { AuthConfig } from './protocol';

/** Angemeldete Person, wie sie in der App angezeigt wird. */
export interface AccountUser {
  id: string;
  name: string;
  email?: string;
  picture?: string;
}

const BASE = import.meta.env.BASE_URL;

export const redirectUri = () => `${location.origin}${BASE}callback`;
const postLogoutUri = () => `${location.origin}${BASE}`;

/** Ist der aktuelle Seitenaufruf die Rückkehr von der Anmeldung? */
export function isCallbackUrl(): boolean {
  return location.pathname === `${BASE}callback`;
}

/** Ohne das SDK zu laden: Gibt es auf diesem Gerät eine gespeicherte Anmeldung? */
export function hasStoredSession(cfg: AuthConfig): boolean {
  try {
    return !!localStorage.getItem(`logto:${cfg.appId}:refreshToken`) || !!localStorage.getItem(`logto:${cfg.appId}:idToken`);
  } catch {
    return false;
  }
}

/** Dünne Hülle um das Logto-SDK, das erst bei Bedarf geladen wird. */
export class Auth {
  private clientPromise: Promise<LogtoClient> | null = null;
  readonly config: AuthConfig;

  constructor(config: AuthConfig) {
    this.config = config;
  }

  private get client(): Promise<LogtoClient> {
    const { endpoint, appId, resource } = this.config;
    this.clientPromise ??= import('@logto/browser').then(
      ({ default: Client }) => new Client({ endpoint, appId, resources: [resource], scopes: ['email'], requestTimeoutMs: 15_000 }),
    );
    return this.clientPromise;
  }

  async signIn(): Promise<void> {
    const c = await this.client;
    await c.signIn({ redirectUri: redirectUri() });
  }

  /** Verarbeitet die Rückkehr von der Anmeldung (Code gegen Tokens tauschen). */
  async handleCallback(url: string): Promise<void> {
    const c = await this.client;
    await c.handleSignInCallback(url);
  }

  async isAuthenticated(): Promise<boolean> {
    return (await this.client).isAuthenticated();
  }

  async user(): Promise<AccountUser | null> {
    const c = await this.client;
    if (!(await c.isAuthenticated())) return null;
    const claims = await c.getIdTokenClaims();
    const name = claims.name || claims.username || claims.email || '';
    return {
      id: claims.sub,
      name: typeof name === 'string' ? name : '',
      email: typeof claims.email === 'string' ? claims.email : undefined,
      picture: typeof claims.picture === 'string' ? claims.picture : undefined,
    };
  }

  /** Zugriffstoken für den Sync-Server; `refresh` verwirft ein zwischengespeichertes Token. */
  async accessToken(refresh = false): Promise<string> {
    const c = await this.client;
    if (refresh) await c.clearAccessToken();
    return c.getAccessToken(this.config.resource);
  }

  /** Meldet ab. Ohne Netz werden nur die Tokens auf diesem Gerät entfernt. */
  async signOut(): Promise<void> {
    const c = await this.client;
    if (!navigator.onLine) {
      await c.clearAllTokens();
      return;
    }
    await c.signOut(postLogoutUri());
  }

  /** Entfernt die Anmeldung nur lokal (z. B. wenn sie abgelaufen ist). */
  async forget(): Promise<void> {
    await (await this.client).clearAllTokens();
  }
}
