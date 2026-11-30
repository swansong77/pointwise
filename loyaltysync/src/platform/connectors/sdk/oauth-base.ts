// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * Shared OAuth plumbing for API-tier and mailbox connectors: connect() exchanges the code, authenticate() reuses the
 * access token or refreshes it (rotating the stored refresh token), and there is no "sign-in" step — when the grant
 * is gone the member must authorize again.
 */
import { SyncSignalError } from '../../core/types';
import { AuthState, ConnectInput, ConnectorContext } from './connector';
import { Fetch } from './http';
import { exchangeCode, OAuthConfig, refreshTokens, TokenSet } from './oauth';

export interface OAuthSession {
  accessToken: string;
  expiresAt: string;
}

export async function oauthConnect(http: Fetch, cfg: OAuthConfig, ctx: ConnectorContext, input: ConnectInput): Promise<Record<string, string>> {
  if (!input.code || !input.codeVerifier || !input.redirectUri) throw new Error('An authorization code is required');
  const t = await exchangeCode(http, cfg, input.code, input.codeVerifier, input.redirectUri, ctx.now);
  return storeTokens(ctx, t);
}

async function storeTokens(ctx: ConnectorContext, t: TokenSet): Promise<Record<string, string>> {
  const session: OAuthSession = { accessToken: t.accessToken, expiresAt: t.expiresAt.toISOString() };
  const refs: Record<string, string> = { sessionExpiresAt: session.expiresAt };
  if (ctx.vaultRefs.session) await ctx.vault.rotate(ctx.tenantId, { ref: ctx.vaultRefs.session }, JSON.stringify(session));
  else refs.session = (await ctx.vault.put(ctx.tenantId, 'session', JSON.stringify(session))).ref;
  if (t.refreshToken) {
    if (ctx.vaultRefs.oauth) await ctx.vault.rotate(ctx.tenantId, { ref: ctx.vaultRefs.oauth }, t.refreshToken);
    else refs.oauth = (await ctx.vault.put(ctx.tenantId, 'oauth', t.refreshToken)).ref;
  }
  for (const [k, v] of Object.entries(refs)) await ctx.saveRef(k, v);
  return refs;
}

/** Returns a usable access token for this run. */
export async function oauthAuthenticate(http: Fetch, cfg: OAuthConfig, ctx: ConnectorContext, step: AuthState['step']): Promise<{ state: AuthState; accessToken: string }> {
  if (step === 'SESSION') {
    if (!ctx.vaultRefs.session) throw new SyncSignalError('SESSION_EXPIRED', 'no session');
    const s = JSON.parse(await ctx.vault.get(ctx.tenantId, { ref: ctx.vaultRefs.session })) as OAuthSession;
    const exp = new Date(s.expiresAt);
    if (exp.getTime() - 5 * 60_000 <= ctx.now.getTime()) throw new SyncSignalError('SESSION_EXPIRED', 'access token expired');
    await ctx.audit('SESSION_REFRESH', 'REUSED');
    return { state: { step, sessionExpiresAt: exp }, accessToken: s.accessToken };
  }
  if (step === 'REFRESH') {
    if (!ctx.vaultRefs.oauth) throw new SyncSignalError('SESSION_EXPIRED', 'no refresh token');
    const rt = await ctx.vault.get(ctx.tenantId, { ref: ctx.vaultRefs.oauth });
    const t = await refreshTokens(http, cfg, rt, ctx.now);
    await storeTokens(ctx, t);
    await ctx.audit('SESSION_REFRESH', 'REFRESHED');
    return { state: { step, sessionExpiresAt: t.expiresAt }, accessToken: t.accessToken };
  }
  throw new SyncSignalError('SESSION_EXPIRED', 'the member must authorize this connection again');
}
