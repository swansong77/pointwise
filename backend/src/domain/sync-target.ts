/**
 * The unified sync status (docs/sync-orchestrator.md): for each thing that can go stale — a loyalty account, a card's
 * credits, an offers account, a card's statements — when it was last current, how it can be refreshed, whether it is
 * due, and what the member must do when no channel can refresh it unattended. Pure: the service gathers the facts from
 * each channel's own records, this decides. PointWise never signs in anywhere; "automatic" here means a channel the
 * member already set up (a sync service link, a mailbox, a bank connection) does the reading.
 */

export type TargetKind = 'LOYALTY_ACCOUNT' | 'CARD_CREDITS' | 'CARD_OFFERS' | 'CARD_STATEMENT';
export type TargetStatus = 'OK' | 'DUE' | 'QUEUED' | 'RUNNING' | 'NEEDS_USER' | 'CONFLICT' | 'FAILED';
export type TargetChannel = 'SYNC_SERVICE' | 'MAILBOX' | 'BANK' | 'EXTENSION' | 'MANUAL';
export type ActionKind = 'SIGN_IN' | 'TWO_FACTOR' | 'PICK_MEMBER' | 'PICK_CARD' | 'OPEN_PAGE' | 'RESOLVE_CONFLICT' | 'CONNECT';

export interface TargetState {
  status: TargetStatus;
  channel: TargetChannel;
  lastSyncedAt: Date | null;
  lastSource: string | null;
  nextSyncAt: Date | null;
  actionKind: ActionKind | null;
  actionText: string | null;
  actionUrl: string | null;
}

const DAY = 86_400_000;
/** a card's credits are worth re-reading monthly; offers change faster */
export const CREDITS_INTERVAL_DAYS = 30;
export const OFFERS_INTERVAL_DAYS = 14;
/** channels that refresh without the member: the orchestrator may dispatch them */
export const AUTOMATIC: ReadonlySet<TargetChannel> = new Set(['SYNC_SERVICE', 'MAILBOX', 'BANK']);

/** A sync-service link as PointWise mirrors it (LoyaltySyncLink / BenefitSyncLink). */
export interface LinkFacts {
  id: string;
  remoteLinkId: string;
  status: string;
  notice: string | null;
  actionUrl: string | null;
}

const after = (d: Date | null, days: number) => (d ? new Date(d.getTime() + days * DAY) : null);

function needsUser(base: Omit<TargetState, 'status' | 'actionKind' | 'actionText' | 'actionUrl'>, kind: ActionKind, text: string, url: string | null = null): TargetState {
  return { ...base, status: 'NEEDS_USER', actionKind: kind, actionText: text.slice(0, 300), actionUrl: url };
}

/** A link that needs the member (sign in again, approve, a code) wins over everything else. */
function linkAttention(base: Omit<TargetState, 'status' | 'actionKind' | 'actionText' | 'actionUrl'>, link: LinkFacts | null | undefined): TargetState | null {
  if (!link || link.status !== 'NEEDS_ATTENTION') return null;
  const code = /code|verif|two.?factor|mfa/i.test(link.notice ?? '');
  return needsUser({ ...base, channel: 'SYNC_SERVICE' }, code ? 'TWO_FACTOR' : 'SIGN_IN', link.notice ?? 'PointWise Sync needs you to sign in again.', link.actionUrl);
}

export interface LoyaltyFacts {
  program: string;
  lastObservedAt: Date | null;
  source: string | null;
  /** from the loyalty refresh engine (refreshPriority / nextRefreshAt) */
  nextRefreshAt: Date | null;
  due: boolean;
  /** observations waiting for the member's decision */
  conflicts: number;
  link?: LinkFacts | null;
  mailbox: boolean;
  /** the program has e-mail rules (its mail can update the balance) */
  emailRules: boolean;
  /** the program's extension Refresh may read it on the member's click (refresh.auto) */
  extensionRefresh: boolean;
  accountUrl?: string | null;
  /** the account's live source (credentialMode): the member's browser, a stored sign-in, or none; default EXTENSION */
  liveSource?: LiveSource;
  /** program e-mails may update the account (LoyaltyAccount.emailUpdates); default true */
  emailUpdates?: boolean;
  /** a stored sign-in with Auto-login on: the extension can sign in by itself */
  autoLogin?: boolean;
}

export type LiveSource = 'EXTENSION' | 'SERVER_VAULT' | 'NONE';

/** credentialMode as stored → the live source (EMAIL predates the e-mail toggle and means none) */
export function liveSourceOf(mode: string | null | undefined): LiveSource {
  return mode === 'SERVER_VAULT' ? 'SERVER_VAULT' : mode === 'MANUAL' || mode === 'EMAIL' ? 'NONE' : 'EXTENSION';
}

/** Everything a member's Refresh on one account may do, in the order it runs. */
export interface RefreshPlan {
  /** an active PointWise Sync link to hint now */
  syncLinkId: string | null;
  /** e-mails are on and the program has e-mail rules: read the member's mailbox */
  mailbox: boolean;
  /** a mailbox is connected for the member (else e-mails only arrive by forwarding) */
  mailboxConnected: boolean;
  /** program e-mails are on for this account */
  email: boolean;
  /** PointWise has e-mail rules for the program */
  emailRules: boolean;
  /** the live source is the member's browser: where to open it, and whether the extension signs in by itself */
  extension: { url: string | null; autoLogin: boolean; storedSignIn: boolean } | null;
  /** no live source, e-mails off, no link: only the member's own typing updates it */
  manualOnly: boolean;
}

export function refreshPlan(f: LoyaltyFacts): RefreshPlan {
  const live = f.liveSource ?? 'EXTENSION';
  const email = f.emailUpdates !== false;
  const syncLinkId = f.link?.status === 'ACTIVE' ? f.link.id : null;
  return {
    syncLinkId,
    mailbox: email && f.emailRules && f.mailbox,
    mailboxConnected: f.mailbox,
    email,
    emailRules: f.emailRules,
    extension: live === 'NONE' ? null : { url: f.accountUrl ?? null, autoLogin: live === 'SERVER_VAULT' && !!f.autoLogin, storedSignIn: live === 'SERVER_VAULT' },
    manualOnly: !syncLinkId && !email && live === 'NONE',
  };
}

export function loyaltyTarget(f: LoyaltyFacts): TargetState {
  // the account's own choices decide: e-mails only when they are on, the browser only when it is the live source
  const live = f.liveSource ?? 'EXTENSION';
  const channel: TargetChannel =
    f.link?.status === 'ACTIVE' ? 'SYNC_SERVICE' : f.emailUpdates !== false && f.mailbox && f.emailRules ? 'MAILBOX' : live !== 'NONE' && (f.extensionRefresh || live === 'SERVER_VAULT') ? 'EXTENSION' : 'MANUAL';
  const base = { channel, lastSyncedAt: f.lastObservedAt, lastSource: f.source, nextSyncAt: f.nextRefreshAt };
  if (f.conflicts > 0) return { ...base, status: 'CONFLICT', actionKind: 'RESOLVE_CONFLICT', actionText: `${f.conflicts} reading${f.conflicts === 1 ? '' : 's'} disagree with what is stored; choose which to keep.`, actionUrl: '/loyalty?tab=sync' };
  const attention = linkAttention(base, f.link);
  if (attention) return attention;
  if (!f.due) return { ...base, status: 'OK', actionKind: null, actionText: null, actionUrl: null };
  if (AUTOMATIC.has(channel)) return { ...base, status: 'DUE', actionKind: null, actionText: null, actionUrl: null };
  return channel === 'EXTENSION'
    ? needsUser(base, 'OPEN_PAGE', `Refresh ${f.program} in the PointWise extension (Refresh selected), or open its page and capture it.`, f.accountUrl ?? null)
    : needsUser(base, 'OPEN_PAGE', `Open your ${f.program} page and click Capture this page, or forward its statement e-mail.`, f.accountUrl ?? null);
}

export interface CreditsFacts {
  issuer: string;
  /** newest usage recorded from a page, a sync service, a statement credit or the member */
  lastSeenAt: Date | null;
  source: string | null;
  link?: LinkFacts | null;
  /** the issuer has a credit tracker page (Amex) */
  tracker: boolean;
  creditsUrl: string | null;
}

export function creditsTarget(f: CreditsFacts, now: Date): TargetState {
  const channel: TargetChannel = f.link?.status === 'ACTIVE' ? 'SYNC_SERVICE' : 'EXTENSION';
  const next = after(f.lastSeenAt, CREDITS_INTERVAL_DAYS);
  const base = { channel, lastSyncedAt: f.lastSeenAt, lastSource: f.source, nextSyncAt: next ?? now };
  const attention = linkAttention(base, f.link);
  if (attention) return attention;
  if (next && next.getTime() > now.getTime()) return { ...base, status: 'OK', actionKind: null, actionText: null, actionUrl: null };
  if (channel === 'SYNC_SERVICE') return { ...base, status: 'DUE', actionKind: null, actionText: null, actionUrl: null };
  return needsUser(
    base,
    'OPEN_PAGE',
    f.tracker ? `Open the ${f.issuer} benefits page and click Read credits in the PointWise Cards extension.` : `Open your ${f.issuer} account and click Read credits in the PointWise Cards extension (it fills in a checklist).`,
    f.creditsUrl,
  );
}

export interface OffersFacts {
  issuer: string;
  connectorKind: string;
  lastSyncAt: Date | null;
  syncHealth: string;
  lastError: string | null;
  offersUrl: string | null;
}

export function offersTarget(f: OffersFacts, now: Date): TargetState {
  const channel: TargetChannel = f.connectorKind === 'BENEFITSYNC' ? 'SYNC_SERVICE' : f.connectorKind === 'EMAIL' ? 'MAILBOX' : f.connectorKind === 'EXTENSION' ? 'EXTENSION' : 'MANUAL';
  const next = after(f.lastSyncAt, OFFERS_INTERVAL_DAYS);
  const base = { channel, lastSyncedAt: f.lastSyncAt, lastSource: f.lastSyncAt ? channel : null, nextSyncAt: next ?? now };
  if (f.syncHealth === 'NEEDS_LOGIN' || f.syncHealth === 'LOCKED') return needsUser(base, 'SIGN_IN', f.lastError ?? `Sign in to ${f.issuer} again.`, f.offersUrl);
  if (f.syncHealth === 'NEEDS_MFA') return needsUser(base, 'TWO_FACTOR', `${f.issuer} is waiting for a verification code.`, f.offersUrl);
  if (next && next.getTime() > now.getTime()) return { ...base, status: 'OK', actionKind: null, actionText: null, actionUrl: null };
  if (AUTOMATIC.has(channel)) return { ...base, status: 'DUE', actionKind: null, actionText: null, actionUrl: null };
  return needsUser(base, 'OPEN_PAGE', `Open ${f.issuer} offers and click Read offers in the PointWise Cards extension.`, f.offersUrl);
}

export interface StatementFacts {
  issuer: string;
  /** from the capture status: BANK (connection), EMAIL (alerts in the last weeks) or MANUAL */
  via: 'BANK' | 'EMAIL' | 'MANUAL';
  needsReauth: boolean;
  statementDue: boolean;
  lastTransactionAt: Date | null;
  statementsThrough: Date | null;
  statementsUrl: string | null;
}

export function statementTarget(f: StatementFacts, now: Date): TargetState {
  const channel: TargetChannel = f.via === 'BANK' ? 'BANK' : f.via === 'EMAIL' ? 'MAILBOX' : 'EXTENSION';
  const times = [f.lastTransactionAt, f.statementsThrough].filter((d): d is Date => !!d);
  const last = times.length ? new Date(Math.max(...times.map((d) => d.getTime()))) : null;
  const base = { channel, lastSyncedAt: last, lastSource: f.via === 'MANUAL' ? (f.statementsThrough ? 'STATEMENT' : null) : f.via, nextSyncAt: f.statementDue ? now : after(f.statementsThrough ?? last, 35) };
  if (f.needsReauth) return needsUser({ ...base, channel: 'BANK' }, 'SIGN_IN', `Sign in to ${f.issuer} again in the bank connection to resume syncing.`, '/import');
  if (f.statementDue) return needsUser(base, 'OPEN_PAGE', `Get the latest ${f.issuer} statement: Import latest statement in the PointWise Cards extension, or drop the file.`, f.statementsUrl);
  return { ...base, status: 'OK', actionKind: null, actionText: null, actionUrl: null };
}

/** The orchestrator's state on a row: dispatch attempts and when it last tried. */
export interface DispatchState {
  status: string;
  attempts: number;
  lastAttemptAt: Date | null;
  lastError: string | null;
}

export const MAX_ATTEMPTS = 5;
const BACKOFF_HOURS = [1, 4, 12, 24];
/** The wait after `attempts` failed or unanswered dispatches. */
export const backoffMs = (attempts: number) => BACKOFF_HOURS[Math.min(Math.max(attempts, 1), BACKOFF_HOURS.length) - 1] * 3_600_000;

/**
 * Combines what the data says (derived) with what the orchestrator did (prev). New data resets the attempts; a due
 * target that was dispatched waits out its backoff as QUEUED; after MAX_ATTEMPTS dispatches without new data it is
 * FAILED until the member retries.
 */
export function mergeDispatch(derived: TargetState, prev: DispatchState | null, now: Date): TargetState & { attempts: number; lastAttemptAt: Date | null; lastError: string | null } {
  const attempts = prev?.attempts ?? 0;
  const keep = { attempts, lastAttemptAt: prev?.lastAttemptAt ?? null, lastError: prev?.lastError ?? null };
  // fresh data arrived since the last dispatch (or nothing was ever dispatched): start over
  const fresh = !prev?.lastAttemptAt || (derived.lastSyncedAt && derived.lastSyncedAt.getTime() >= prev.lastAttemptAt.getTime());
  if (derived.status !== 'DUE') return { ...derived, ...(fresh || derived.status === 'OK' ? { attempts: 0, lastAttemptAt: keep.lastAttemptAt, lastError: null } : keep) };
  if (fresh) return { ...derived, attempts: 0, lastAttemptAt: keep.lastAttemptAt, lastError: null };
  if (attempts >= MAX_ATTEMPTS) return { ...derived, ...keep, status: 'FAILED', actionKind: 'OPEN_PAGE', actionText: `${attempts} automatic refreshes brought no new data${keep.lastError ? ` (${keep.lastError})` : ''}. Retry, or refresh it yourself.`, nextSyncAt: null };
  const wait = new Date((prev!.lastAttemptAt as Date).getTime() + backoffMs(attempts));
  return wait.getTime() > now.getTime() ? { ...derived, ...keep, status: 'QUEUED', nextSyncAt: wait } : { ...derived, ...keep };
}

export const STATUS_ORDER: Record<TargetStatus, number> = { FAILED: 0, CONFLICT: 1, NEEDS_USER: 2, DUE: 3, RUNNING: 4, QUEUED: 5, OK: 6 };
