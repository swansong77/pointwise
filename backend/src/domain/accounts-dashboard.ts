/**
 * The accounts dashboard (AwardWallet parity, Phase 3): accounts grouped by category, then by household member, each
 * row with its status stripe, unconfirmed change, cash value, expiry and sub-accounts, and totals at every level.
 * Pure: the service passes in account views and their related rows. At most the last 4 characters of any number.
 */
import { categoryOfKind, CATEGORIES } from './aw-catalog';

export type RowState = 'OK' | 'UNCONFIRMED' | 'STALE' | 'NEVER' | 'DISABLED' | 'ARCHIVED' | 'UPDATING' | 'ERROR';

/** The account's sync target (SyncTarget, key loyalty:<accountId>): how it is refreshed and how the last try went. */
export interface SyncInput {
  accountId: string;
  targetId: string;
  /** OK | DUE | QUEUED | RUNNING | NEEDS_USER | CONFLICT | FAILED */
  status: string;
  /** SYNC_SERVICE | MAILBOX | BANK | EXTENSION | MANUAL */
  channel: string;
  actionKind: string | null;
  actionText: string | null;
  actionUrl: string | null;
  lastError: string | null;
}

/** What a sync target's status means for the row: a refresh in flight, or something the member must fix. */
export function syncFlag(s: Pick<SyncInput, 'status' | 'actionKind'> | null | undefined): 'UPDATING' | 'ERROR' | null {
  if (!s) return null;
  // QUEUED is a backoff wait between automatic tries, not a refresh in flight
  if (s.status === 'RUNNING') return 'UPDATING';
  if (s.status === 'FAILED') return 'ERROR';
  if (s.status === 'NEEDS_USER' && (s.actionKind === 'SIGN_IN' || s.actionKind === 'TWO_FACTOR')) return 'ERROR';
  return null;
}

export interface DashAccount {
  id: string;
  profileId: string;
  member: string;
  programName: string;
  programCode: string | null;
  kind: string;
  isBankCurrency: boolean;
  unit: string;
  nickname: string | null;
  accountLast4: string | null;
  balance: number;
  calculatedBalance?: number | null;
  reportedBalance?: number | null;
  reconciliationDelta?: number | null;
  verificationStatus?: 'UNVERIFIED' | 'MATCHED' | 'MISMATCH' | 'PARTIAL';
  verifiedAt?: Date | string | null;
  centsPerPoint: number;
  valueCents: number;
  statusLevel: string | null;
  active: boolean;
  archived: boolean;
  dontUpdate: boolean;
  freshness: 'FRESH' | 'AGING' | 'STALE' | 'NEVER';
  lastObservedAt: Date | string | null;
  balanceSource: string | null;
  prediction: { expiresAt: Date | string | null; daysLeft: number | null; atRiskPoints: number; level: string };
  doNotExpire: boolean;
  balanceWatch: unknown;
  /** the live source (EXTENSION | SERVER_VAULT | MANUAL = none; EMAIL from before the e-mail toggle = none) */
  credentialMode?: string;
  emailUpdates?: boolean;
  credentialStored?: boolean;
}

/** How the account gets its balance, for the row's sources line and what Refresh will do. */
export function sourcesOf(a: Pick<DashAccount, 'credentialMode' | 'emailUpdates' | 'credentialStored'>) {
  const live = a.credentialMode === 'SERVER_VAULT' ? 'SERVER_VAULT' : a.credentialMode === 'MANUAL' || a.credentialMode === 'EMAIL' ? 'NONE' : 'EXTENSION';
  return { live: live as 'EXTENSION' | 'SERVER_VAULT' | 'NONE', email: a.emailUpdates !== false, signInStored: !!a.credentialStored };
}

export interface PendingChange {
  observationId: string;
  accountId: string;
  value: number;
  source: string;
  observedAt: Date | string;
}

export interface ChangeEvent {
  accountId: string;
  points: number;
  occurredAt: Date | string;
}

export interface SubAccountInput {
  /** the account it belongs under */
  accountId: string;
  id?: string | null;
  kind: 'CERTIFICATE' | 'STATUS' | 'CARD';
  name: string;
  last4?: string | null;
  valueCents?: number | null;
  balance?: number | null;
  pendingBalance?: number | null;
  expiresAt?: Date | string | null;
  daysLeft?: number | null;
  status?: 'ACTIVE' | 'STALE' | 'UNAVAILABLE' | 'ARCHIVED' | null;
  verificationStatus?: 'UNVERIFIED' | 'MATCHED' | 'MISMATCH' | 'PARTIAL' | null;
  captureSource?: string | null;
  capturedAt?: Date | string | null;
  lastAttemptAt?: Date | string | null;
  lastError?: string | null;
  walletCardId?: string | null;
  cardholder?: string | null;
  cardProductName?: string | null;
  cardNickname?: string | null;
  accountHolderName?: string | null;
  suspectIdentity?: boolean;
}

export interface Member {
  id: string;
  nickname: string;
  isPrimary?: boolean;
}

const DAY = 86_400_000;
const last4 = (s: string | null | undefined) => (s ? s.slice(-4) : null);

/** The row's status: what the stripe colour and the Status column say. */
export function rowState(a: Pick<DashAccount, 'archived' | 'dontUpdate' | 'freshness'>, pending: boolean, sync?: Pick<SyncInput, 'status' | 'actionKind'> | null): RowState {
  if (a.archived) return 'ARCHIVED';
  if (pending) return 'UNCONFIRMED';
  if (a.dontUpdate) return 'DISABLED';
  const flag = syncFlag(sync);
  if (flag) return flag;
  if (a.freshness === 'NEVER') return 'NEVER';
  if (a.freshness === 'STALE') return 'STALE';
  return 'OK';
}

export const STATE_TEXT: Record<RowState, string> = {
  OK: 'Up to date',
  UNCONFIRMED: 'Changed: confirm',
  STALE: 'Needs updating',
  NEVER: 'Not updated yet',
  DISABLED: "Don't update",
  ARCHIVED: 'Archived',
  UPDATING: 'Updating…',
  ERROR: 'Needs attention',
};

export interface BuildInput {
  accounts: DashAccount[];
  members: Member[];
  pending: PendingChange[];
  changes: ChangeEvent[];
  subAccounts: SubAccountInput[];
  /** each account's sync target, when one has been derived */
  sync?: SyncInput[];
  /** Active or Archived tab */
  archived: boolean;
  /** one member, or everyone */
  profileId?: string | null;
  now: Date;
}

export function buildAccountsDashboard(i: BuildInput) {
  const now = i.now.getTime();
  const pendingBy = new Map<string, PendingChange>();
  for (const p of [...i.pending].sort((a, b) => new Date(b.observedAt).getTime() - new Date(a.observedAt).getTime())) if (!pendingBy.has(p.accountId)) pendingBy.set(p.accountId, p);
  const lastChange = new Map<string, ChangeEvent>();
  for (const c of [...i.changes].sort((a, b) => new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime())) if (c.points !== 0 && !lastChange.has(c.accountId)) lastChange.set(c.accountId, c);
  const syncBy = new Map((i.sync ?? []).map((s) => [s.accountId, s]));
  const subsBy = new Map<string, SubAccountInput[]>();
  for (const s of i.subAccounts) subsBy.set(s.accountId, [...(subsBy.get(s.accountId) ?? []), s]);

  const inTab = i.accounts.filter((a) => (i.archived ? a.archived : !a.archived));
  // the sidebar counts every member's accounts in this tab, whichever member is selected
  const counts = new Map<string, number>();
  for (const a of inTab) counts.set(a.profileId, (counts.get(a.profileId) ?? 0) + 1);
  const shown = i.profileId ? inTab.filter((a) => a.profileId === i.profileId) : inTab;
  const order = new Map(i.members.map((m, n) => [m.id, n]));

  const row = (a: DashAccount) => {
    const p = pendingBy.get(a.id);
    const sy = syncBy.get(a.id) ?? null;
    const state = rowState(a, !!p, sy);
    const ch = lastChange.get(a.id);
    const recent = ch && now - new Date(ch.occurredAt).getTime() <= 30 * DAY ? ch : null;
    const exp = a.doNotExpire ? null : a.prediction.expiresAt;
    const days = a.doNotExpire ? null : a.prediction.daysLeft;
    const rawSubs = subsBy.get(a.id) ?? [];
    const safeBalance = Math.max(0, a.balance);
    const safeValueCents = a.balance < 0 ? 0 : a.valueCents;
    return {
      id: a.id,
      programName: a.programName,
      programCode: a.programCode,
      nickname: a.nickname,
      last4: last4(a.accountLast4),
      memberId: a.profileId,
      member: a.member,
      state,
      stateText: STATE_TEXT[state],
      statusLevel: a.statusLevel,
      balance: safeBalance,
      invalidNegative: a.balance < 0,
      calculatedBalance: a.calculatedBalance ?? null,
      reportedBalance: a.reportedBalance ?? null,
      reconciliationDelta: a.reconciliationDelta ?? null,
      verificationStatus: a.verificationStatus ?? 'UNVERIFIED',
      verifiedAt: a.verifiedAt ?? null,
      unit: a.unit,
      valueCents: safeValueCents,
      /** an incoming change waiting for OK: from the current balance to what the source saw */
      unconfirmed: p ? { observationId: p.observationId, from: safeBalance, to: p.value, delta: p.value - safeBalance, source: p.source, observedAt: p.observedAt } : null,
      /** the last balance change in the past 30 days */
      lastChange: recent ? { points: recent.points, at: recent.occurredAt } : null,
      expiresAt: exp,
      daysLeft: days,
      expiringSoon: days != null && days <= 180 && a.prediction.atRiskPoints > 0,
      lastUpdatedAt: a.lastObservedAt,
      watching: !!a.balanceWatch,
      /** how it is refreshed and what (if anything) the member must do; never a sign-in or page text */
      sync: sy ? { targetId: sy.targetId, status: sy.status, channel: sy.channel, action: sy.actionKind ? { kind: sy.actionKind, text: sy.actionText, url: sy.actionUrl } : null, error: sy.lastError } : null,
      canRefresh: !a.archived && !a.dontUpdate,
      sources: sourcesOf(a),
      subAccounts: rawSubs.map((s) => ({
        id: s.id ?? null,
        kind: s.kind,
        name: s.name,
        last4: last4(s.last4),
        balance: s.balance != null ? Math.max(0, s.balance) : null,
        pendingBalance: s.pendingBalance ?? null,
        valueCents: s.valueCents ?? (s.kind === 'CARD' && s.balance != null ? Math.round(Math.max(0, s.balance) * a.centsPerPoint) : null),
        expiresAt: s.expiresAt ?? null,
        expiringSoon: s.daysLeft != null && s.daysLeft >= 0 && s.daysLeft <= 180,
        status: s.status ?? null,
        verificationStatus: s.verificationStatus ?? null,
        captureSource: s.captureSource ?? null,
        capturedAt: s.capturedAt ?? null,
        lastAttemptAt: s.lastAttemptAt ?? null,
        lastError: s.lastError ?? null,
        walletCardId: s.walletCardId ?? null,
        cardholder: s.cardholder ?? null,
        cardProductName: s.cardProductName ?? null,
        cardNickname: s.cardNickname ?? null,
        accountHolderName: s.accountHolderName ?? null,
        suspectIdentity: Boolean(s.suspectIdentity),
      })),
    };
  };
  type Row = ReturnType<typeof row>;
  const sum = (rows: Row[]) => ({ accounts: rows.length, valueCents: rows.reduce((s, r) => s + r.valueCents, 0), change: rows.reduce((s, r) => s + (r.unconfirmed?.delta ?? 0), 0) });

  const groups = CATEGORIES.map((c) => {
    // a bank's points are Credit Cards wherever the program sits
    const rows = shown.filter((a) => (a.isBankCurrency ? 'Credit Cards' : categoryOfKind(a.kind)) === c.category).map(row);
    const persons = [...new Set(rows.map((r) => r.memberId))]
      .sort((x, y) => (order.get(x) ?? 99) - (order.get(y) ?? 99))
      .map((id) => {
        const mine = rows.filter((r) => r.memberId === id).sort((x, y) => y.valueCents - x.valueCents || x.programName.localeCompare(y.programName));
        return { memberId: id, member: mine[0].member, rows: mine, totals: sum(mine) };
      });
    return { category: c.category, label: c.label, persons, totals: sum(rows) };
  }).filter((g) => g.persons.length > 0);

  const all = groups.flatMap((g) => g.persons.flatMap((p) => p.rows));
  const expiring = all.filter((r) => r.daysLeft != null && r.daysLeft >= 0 && r.daysLeft <= 365 && r.expiresAt);
  const expiringAccounts = shown.filter((a) => expiring.some((r) => r.id === a.id));
  return {
    tab: i.archived ? 'archived' : 'active',
    persons: [
      { id: null as string | null, name: 'All', count: inTab.length },
      ...i.members.map((m) => ({ id: m.id as string | null, name: m.nickname, count: counts.get(m.id) ?? 0 })),
    ],
    portfolio: { valueCents: all.reduce((s, r) => s + r.valueCents, 0), accounts: all.length },
    archivedCount: i.accounts.filter((a) => a.archived).length,
    activeCount: i.accounts.filter((a) => !a.archived).length,
    unconfirmed: all.filter((r) => r.unconfirmed).map((r) => ({ accountId: r.id, observationId: r.unconfirmed!.observationId, programName: r.programName, member: r.member, from: r.unconfirmed!.from, to: r.unconfirmed!.to, delta: r.unconfirmed!.delta })),
    expiringWithinYear: {
      accounts: expiringAccounts.length,
      points: expiringAccounts.reduce((s, a) => s + a.prediction.atRiskPoints, 0),
      valueCents: expiringAccounts.reduce((s, a) => s + Math.round(a.prediction.atRiskPoints * a.centsPerPoint), 0),
      next: expiring.sort((x, y) => (x.daysLeft ?? 0) - (y.daysLeft ?? 0)).slice(0, 5).map((r) => ({ accountId: r.id, programName: r.programName, member: r.member, daysLeft: r.daysLeft, expiresAt: r.expiresAt })),
    },
    groups,
    totals: sum(all),
  };
}
