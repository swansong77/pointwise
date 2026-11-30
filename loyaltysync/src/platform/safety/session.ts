// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * Session reuse: never sign in when something cheaper works. Order: an existing session (cookies) → a refresh
 * token → a sign-in the member authorized. A sign-in also needs the thresholds to allow one today.
 */
export type AuthStep = 'SESSION' | 'REFRESH' | 'LOGIN' | 'NEEDS_MEMBER';

export interface AuthInput {
  now: Date;
  sessionExpiresAt?: Date | null;
  hasSession: boolean;
  hasRefreshToken: boolean;
  /** consent recorded and a credential (or an OAuth grant) in the vault */
  loginAuthorized: boolean;
  /** the thresholds still allow a sign-in today */
  loginAllowed: boolean;
}

/** a session that ends within this margin is treated as expired, so a run does not die half way */
const MARGIN_MS = 5 * 60_000;

export function chooseAuth(i: AuthInput): AuthStep {
  if (i.hasSession && (!i.sessionExpiresAt || i.sessionExpiresAt.getTime() - MARGIN_MS > i.now.getTime())) return 'SESSION';
  if (i.hasRefreshToken) return 'REFRESH';
  if (i.loginAuthorized && i.loginAllowed) return 'LOGIN';
  return 'NEEDS_MEMBER';
}

/** What to try after a step fails because the session or token was no longer accepted. */
export function nextAuth(failed: AuthStep, i: AuthInput): AuthStep {
  if (failed === 'SESSION') return chooseAuth({ ...i, hasSession: false });
  if (failed === 'REFRESH') return chooseAuth({ ...i, hasSession: false, hasRefreshToken: false });
  return 'NEEDS_MEMBER';
}
