/**
 * What the side panel and the popup show, worked out without the browser (pure; unit-tested in Node:
 * backend/test/unit/loyalty/extension-panel.spec.ts). The pages only render these.
 *
 *  - detectForTab: which program (or linked custom account) the open tab belongs to, so it comes first;
 *  - programRows: the chosen member's accounts grouped by category, then the rest of the catalog, filtered by
 *    category and search, each with a status chip;
 *  - site links: a custom program PointWise cannot name (no registry code) is tied to a site once, by the member.
 */
import { hostMatches, programForHost, type Category, type ProgramInfo } from './capture.js';
import { isOf, type HouseholdAccount, type HouseholdContext, type HouseholdMember } from './household.js';

export const CATEGORIES: Category[] = ['AIRLINE', 'HOTEL', 'BANK', 'OTHER'];
export const CATEGORY_LABEL: Record<Category, string> = { AIRLINE: 'Airlines', HOTEL: 'Hotels', BANK: 'Bank rewards', OTHER: 'Other' };
export type CategoryFilter = 'ALL' | Category;

/** A site the member tied to one of their accounts ("this page is my Korean Air SKYPASS"). Host only, never a path. */
export interface SiteLink {
  host: string;
  accountId: string;
  name: string;
  memberId: string;
}

/** The host a link is kept under: lower case, without "www.". */
export const linkHost = (host: string) => host.toLowerCase().replace(/^www\./, '');

/** The host of an https page, or null (chrome:// pages, http pages, the new-tab page). */
export function httpsHost(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' ? u.hostname : null;
  } catch {
    return null;
  }
}

/** A program the extension can capture for a linked custom account: just that site. */
export const linkedProgram = (l: SiteLink, account?: HouseholdAccount): ProgramInfo => ({
  code: account?.programCode ?? 'CUSTOM',
  name: l.name,
  category: account?.category ?? 'OTHER',
  unit: account?.unit ?? 'points',
  domains: [l.host],
  tuned: false,
});

export type TabMatch =
  | { kind: 'program'; host: string; program: ProgramInfo; accounts: HouseholdAccount[] }
  | { kind: 'linked'; host: string; program: ProgramInfo; link: SiteLink; accounts: HouseholdAccount[] }
  | { kind: 'unknown'; host: string }
  | { kind: 'none' };

/**
 * What the open tab is: a catalog program's site (with the member's accounts of it), a site the member linked to a
 * custom account, an https site PointWise does not know (offer to link it), or nothing capturable.
 */
export function detectForTab(url: string | undefined, programs: ProgramInfo[], links: SiteLink[], ctx: HouseholdContext | null, member: HouseholdMember | null): TabMatch {
  const host = httpsHost(url);
  if (!host) return { kind: 'none' };
  const mine = (ctx?.accounts ?? []).filter((a) => !member || a.memberId === member.id);
  // a link the member made wins: it is their own statement about this site
  const link = links.find((l) => (!member || l.memberId === member.id) && hostMatches(host, [l.host]));
  if (link) {
    const acct = mine.find((a) => a.accountId === link.accountId);
    if (acct) return { kind: 'linked', host, link, program: linkedProgram(link, acct), accounts: [acct] };
  }
  const program = programForHost(host, programs);
  if (program) {
    // a custom account PointWise matched to this program by name (Korean Air SKYPASS) counts as this program's
    return { kind: 'program', host, program, accounts: mine.filter((a) => isOf(a, program)) };
  }
  return { kind: 'unknown', host };
}

export type ChipKind = 'on-tab' | 'review' | 'synced' | 'stale' | 'never' | 'no-account';
export interface Chip {
  kind: ChipKind;
  label: string;
}

/** Days are enough here: "today", "1 d ago", "45 d ago". */
export function ago(iso: string | null | undefined, now: Date): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const d = Math.floor((now.getTime() - t) / 86_400_000);
  return d <= 0 ? 'today' : `${d} d ago`;
}

/** How fresh a balance must be to count as synced. */
export const STALE_DAYS = 30;

/** One account's state, most urgent first: on this tab, needs review, synced, out of date, never read. */
export function statusChip(account: HouseholdAccount | undefined, now: Date, onTab = false): Chip {
  if (onTab) return { kind: 'on-tab', label: 'On this tab' };
  if (!account) return { kind: 'no-account', label: 'No account in PointWise' };
  if ((account.needsReview ?? 0) > 0) return { kind: 'review', label: 'Needs review' };
  const when = ago(account.lastObservedAt, now);
  if (!when) return { kind: 'never', label: 'Not captured yet' };
  const days = (now.getTime() - Date.parse(account.lastObservedAt!)) / 86_400_000;
  return days > STALE_DAYS ? { kind: 'stale', label: `Read ${when}` } : { kind: 'synced', label: `Synced ${when}` };
}

export interface Row {
  /** the account id, or the program code for a catalog program the member has no account of */
  key: string;
  name: string;
  category: Category;
  program?: ProgramInfo;
  account?: HouseholdAccount;
  /** "…1234", never more than 4 characters */
  last4: string | null;
  balance: number | null;
  unit: 'miles' | 'points';
  chip: Chip;
  onTab: boolean;
  /** Refresh: opened and read on the member's click (auto), capture by hand only, or no account page known */
  refresh: 'auto' | 'hand' | 'none';
  refreshNote?: string;
}

export interface Group {
  category: Category;
  label: string;
  rows: Row[];
}

export interface ProgramList {
  /** rows for the open tab's site, shown above everything */
  onTab: Row[];
  /** the member's accounts, by category */
  mine: Group[];
  /** catalog programs the member has no account of (collapsed by default) */
  others: Group[];
  /** how many of the member's accounts each category chip has (search applied) */
  counts: Record<CategoryFilter, number>;
}

const programFor = (a: HouseholdAccount, programs: ProgramInfo[]) => (a.programCode ? programs.find((p) => isOf(a, p)) : undefined);

function matches(row: Row, q: string): boolean {
  if (!q) return true;
  const hay = [row.name, row.program?.code, ...(row.program?.aliases ?? []), ...(row.program?.domains ?? []), row.last4 ?? ''].join(' ').toLowerCase();
  return q.split(/\s+/).every((w) => hay.includes(w));
}

function group(rows: Row[]): Group[] {
  return CATEGORIES.map((category) => ({ category, label: CATEGORY_LABEL[category], rows: rows.filter((r) => r.category === category).sort((a, b) => a.name.localeCompare(b.name)) })).filter((g) => g.rows.length);
}

/**
 * The program list for a member: their accounts (grouped), then the rest of the catalog, after the category and
 * search filters; whatever belongs to the open tab's site is lifted to the top.
 */
export function programRows(input: {
  programs: ProgramInfo[];
  ctx: HouseholdContext | null;
  member: HouseholdMember | null;
  filter: { category: CategoryFilter; query: string };
  tabUrl?: string;
  links?: SiteLink[];
  now: Date;
}): ProgramList {
  const { programs, ctx, member, filter, now } = input;
  const links = input.links ?? [];
  const host = httpsHost(input.tabUrl);
  const q = filter.query.trim().toLowerCase();
  const accounts = (ctx?.accounts ?? []).filter((a) => member && a.memberId === member.id);
  const refreshOf = (p?: ProgramInfo): Pick<Row, 'refresh' | 'refreshNote'> => (p?.refresh ? { refresh: p.refresh.auto ? 'auto' : 'hand', ...(p.refresh.note ? { refreshNote: p.refresh.note } : {}) } : { refresh: 'none' });
  const tabHas = (p: ProgramInfo | undefined, accountId?: string) => !!host && ((!!p && hostMatches(host, p.domains)) || links.some((l) => l.accountId === accountId && hostMatches(host, [l.host])));

  const mineAll: Row[] = accounts.map((a) => {
    const p = programFor(a, programs);
    const onTab = tabHas(p, a.accountId);
    return {
      key: a.accountId ?? `${a.programCode}:${a.memberId}:${a.accountLast4 ?? ''}`,
      name: p?.name ?? a.name ?? a.programCode ?? 'Custom program',
      category: p?.category ?? a.category ?? 'OTHER',
      program: p,
      account: a,
      last4: a.accountLast4 ? a.accountLast4.slice(-4) : null,
      balance: typeof a.balance === 'number' ? a.balance : null,
      unit: p?.unit ?? a.unit ?? 'points',
      chip: statusChip(a, now, onTab),
      onTab,
      ...refreshOf(p),
    };
  });
  const held = new Set(mineAll.map((r) => r.program?.code).filter(Boolean));
  const othersAll: Row[] = programs
    .filter((p) => !held.has(p.code))
    .map((p) => {
      const onTab = tabHas(p);
      return { key: p.code, name: p.name, category: p.category ?? 'OTHER', program: p, last4: null, balance: null, unit: p.unit ?? 'points', chip: statusChip(undefined, now, onTab), onTab, ...refreshOf(p) };
    });

  const inCat = (r: Row) => filter.category === 'ALL' || r.category === filter.category;
  const searched = (rows: Row[]) => rows.filter((r) => matches(r, q));
  const mine = searched(mineAll);
  const others = searched(othersAll);
  const counts = { ALL: mine.length } as Record<CategoryFilter, number>;
  for (const c of CATEGORIES) counts[c] = mine.filter((r) => r.category === c).length;
  // the open tab's rows come first, whatever the filters (they are why the panel is open)
  const onTab = [...mineAll, ...othersAll.filter((r) => !mineAll.some((m) => m.program && m.program.code === r.program?.code))].filter((r) => r.onTab);
  return {
    onTab,
    mine: group(mine.filter((r) => inCat(r) && !r.onTab)),
    others: group(others.filter((r) => inCat(r) && !r.onTab)),
    counts,
  };
}

/** "54,321 miles", or "—" when PointWise has no balance. */
export const balanceText = (r: Pick<Row, 'balance' | 'unit'>) => (r.balance == null ? '—' : `${r.balance.toLocaleString('en-US')} ${r.unit}`);
