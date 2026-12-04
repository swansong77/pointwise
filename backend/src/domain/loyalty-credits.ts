/**
 * Program credits (TravelBank cash, Southwest Travel Funds, IHG F&B credits, Capital One Travel credit…) shown by
 * loyalty program, apart from the program's points. Pure.
 *
 * A credit is stored as a LoyaltyCertificate of category TRAVEL_CREDIT: its balance is `valueCents`, its yearly value
 * `potentialValueCents`, the card it comes from `subtype`, and its reset rule and notes are kept in `restrictions`
 * ("Resets: Calendar year. Annual value: $100.00. note"), the same text the tracker import writes.
 *
 * Points value and credits are two numbers: the points' value is a planning estimate (¢ per point), a credit is cash to
 * spend with the program. A combined total, when shown, comes after both.
 */
import { norm } from './import';
import { bandFor, Band } from './loyalty-expiry-dashboard';

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/** What the Credits tab and the Loyalty page say about a credit beyond its balance, as its terms text. */
export function creditTerms(c: { resets?: string | null; annualCents?: number | null; notes?: string | null }): string | null {
  return [c.resets && `Resets: ${c.resets}`, c.annualCents != null && `Annual value: ${money(c.annualCents)}`, c.notes].filter(Boolean).join('. ').slice(0, 500) || null;
}

/** A credit's terms text split back into its reset rule and notes (the annual value has its own field). */
export function creditTermsOf(text: string | null): { resets: string | null; notes: string | null } {
  let resets: string | null = null;
  const rest: string[] = [];
  for (const part of (text ?? '').split(/\.\s+(?=Resets: |Annual value: |[A-Z])/)) {
    const t = part.trim().replace(/\.$/, '');
    if (!t) continue;
    if (t.startsWith('Resets: ')) resets = t.slice(8);
    else if (!t.startsWith('Annual value: ')) rest.push(t);
  }
  return { resets, notes: rest.join('. ') || null };
}

export interface CreditRecord {
  id: string;
  memberId: string;
  member: string;
  /** the registry program's code and name, or the name the member wrote */
  programCode: string | null;
  program: string | null;
  type: string;
  source: string | null;
  status: 'AVAILABLE' | 'RESERVED' | 'USED' | 'EXPIRED' | 'CANCELLED';
  valueCents: number | null;
  potentialValueCents: number;
  restrictions: string | null;
  expiresAt: Date | null;
}

export interface ProgramAccountRecord {
  memberId: string;
  member: string;
  programCode: string | null;
  programName: string;
  valueCents: number;
  active: boolean;
}

export interface CreditItem {
  id: string;
  memberId: string;
  member: string;
  type: string;
  source: string | null;
  balanceCents: number;
  annualCents: number | null;
  resets: string | null;
  notes: string | null;
  expiresAt: string | null;
  daysLeft: number | null;
  /** the expiry colour band (live credits); EXPIRED once past */
  band: Band;
  /** stored status, with a past expiry date read as EXPIRED */
  status: 'AVAILABLE' | 'RESERVED' | 'USED' | 'EXPIRED' | 'CANCELLED';
  /** available or reserved, and not past its date: counts in the totals */
  live: boolean;
  expiringSoon: boolean;
}

export interface ProgramCredits {
  key: string;
  program: string;
  programCode: string | null;
  /** the program's points and miles, valued at their planning estimate (not cash) */
  pointsValueCents: number;
  accounts: number;
  /** live credits only */
  creditsCents: number;
  expiringSoonCents: number;
  credits: CreditItem[];
}

export interface ProgramCreditsView {
  programs: ProgramCredits[];
  totals: { pointsValueCents: number; creditsCents: number; combinedCents: number; expiringSoonCents: number; liveCredits: number };
  byMember: Array<{ memberId: string; member: string; pointsValueCents: number; creditsCents: number }>;
}

/** A credit "expires soon" inside this many days. */
export const CREDIT_SOON_DAYS = 30;
const DAY = 86_400_000;

/**
 * Groups the household's credits under their programs, next to that program's points value. A credit joins its
 * program's accounts by registry code, else by the program name (a credit on "Capital One Miles" joins the bank
 * points of that name); a credit with no program is listed under "Other credits". With `memberId`, only that member.
 */
export function buildProgramCredits(accounts: ProgramAccountRecord[], credits: CreditRecord[], now: Date, memberId?: string | null): ProgramCreditsView {
  const accts = accounts.filter((a) => a.active && (!memberId || a.memberId === memberId));
  const items = credits.filter((c) => !memberId || c.memberId === memberId);
  const groups = new Map<string, ProgramCredits>();
  const byName = new Map<string, string>();
  const group = (key: string, program: string, code: string | null) => {
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { key, program, programCode: code, pointsValueCents: 0, accounts: 0, creditsCents: 0, expiringSoonCents: 0, credits: [] }));
    return g;
  };
  for (const a of accts) {
    const key = a.programCode ?? `NAME:${norm(a.programName)}`;
    const g = group(key, a.programName, a.programCode);
    g.pointsValueCents += a.valueCents;
    g.accounts += 1;
    byName.set(norm(a.programName), key);
  }
  for (const c of items) {
    const key = (c.programCode && groups.has(c.programCode) ? c.programCode : null) ?? (c.program ? byName.get(norm(c.program)) : undefined) ?? c.programCode ?? (c.program ? `NAME:${norm(c.program)}` : 'OTHER');
    const g = group(key, c.program ?? 'Other credits', c.programCode);
    const daysLeft = c.expiresAt ? Math.ceil((c.expiresAt.getTime() - now.getTime()) / DAY) : null;
    const status = c.status === 'USED' || c.status === 'CANCELLED' ? c.status : c.status === 'EXPIRED' || (daysLeft != null && daysLeft < 0) ? 'EXPIRED' : c.status;
    const live = status === 'AVAILABLE' || status === 'RESERVED';
    const balance = c.valueCents ?? 0;
    const terms = creditTermsOf(c.restrictions);
    const expiringSoon = live && daysLeft != null && daysLeft <= CREDIT_SOON_DAYS && balance > 0;
    g.credits.push({
      id: c.id,
      memberId: c.memberId,
      member: c.member,
      type: c.type,
      source: c.source,
      balanceCents: balance,
      annualCents: c.potentialValueCents > 0 ? c.potentialValueCents : null,
      resets: terms.resets,
      notes: terms.notes,
      expiresAt: c.expiresAt ? c.expiresAt.toISOString().slice(0, 10) : null,
      daysLeft,
      band: live ? bandFor(daysLeft) : 'EXPIRED',
      status,
      live,
      expiringSoon,
    });
    if (live) g.creditsCents += balance;
    if (expiringSoon) g.expiringSoonCents += balance;
  }
  const order = (c: CreditItem) => (c.live ? 0 : 1);
  for (const g of groups.values())
    g.credits.sort((a, b) => order(a) - order(b) || (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity) || a.member.localeCompare(b.member) || a.type.localeCompare(b.type));
  // programs with credits first (most credit first), then the rest by points value
  const programs = [...groups.values()].sort((a, b) => Number(b.credits.length > 0) - Number(a.credits.length > 0) || b.creditsCents - a.creditsCents || b.pointsValueCents - a.pointsValueCents || a.program.localeCompare(b.program));
  const members = new Map<string, ProgramCreditsView['byMember'][number]>();
  const mem = (id: string, name: string) => {
    let m = members.get(id);
    if (!m) members.set(id, (m = { memberId: id, member: name, pointsValueCents: 0, creditsCents: 0 }));
    return m;
  };
  for (const a of accts) mem(a.memberId, a.member).pointsValueCents += a.valueCents;
  for (const g of programs) for (const c of g.credits) if (c.live) mem(c.memberId, c.member).creditsCents += c.balanceCents;
  const pointsValueCents = programs.reduce((s, g) => s + g.pointsValueCents, 0);
  const creditsCents = programs.reduce((s, g) => s + g.creditsCents, 0);
  return {
    programs,
    totals: { pointsValueCents, creditsCents, combinedCents: pointsValueCents + creditsCents, expiringSoonCents: programs.reduce((s, g) => s + g.expiringSoonCents, 0), liveCredits: programs.reduce((s, g) => s + g.credits.filter((c) => c.live).length, 0) },
    byMember: [...members.values()].sort((a, b) => b.creditsCents - a.creditsCents || b.pointsValueCents - a.pointsValueCents || a.member.localeCompare(b.member)),
  };
}
