// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/** OAuth 2 helpers (authorization code + PKCE, refresh with rotation). Tokens go to the vault, never to a log. */
import { createHash, randomBytes } from 'crypto';
import { SyncSignalError } from '../../core/types';
import { Fetch, signalForStatus } from './http';

export interface OAuthConfig {
  authorizeUrl: string;
  tokenUrl: string;
  clientId: string;
  clientSecret?: string;
  /** read-only scopes only; checked by assertReadOnlyScopes */
  scopes: string[];
  extraAuthorizeParams?: Record<string, string>;
}

export interface TokenSet {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date;
}

export const pkcePair = () => {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};

const WRITE_SCOPE = /(^|[.:/ _-])(write|modify|send|compose|manage|delete|full|admin)([.:/ _-]|$)|ReadWrite|mail\.google\.com\/?$/i;

/** Refuses any scope that grants more than reading. */
export function assertReadOnlyScopes(scopes: string[]): void {
  const bad = scopes.filter((s) => WRITE_SCOPE.test(s));
  if (bad.length) throw new Error(`Only read-only scopes are allowed (got ${bad.join(', ')})`);
}

export function authorizeUrl(c: OAuthConfig, state: string, challenge: string, redirectUri: string): string {
  assertReadOnlyScopes(c.scopes);
  const u = new URL(c.authorizeUrl);
  const params: Record<string, string> = { response_type: 'code', client_id: c.clientId, redirect_uri: redirectUri, scope: c.scopes.join(' '), state, code_challenge: challenge, code_challenge_method: 'S256', ...(c.extraAuthorizeParams ?? {}) };
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.toString();
}

async function tokenCall(http: Fetch, c: OAuthConfig, body: Record<string, string>, now: Date): Promise<TokenSet> {
  const form = new URLSearchParams({ client_id: c.clientId, ...(c.clientSecret ? { client_secret: c.clientSecret } : {}), ...body });
  let r: Response;
  try {
    r = await http(c.tokenUrl, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form.toString(), redirect: 'manual', signal: AbortSignal.timeout(15_000) });
  } catch {
    throw new SyncSignalError('UNAVAILABLE', 'token endpoint unreachable');
  }
  // invalid_grant (revoked or expired refresh token) means the member has to authorize again
  if (r.status === 400 || r.status === 401) throw new SyncSignalError('SESSION_EXPIRED', 'grant no longer valid');
  const sig = signalForStatus(r.status);
  if (sig) throw sig;
  const j = (await r.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
  if (!j.access_token) throw new SyncSignalError('UNAVAILABLE', 'token response without access_token');
  return { accessToken: j.access_token, refreshToken: j.refresh_token ?? null, expiresAt: new Date(now.getTime() + (j.expires_in ?? 3600) * 1000) };
}

export const exchangeCode = (http: Fetch, c: OAuthConfig, code: string, verifier: string, redirectUri: string, now: Date) =>
  tokenCall(http, c, { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri }, now);

export const refreshTokens = (http: Fetch, c: OAuthConfig, refreshToken: string, now: Date) => tokenCall(http, c, { grant_type: 'refresh_token', refresh_token: refreshToken }, now);
