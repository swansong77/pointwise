/**
 * What the Cards side panel and popup show, worked out without the browser (pure; unit-tested in Node:
 * backend/test/unit/card-extension/cards-extension.spec.ts). The pages only render these.
 *
 *  - detectIssuer: the bank the open tab belongs to, so its cards come first;
 *  - cardRows: the chosen member's cards grouped by bank, filtered by bank kind and search, each with a status badge,
 *    then the banks in the catalog the member has no card with (collapsed);
 *  - statusBadge: Detected (on this tab), Needs review, Duplicate, Statement imported, Not imported yet.
 */
import { CATEGORIES, CATEGORY_LABEL, checkPage, type IssuerCategory, type IssuerInfo } from './capture.js';
import { cardsOf, type CardInfo, type CardsContext, type HouseholdMember } from './household.js';

export type CategoryFilter = 'ALL' | IssuerCategory;

export type TabMatch = { kind: 'issuer'; host: string; issuer: IssuerInfo } | { kind: 'unknown'; host: string } | { kind: 'none' };

/** The bank of the open tab: a catalog issuer's https site, another https site (drop a file), or nothing. */
export function detectIssuer(url: string | undefined, issuers: IssuerInfo[]): TabMatch {
  let host = '';
  try {
    const u = new URL(url ?? '');
    if (u.protocol !== 'https:') return { kind: 'none' };
    host = u.hostname;
  } catch {
    return { kind: 'none' };
  }
  const c = checkPage(url, issuers);
  return c.ok ? { kind: 'issuer', host, issuer: c.issuer } : { kind: 'unknown', host };
}

export type BadgeKind = 'detected' | 'review' | 'duplicate' | 'imported' | 'stale' | 'never';
export interface Badge {
  kind: BadgeKind;
  label: string;
}

/** A statement older than this (by its closing date, else the import date) is out of date. */
export const STALE_DAYS = 45;

/** The last thing that happened to a card in this browser (kept per member: Activity). */
export type LastOutcome = 'IMPORTED' | 'DUPLICATE' | 'NEEDS_CARD' | 'MEMBER_MISMATCH' | 'ERROR';

/** One card's state, most urgent first. */
export function statusBadge(card: CardInfo, now: Date, onTab = false, last?: LastOutcome): Badge {
  if (onTab) return { kind: 'detected', label: 'Detected' };
  if (card.needsReview > 0) return { kind: 'review', label: 'Needs review' };
  if (last === 'DUPLICATE') return { kind: 'duplicate', label: 'Duplicate' };
  const s = card.lastStatement;
  if (!s) return { kind: 'never', label: 'Not imported yet' };
  const ref = s.periodEnd ?? s.importedAt;
  const days = (now.getTime() - Date.parse(ref)) / 86_400_000;
  // the period itself is on the card's line; the badge stays short
  return days > STALE_DAYS ? { kind: 'stale', label: 'Statement out of date' } : { kind: 'imported', label: 'Statement imported' };
}

export interface Row {
  key: string;
  name: string;
  issuerName: string;
  issuer?: IssuerInfo;
  category: IssuerCategory;
  card?: CardInfo;
  /** "…1234" (5 digits for Amex), never more */
  last: string | null;
  /** "$120 of $300 credits used" */
  credits: string | null;
  badge: Badge;
  onTab: boolean;
}

export interface Group {
  /** the bank (issuer code, or the stored issuer name for a bank the catalog does not list) */
  key: string;
  label: string;
  category: IssuerCategory;
  rows: Row[];
}

export interface CardList {
  /** the open tab's bank: the member's cards there */
  onTab: Row[];
  /** the member's other cards, grouped by bank */
  mine: Group[];
  /** catalog banks the member has no card with */
  others: Row[];
  counts: Record<CategoryFilter, number>;
}

const usd = (c: number) => `$${Math.round(c / 100).toLocaleString('en-US')}`;

export function creditsLine(card: CardInfo): string | null {
  if (!card.credits.length) return null;
  const used = card.credits.reduce((n, c) => n + Math.min(c.usedCents, c.amountCents), 0);
  const total = card.credits.reduce((n, c) => n + c.amountCents, 0);
  return `${usd(used)} of ${usd(total)} credits used`;
}

function matches(r: Row, q: string): boolean {
  if (!q) return true;
  const hay = [r.name, r.issuerName, r.issuer?.code, ...(r.issuer?.aliases ?? []), ...(r.issuer?.domains ?? []), r.last ?? ''].join(' ').toLowerCase();
  return q.split(/\s+/).every((w) => hay.includes(w));
}

/**
 * The card list for a member: their cards (the open tab's bank first, then by bank), the rest of the catalog's banks
 * folded below, after the bank-kind and search filters. Another member's cards never appear.
 */
export function cardRows(input: {
  issuers: IssuerInfo[];
  ctx: CardsContext | null;
  member: HouseholdMember | null;
  filter: { category: CategoryFilter; query: string };
  tabUrl?: string;
  now: Date;
  outcomes?: Record<string, LastOutcome>;
}): CardList {
  const { issuers, ctx, member, filter, now } = input;
  const q = filter.query.trim().toLowerCase();
  const tab = detectIssuer(input.tabUrl, issuers);
  const tabCode = tab.kind === 'issuer' ? tab.issuer.code : null;
  const byCode = new Map(issuers.map((i) => [i.code, i]));
  const mineAll: Row[] = cardsOf(ctx, member).map((c) => {
    const issuer = c.issuerCode ? byCode.get(c.issuerCode) : undefined;
    const onTab = !!tabCode && c.issuerCode === tabCode;
    return {
      key: c.walletCardId,
      name: c.name,
      issuerName: issuer?.name ?? c.issuerName,
      issuer,
      category: issuer?.category ?? 'BANK',
      card: c,
      last: c.lastFour ? `…${c.lastFour.slice(-5)}` : null,
      credits: creditsLine(c),
      badge: statusBadge(c, now, onTab, input.outcomes?.[c.walletCardId]),
      onTab,
    };
  });
  const held = new Set(mineAll.map((r) => r.issuer?.code).filter(Boolean));
  const othersAll: Row[] = issuers
    .filter((i) => !held.has(i.code))
    .map((i) => ({ key: i.code, name: i.name, issuerName: i.name, issuer: i, category: i.category, last: null, credits: null, badge: { kind: 'never' as const, label: 'No card in PointWise' }, onTab: i.code === tabCode }));
  const inCat = (r: Row) => filter.category === 'ALL' || r.category === filter.category;
  const mine = mineAll.filter((r) => matches(r, q));
  const counts = { ALL: mine.length } as Record<CategoryFilter, number>;
  for (const c of CATEGORIES) counts[c] = mine.filter((r) => r.category === c).length;
  const groups = new Map<string, Group>();
  for (const r of mine.filter((x) => inCat(x) && !x.onTab)) {
    const key = r.issuer?.code ?? `name:${r.issuerName.toLowerCase()}`;
    if (!groups.has(key)) groups.set(key, { key, label: r.issuerName || 'Other bank', category: r.category, rows: [] });
    groups.get(key)!.rows.push(r);
  }
  return {
    onTab: mineAll.filter((r) => r.onTab),
    mine: [...groups.values()].sort((a, b) => a.label.localeCompare(b.label)).map((g) => ({ ...g, rows: g.rows.sort((a, b) => a.name.localeCompare(b.name)) })),
    others: othersAll.filter((r) => inCat(r) && !r.onTab && matches(r, q)).sort((a, b) => a.name.localeCompare(b.name)),
    counts,
  };
}

export { CATEGORIES, CATEGORY_LABEL };

/** "Nov 1 – Nov 30, 2026", or what is known of it. */
export function periodText(p: { start?: string | null; end?: string | null } | null | undefined): string {
  if (!p || (!p.start && !p.end)) return 'dates not shown';
  const f = (iso: string, year: boolean) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });
  if (p.start && p.end) return `${f(p.start, false)} – ${f(p.end, true)}`;
  return p.end ? `to ${f(p.end, true)}` : `from ${f(p.start!, true)}`;
}

export const money = usd;

/** The counts a save reports. */
export interface SaveCounts {
  created?: number;
  updated?: number;
  upToDate?: number;
  statuses?: number;
  memberships?: number;
  trackers?: number;
  notSaved?: number;
  skipped?: number;
}

/** "Saved: 1 added, 4 updated, 3 up to date, 1 status, 1 lounge membership, 1 spend tracker." */
export function savedMessage(c: SaveCounts): string {
  const n = (v: number | undefined, one: string, many = `${one}s`) => (v ? `${v} ${v === 1 ? one : many}` : '');
  const parts = [n(c.created, 'credit added', 'credits added'), n(c.updated, 'credit updated', 'credits updated'), n(c.statuses, 'status', 'statuses'), n(c.memberships, 'lounge membership'), n(c.trackers, 'spend tracker'), n(c.upToDate, 'already up to date', 'already up to date'), n(c.skipped, 'skipped', 'skipped'), n(c.notSaved, 'not saved', 'not saved')].filter(Boolean);
  const changed = (c.created ?? 0) + (c.updated ?? 0) + (c.statuses ?? 0) + (c.memberships ?? 0) + (c.trackers ?? 0);
  return changed ? `Saved: ${parts.join(', ')}.` : `Nothing new to save${parts.length ? ` (${parts.join(', ')})` : ''}.`;
}
