/**
 * Household members in the extension (pure; unit-tested in Node: backend/test/unit/loyalty/extension-household.spec.ts).
 *
 * The same program can belong to several members (Me and Spouse both have Membership Rewards), and many program pages
 * show no member number. So every capture and refresh names the household member it is for, chosen in the popup; the
 * server updates that member's account. The list comes from the member's own PointWise server
 * (GET /api/v1/loyalty/ingest/context, the extension token): names, roles, and which programs each member holds, with
 * the last 4 characters of an account number at most.
 *
 * A refresh's results are kept per member, so switching member never shows or overwrites another member's results.
 */
import type { ProgramInfo } from './capture.js';

export interface HouseholdMember {
  id: string;
  name: string;
  /** Me, Spouse, Partner, Child, Parent, Business Partner, Other */
  role: string;
  isPrimary: boolean;
}

/** One account in the household, as GET /loyalty/ingest/context lists it (older servers send only the first three fields). */
export interface HouseholdAccount {
  memberId: string;
  /** the catalog program (FRONTIER_MILES comes back as F9_FRONTIER); null for a custom program PointWise cannot name */
  programCode: string | null;
  accountLast4: string | null;
  accountId?: string;
  name?: string;
  category?: 'AIRLINE' | 'HOTEL' | 'BANK' | 'OTHER';
  unit?: 'miles' | 'points';
  /** a program the member typed in PointWise (no registry code) */
  custom?: boolean;
  balance?: number;
  /** when the balance was last read, and how (EXTENSION, EMAIL, MANUAL…) */
  lastObservedAt?: string | null;
  lastSource?: string | null;
  /** readings that wait for the member's decision in PointWise */
  needsReview?: number;
  /** Auto-login is on and a sign-in is stored: the panel offers Fill sign-in */
  autoLogin?: boolean;
}

export interface HouseholdContext {
  members: HouseholdMember[];
  accounts: HouseholdAccount[];
  loadedAt: string;
}

/** The fields every capture carries for the chosen member. */
export interface MemberFields {
  householdMemberId: string;
  householdMemberRole: string;
}

/** "Alex (Me)", "Sam (Spouse)"; just the name when the role says nothing more. */
export const memberLabel = (m: Pick<HouseholdMember, 'name' | 'role'>) => (m.role === 'Other' || !m.role ? m.name : `${m.name} (${m.role})`);

export const memberFields = (m: HouseholdMember): MemberFields => ({ householdMemberId: m.id, householdMemberRole: m.role });

/** The member to use: the one chosen before when still in the household, else the account's own member. */
export function defaultMember(ctx: HouseholdContext | null | undefined, savedId: string | null | undefined): HouseholdMember | null {
  if (!ctx?.members.length) return null;
  return ctx.members.find((m) => m.id === savedId) ?? ctx.members.find((m) => m.isPrimary) ?? ctx.members[0];
}

/** Last 4 characters only, whatever the server sent. */
const last4 = (s: string | null) => (s ? s.replace(/[^a-z0-9]/gi, '').slice(-4) || null : null);

/** True when the account is of this program (its code or an alias). */
export const isOf = (a: Pick<HouseholdAccount, 'programCode'>, program: Pick<ProgramInfo, 'code' | 'aliases'>) => !!a.programCode && (a.programCode === program.code || !!program.aliases?.includes(a.programCode));

/** The chosen member's accounts of a program. */
export const accountsOf = (ctx: HouseholdContext | null | undefined, member: HouseholdMember | null, program: Pick<ProgramInfo, 'code' | 'aliases'>) => (ctx && member ? ctx.accounts.filter((a) => a.memberId === member.id && isOf(a, program)) : []);

/** One line about the chosen member's account of a program, for the popup. */
export function accountNote(ctx: HouseholdContext | null | undefined, member: HouseholdMember | null, program: Pick<ProgramInfo, 'code' | 'name' | 'aliases'>): string {
  if (!ctx || !member) return '';
  const mine = accountsOf(ctx, member, program);
  const others = ctx.accounts.filter((a) => a.memberId !== member.id && isOf(a, program)).map((a) => ctx.members.find((m) => m.id === a.memberId)?.name).filter((n): n is string => !!n);
  if (!mine.length) return `${member.name} has no ${program.name} account in PointWise yet${others.length ? ` (${[...new Set(others)].join(', ')} does)` : ''}. Add it in PointWise first.`;
  const shown = mine.map((a) => (last4(a.accountLast4) ? `…${last4(a.accountLast4)}` : 'no number')).join(', ');
  return mine.length === 1 ? `Updates ${member.name}'s account (${shown}).` : `${member.name} has ${mine.length} accounts (${shown}); the page's member number decides which.`;
}

/** Words that follow "Hi," on a page without being anybody's name. */
const NOT_NAMES = new Set(['member', 'guest', 'there', 'again', 'back', 'card', 'cardmember', 'customer', 'traveler', 'traveller', 'friend', 'and', 'to', 'sign', 'welcome']);

/**
 * The first name a signed-in page greets ("Hi, Sam", "Welcome back, Sam"), checked by the server against the chosen
 * member. Only the top of the page is read; null when there is no greeting.
 */
export function detectMemberName(text: string): string | null {
  const top = text.slice(0, 3_000);
  // the greeting in any case, the name capitalised (so "Welcome to Amex" is not a name)
  const re = /\b(?:[Ww]elcome [Bb]ack|[Ww]elcome|[Hh]ello|[Hh]i|[Hh]ey|[Gg]ood (?:[Mm]orning|[Aa]fternoon|[Ee]vening))\s*,?\s+([A-Z][A-Za-z'’-]{1,30})\b/g;
  for (let m = re.exec(top); m; m = re.exec(top)) {
    const name = m[1];
    if (!NOT_NAMES.has(name.toLowerCase())) return name;
  }
  return null;
}

/** Where a refresh result is kept: per member and program. */
export const statusKey = (memberId: string | null | undefined, code: string) => `${memberId ?? '-'}:${code}`;

const CATEGORIES = new Set(['AIRLINE', 'HOTEL', 'BANK', 'OTHER']);
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined);

/** Keeps only the fields the extension uses, with sane types, and 4 characters of a number at most. */
function cleanAccount(a: HouseholdAccount): HouseholdAccount {
  const out: HouseholdAccount = { memberId: a.memberId, programCode: a.programCode, accountLast4: last4(a.accountLast4 ?? null) };
  if (typeof a.accountId === 'string') out.accountId = a.accountId;
  if (typeof a.name === 'string') out.name = a.name.slice(0, 80);
  if (typeof a.category === 'string' && CATEGORIES.has(a.category)) out.category = a.category;
  if (a.unit === 'miles' || a.unit === 'points') out.unit = a.unit;
  if (typeof a.custom === 'boolean') out.custom = a.custom;
  if (typeof a.balance === 'number' && Number.isFinite(a.balance)) out.balance = a.balance;
  if (a.lastObservedAt !== undefined) out.lastObservedAt = str(a.lastObservedAt, 40) ?? null;
  if (a.lastSource !== undefined) out.lastSource = str(a.lastSource, 20) ?? null;
  if (typeof a.needsReview === 'number') out.needsReview = a.needsReview;
  return out;
}

/** Reads the household from the member's PointWise server. */
export async function fetchHousehold(server: string, token: string, now: Date, fetchFn: typeof fetch = fetch): Promise<HouseholdContext | { error: string }> {
  try {
    const r = await fetchFn(`${server}/api/v1/loyalty/ingest/context`, { headers: { authorization: `Bearer ${token}` } });
    if (r.status === 401) return { error: 'PointWise did not accept the token. Create a new one in PointWise → Loyalty → Imports.' };
    if (r.status === 404) return { error: 'This PointWise server is too old to list household members. Update it, or capture without choosing a member.' };
    if (!r.ok) return { error: `PointWise answered ${r.status}.` };
    const body = (await r.json()) as { members?: unknown; accounts?: unknown };
    const members = (Array.isArray(body.members) ? body.members : [])
      .filter((m): m is HouseholdMember => !!m && typeof m === 'object' && typeof (m as HouseholdMember).id === 'string' && typeof (m as HouseholdMember).name === 'string')
      .map((m) => ({ id: m.id, name: m.name.slice(0, 60), role: typeof m.role === 'string' ? m.role : 'Other', isPrimary: m.isPrimary === true }));
    const accounts = (Array.isArray(body.accounts) ? body.accounts : [])
      .filter((a): a is HouseholdAccount => !!a && typeof a === 'object' && typeof (a as { memberId?: unknown }).memberId === 'string' && (typeof (a as { programCode?: unknown }).programCode === 'string' || (a as { programCode?: unknown }).programCode === null))
      .map((a) => cleanAccount(a));
    if (!members.length) return { error: 'PointWise returned no household members.' };
    return { members, accounts, loadedAt: now.toISOString() };
  } catch {
    return { error: 'Could not reach your PointWise server. Check the address, and allow access when Chrome asks.' };
  }
}
