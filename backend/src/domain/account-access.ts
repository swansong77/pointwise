/**
 * Who may create an account, and how an email address gets confirmed (security M-2).
 *
 * PUBLIC_SIGNUP: "false" closes the sign-up page and stops Google/Apple sign-ins from creating new accounts. The administrator, accounts
 * created on the server (deploy/make-admin.sh) and household invitations still work. Unset means open, so existing installs keep working
 * as before; the installer writes PUBLIC_SIGNUP=false for new ones.
 */
export function signupOpen(env: Record<string, string | undefined> = process.env): boolean {
  return (env.PUBLIC_SIGNUP ?? 'true').trim().toLowerCase() !== 'false';
}

/** Whether this server sends email at all (MAIL_DISABLED=true means it does not). */
export function mailEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return (env.MAIL_DISABLED ?? '').trim().toLowerCase() !== 'true';
}

/** How long a confirmation link works. */
export const CONFIRM_LINK_TTL_MS = 48 * 3600 * 1000;
/** Shortest gap between two confirmation emails for one account. */
export const CONFIRM_RESEND_GAP_MS = 60 * 1000;

export type OAuthLinkDecision = 'USE_LINKED' | 'LINK_EXISTING' | 'REFUSE_UNCONFIRMED' | 'CREATE' | 'REFUSE_SIGNUP_CLOSED';

/**
 * What a Google/Apple sign-in may do. Attaching it to an account found only by email is safe only when that account has proved it owns
 * the address; otherwise someone who registered the address first would receive the real owner's sign-in.
 */
export function oauthLinkDecision(input: { linked: boolean; existing: { emailVerified: Date | null } | null; signupOpen: boolean }): OAuthLinkDecision {
  if (input.linked) return 'USE_LINKED';
  if (input.existing) return input.existing.emailVerified ? 'LINK_EXISTING' : 'REFUSE_UNCONFIRMED';
  return input.signupOpen ? 'CREATE' : 'REFUSE_SIGNUP_CLOSED';
}
