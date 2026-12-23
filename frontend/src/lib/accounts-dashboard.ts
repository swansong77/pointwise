/** The accounts dashboard (AwardWallet parity, Phase 3): response types and the small pure helpers the view uses. */

export type RowState = 'OK' | 'UNCONFIRMED' | 'STALE' | 'NEVER' | 'DISABLED' | 'ARCHIVED' | 'UPDATING' | 'ERROR';

/** The account's sync target: how it is refreshed and what the member must do, if anything. */
export interface RowSync {
  targetId: string;
  /** OK | DUE | QUEUED | RUNNING | NEEDS_USER | CONFLICT | FAILED */
  status: string;
  /** SYNC_SERVICE | MAILBOX | BANK | EXTENSION | MANUAL */
  channel: string;
  action: { kind: string; text: string | null; url: string | null } | null;
  error: string | null;
}

/** POST /sync-status/loyalty/:id/retry: what each of the account's sources did */
export interface RetryResult {
  dispatched: boolean;
  status: string | null;
  channel: string | null;
  action: { kind: string; text: string | null; url: string | null } | null;
  results?: Array<{ source: 'SYNC_SERVICE' | 'MAILBOX' | 'EXTENSION'; outcome: string; message: string; delta?: number; url?: string | null }>;
  /** the browser is the live source: where to open the program */
  extension?: { url: string | null; program: string; autoLogin: boolean; storedSignIn: boolean } | null;
  /** typed in by hand only: the page offers the balance field */
  manualOnly?: boolean;
  message: string;
}

/** How the account gets its balance (the edit form's live source and e-mail toggle). */
export interface RowSources {
  live: 'EXTENSION' | 'SERVER_VAULT' | 'NONE';
  email: boolean;
  signInStored: boolean;
}

export type BalanceVerificationStatus = 'UNVERIFIED' | 'MATCHED' | 'MISMATCH' | 'PARTIAL';

export interface SubAccount {
  id?: string | null;
  kind: 'CERTIFICATE' | 'STATUS' | 'CARD';
  name: string;
  last4: string | null;
  balance: number | null;
  pendingBalance?: number | null;
  valueCents: number | null;
  expiresAt: string | null;
  expiringSoon: boolean;
  status?: 'ACTIVE' | 'STALE' | 'UNAVAILABLE' | 'ARCHIVED' | null;
  verificationStatus?: BalanceVerificationStatus | null;
  captureSource?: string | null;
  capturedAt?: string | null;
  lastAttemptAt?: string | null;
  lastError?: string | null;
  walletCardId?: string | null;
  cardholder?: string | null;
  cardProductName?: string | null;
  cardNickname?: string | null;
  accountHolderName?: string | null;
  suspectIdentity?: boolean;
}

export interface DashRow {
  id: string;
  programName: string;
  programCode: string | null;
  nickname: string | null;
  last4: string | null;
  memberId: string;
  member: string;
  state: RowState;
  stateText: string;
  statusLevel: string | null;
  balance: number;
  invalidNegative?: boolean;
  calculatedBalance?: number | null;
  reportedBalance?: number | null;
  reconciliationDelta?: number | null;
  verificationStatus?: BalanceVerificationStatus;
  verifiedAt?: string | null;
  unit: string;
  valueCents: number;
  unconfirmed: { observationId: string; from: number; to: number; delta: number; source: string; observedAt: string } | null;
  lastChange: { points: number; at: string } | null;
  expiresAt: string | null;
  daysLeft: number | null;
  expiringSoon: boolean;
  lastUpdatedAt: string | null;
  watching: boolean;
  sync: RowSync | null;
  canRefresh: boolean;
  sources?: RowSources;
  subAccounts: SubAccount[];
}

export interface Totals {
  accounts: number;
  valueCents: number;
  change: number;
}

export interface DashGroup {
  category: string;
  label: string;
  persons: Array<{ memberId: string; member: string; rows: DashRow[]; totals: Totals }>;
  totals: Totals;
}

export interface AccountsDashboardData {
  tab: 'active' | 'archived';
  persons: Array<{ id: string | null; name: string; count: number }>;
  portfolio: { valueCents: number; accounts: number };
  archivedCount: number;
  activeCount: number;
  unconfirmed: Array<{ accountId: string; observationId: string; programName: string; member: string; from: number; to: number; delta: number }>;
  expiringWithinYear: { accounts: number; points: number; valueCents: number; next: Array<{ accountId: string; programName: string; member: string; daysLeft: number | null; expiresAt: string | null }> };
  groups: DashGroup[];
  totals: Totals;
}

/** The status stripe on the row's left edge. */
export const STRIPE: Record<RowState, string> = {
  OK: 'bg-emerald-500',
  UNCONFIRMED: 'bg-sky-500',
  STALE: 'bg-amber-500',
  UPDATING: 'bg-brand-500',
  ERROR: 'bg-red-500',
  NEVER: 'bg-slate-300',
  DISABLED: 'bg-slate-400',
  ARCHIVED: 'bg-slate-300',
};

/** "just now", "5 min ago", "2h ago", "3 d ago", "4 mo ago". */
export function ago(at: string | Date | null | undefined, now = new Date()): string | null {
  if (!at) return null;
  const ms = now.getTime() - new Date(at).getTime();
  if (!Number.isFinite(ms)) return null;
  const min = Math.floor(ms / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 60) return `${d} d ago`;
  return `${Math.floor(d / 30)} mo ago`;
}

export type Tone = 'good' | 'info' | 'warn' | 'bad' | 'muted' | 'busy';
/** Badge colours on the light theme (text at least 4.5:1 on its tint). */
export const TONE_CLASS: Record<Tone, string> = {
  good: 'bg-emerald-50 text-emerald-800 ring-emerald-200',
  info: 'bg-sky-50 text-sky-800 ring-sky-200',
  warn: 'bg-amber-50 text-amber-800 ring-amber-200',
  bad: 'bg-red-50 text-red-800 ring-red-200',
  muted: 'bg-slate-100 text-slate-700 ring-slate-200',
  busy: 'bg-brand-50 text-brand-700 ring-brand-100',
};

const ACTION_LABEL: Record<string, string> = { SIGN_IN: 'Needs sign-in', TWO_FACTOR: 'Needs 2-step code', PICK_MEMBER: 'Pick the member', OPEN_PAGE: 'Open the site', CONNECT: 'Connect', RESOLVE_CONFLICT: 'Confirm the change' };

/**
 * The Status column, AwardWallet style: a badge (tone, label) and a short detail line, plus the fix when there is one.
 * `updating` is the page's own knowledge that a Refresh it sent is still running.
 */
export function statusView(r: Pick<DashRow, 'state' | 'lastUpdatedAt' | 'unconfirmed' | 'sync'>, now = new Date(), updating = false): { tone: Tone; label: string; detail: string | null; fix: { text: string; url: string | null } | null } {
  const when = ago(r.lastUpdatedAt, now);
  if (updating || r.state === 'UPDATING') return { tone: 'busy', label: 'Updating…', detail: when ? `last ${when}` : null, fix: null };
  switch (r.state) {
    case 'OK':
      return { tone: 'good', label: 'Up to date', detail: when, fix: null };
    case 'UNCONFIRMED':
      return { tone: 'info', label: `Changed ${signed(r.unconfirmed?.delta ?? 0)}`.trim(), detail: 'Confirm the new balance', fix: null };
    case 'STALE':
      return { tone: 'warn', label: 'Out of date', detail: when, fix: null };
    case 'ERROR': {
      const a = r.sync?.action;
      const label = r.sync?.status === 'FAILED' ? 'Update failed' : ACTION_LABEL[a?.kind ?? ''] ?? 'Needs attention';
      return { tone: 'bad', label, detail: when ? `last ${when}` : null, fix: { text: a?.text ?? r.sync?.error ?? 'Open the account to fix it.', url: a?.url ?? null } };
    }
    case 'DISABLED':
      return { tone: 'muted', label: 'Not updated', detail: 'Don’t update is on', fix: null };
    case 'ARCHIVED':
      return { tone: 'muted', label: 'Archived', detail: when, fix: null };
    default:
      return { tone: 'muted', label: 'Not updated yet', detail: null, fix: null };
  }
}

/** "+2,500" / "−350" / "" (a real minus sign; zero shows nothing). */
export function signed(n: number): string {
  if (!n) return '';
  return `${n > 0 ? '+' : '−'}${Math.abs(n).toLocaleString('en-US')}`;
}

/** "$1,234" or "-$15" from cents, without cents. */
export const dollars = (cents: number) => {
  const whole = Math.round(cents / 100);
  return whole < 0 ? `-$${Math.abs(whole).toLocaleString('en-US')}` : `$${whole.toLocaleString('en-US')}`;
};

export function verificationView(r: Pick<DashRow, 'verificationStatus' | 'calculatedBalance' | 'reportedBalance' | 'reconciliationDelta' | 'subAccounts'>): { tone: Tone; label: string; detail: string | null } | null {
  const status = r.verificationStatus;
  if (!status || status === 'UNVERIFIED') return null;
  const cardSubs = r.subAccounts?.filter((s) => s.kind === 'CARD') ?? [];
  const captured = cardSubs.filter((s) => s.capturedAt || s.balance !== null).length;
  if (status === 'MATCHED' && r.reportedBalance == null && r.calculatedBalance != null && cardSubs.length)
    return { tone: 'info', label: 'Sum of cards', detail: `${cardSubs.length} card${cardSubs.length === 1 ? '' : 's'}, no portal total to compare` };
  if (status === 'MATCHED') {
    return { tone: 'good', label: 'Matched', detail: r.calculatedBalance != null && cardSubs.length ? `${cardSubs.length} card${cardSubs.length === 1 ? '' : 's'} verified` : null };
  }
  if (status === 'MISMATCH') {
    const diff = r.reconciliationDelta ?? (r.calculatedBalance != null && r.reportedBalance != null ? r.calculatedBalance - r.reportedBalance : null);
    return { tone: 'warn', label: 'Difference Detected', detail: diff != null ? `diff ${signed(diff)}` : 'Check card vs portal total' };
  }
  if (status === 'PARTIAL') {
    return { tone: 'info', label: 'Partial capture', detail: cardSubs.length ? `${captured} of ${cardSubs.length} cards` : 'Missing card balance' };
  }
  return null;
}

export function cardSubView(s: SubAccount, now = new Date()): { tone: Tone; label: string; updated: string | null } {
  const when = ago(s.capturedAt, now);
  if (s.status === 'UNAVAILABLE' || (s.balance == null && !s.capturedAt)) {
    return { tone: 'muted', label: 'Needs capture', updated: null };
  }
  if (s.status === 'STALE') return { tone: 'warn', label: 'Stale', updated: when };
  if (s.verificationStatus === 'MISMATCH') return { tone: 'warn', label: 'Diff detected', updated: when };
  if (s.verificationStatus === 'MATCHED') return { tone: 'good', label: 'Matched', updated: when };
  return { tone: 'info', label: 'Captured', updated: when };
}

/** The Expire column: a date, or "in N days" when close, or a dash. */
export function expiryText(r: Pick<DashRow, 'expiresAt' | 'daysLeft'>): string {
  if (!r.expiresAt || r.daysLeft == null) return '—';
  if (r.daysLeft < 0) return 'Expired';
  if (r.daysLeft <= 60) return `in ${r.daysLeft} day${r.daysLeft === 1 ? '' : 's'}`;
  return new Date(r.expiresAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

/** The Account column: nickname, then "••1234". */
export function accountText(r: Pick<DashRow, 'nickname' | 'last4'>): string {
  return [r.nickname, r.last4 ? `••${r.last4}` : null].filter(Boolean).join(' · ') || '—';
}

/** The toolbar's filter: program, member, nickname or the last digits. */
export function filterGroups(groups: DashGroup[], q: string): DashGroup[] {
  const t = q.trim().toLowerCase();
  if (!t) return groups;
  const hit = (r: DashRow) => [r.programName, r.member, r.nickname ?? '', r.last4 ?? ''].some((x) => x.toLowerCase().includes(t));
  return groups
    .map((g) => {
      const persons = g.persons.map((p) => ({ ...p, rows: p.rows.filter(hit) })).filter((p) => p.rows.length > 0);
      const rows = persons.flatMap((p) => p.rows);
      return { ...g, persons, totals: { accounts: rows.length, valueCents: rows.reduce((s, r) => s + r.valueCents, 0), change: rows.reduce((s, r) => s + (r.unconfirmed?.delta ?? 0), 0) } };
    })
    .filter((g) => g.persons.length > 0);
}

/** The toolbar's Tools menu: card optimization tools elsewhere in PointWise. */
export const CARD_TOOLS: Array<{ href: string; label: string }> = [
  { href: '/analytics/spending', label: 'Spend Analysis' },
  { href: '/merchants', label: 'Merchant Lookup' },
  { href: '/spending', label: 'Transaction Analyzer' },
  { href: '/calculator', label: 'Best Card for a Purchase' },
  { href: '/loyalty?tab=transfers', label: 'Transfer Partners & Bonuses' },
  { href: '/travel/trips', label: 'Trips & Bookings' },
];

// ───────────── Phase 4: history, trips, spend analysis ─────────────

export interface ChangeLog {
  events: Array<{ kind: string; points: number; balanceAfter: number; occurredAt: string; note: string | null }>;
  observations: Array<{ id: string; field: string; value: unknown; sourceType: string; method: string; outcome: string; observedAt: string; resolvedAt: string | null }>;
}

export const SOURCE_LABEL: Record<string, string> = { MANUAL: 'You', EMAIL: 'E-mail', EXTENSION: 'Extension', STATEMENT: 'Statement', IMPORT: 'Import', SYNC: 'PointWise Sync', LOYALTYSYNC: 'PointWise Sync' };
export const OUTCOME_LABEL: Record<string, string> = { ACCEPTED: 'applied', CONFIRMED: 'confirmed', KEPT: 'kept (lower confidence)', CONFLICT: 'needs your OK', PENDING: 'needs your OK', REJECTED: 'rejected' };

/** One line per balance event, newest first: "Jan 5 · Earn · +500 → 10,500". */
export function eventLine(e: ChangeLog['events'][number]): string {
  const when = new Date(e.occurredAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  const kind = e.kind.charAt(0) + e.kind.slice(1).toLowerCase().replace(/_/g, ' ');
  return `${when} · ${kind}${e.points ? ` · ${signed(e.points)}` : ''} → ${e.balanceAfter.toLocaleString('en-US')}`;
}

export type TripKind = 'FLIGHT' | 'HOTEL' | 'CAR' | 'TRAIN' | 'CRUISE' | 'OTHER';
export interface Trip {
  id: string;
  kind: TripKind;
  provider: string;
  title: string;
  confirmationLast4: string | null;
  startAt: string;
  endAt: string | null;
  origin: string | null;
  destination: string | null;
  pointsUsed: number | null;
  cashCents: number | null;
  source: 'MANUAL' | 'EMAIL';
  member: string | null;
  notes: string | null;
  state: 'UPCOMING' | 'NOW' | 'PAST';
}
export const TRIP_ICON: Record<TripKind, string> = { FLIGHT: '✈️', HOTEL: '🏨', CAR: '🚗', TRAIN: '🚆', CRUISE: '🚢', OTHER: '🧳' };

/** Trips grouped by month ("January 2027"), in the order given. */
export function byMonth(trips: Trip[]): Array<{ month: string; trips: Trip[] }> {
  const out: Array<{ month: string; trips: Trip[] }> = [];
  for (const t of trips) {
    const m = new Date(t.startAt).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const last = out[out.length - 1];
    if (last?.month === m) last.trips.push(t);
    else out.push({ month: m, trips: [t] });
  }
  return out;
}

/** "Jan 14 – Jan 21" or "Jan 14". */
export function tripDates(t: Pick<Trip, 'startAt' | 'endAt'>): string {
  const f = (s: string) => new Date(s).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return t.endAt && t.endAt.slice(0, 10) !== t.startAt.slice(0, 10) ? `${f(t.startAt)} – ${f(t.endAt)}` : f(t.startAt);
}

export interface SpendSummary {
  since: string;
  totalCents: number;
  byCategory: Array<{ category: { id: string; name: string; slug: string } | null; amountCents: number; count: number }>;
  byCard: Array<{ walletCardId: string; name: string; amountCents: number; count: number }>;
}

/** Share of the total, as a whole percent. */
export const share = (part: number, total: number) => (total > 0 ? Math.round((part / total) * 100) : 0);
