/**
 * Unified household context for PointWise Companion (Loyalty accounts + Cards & Offers).
 */
import { cleanMembers, memberLabel, pickMember, type HouseholdMember } from './common/members.js';
import { lastDigits } from './cards-capture.js';
import type { ProgramInfo } from './loyalty-capture.js';

export { memberLabel, pickMember, type HouseholdMember };

export interface HouseholdAccount {
  memberId: string;
  programCode: string | null;
  accountLast4: string | null;
  accountId?: string;
  name?: string;
  category?: 'AIRLINE' | 'HOTEL' | 'BANK' | 'OTHER';
  unit?: 'miles' | 'points';
  custom?: boolean;
  balance?: number;
  lastObservedAt?: string | null;
  lastSource?: string | null;
  needsReview?: number;
  autoLogin?: boolean;
}

export interface LoyaltyHouseholdContext {
  members: HouseholdMember[];
  accounts: HouseholdAccount[];
  loadedAt: string;
}

export interface CreditProgress {
  benefitId: string;
  name: string;
  usedCents: number;
  amountCents: number;
}

export interface CardInfo {
  walletCardId: string;
  memberId: string | null;
  name: string;
  issuerCode: string | null;
  issuerName: string;
  lastFour: string | null;
  lastStatement: { periodStart: string | null; periodEnd: string | null; importedAt: string; channel?: string } | null;
  credits: CreditProgress[];
  offerAccountId: string | null;
  needsReview: number;
}

export interface CardsContext {
  members: HouseholdMember[];
  cards: CardInfo[];
  loadedAt: string;
}

export interface MemberFields {
  householdMemberId: string;
  householdMemberRole: string;
}

export const memberFields = (m: HouseholdMember): MemberFields => ({ householdMemberId: m.id, householdMemberRole: m.role });

export function defaultMember(ctx: { members: HouseholdMember[] } | null | undefined, savedId: string | null | undefined): HouseholdMember | null {
  if (!ctx?.members.length) return null;
  return ctx.members.find((m) => m.id === savedId) ?? ctx.members.find((m) => m.isPrimary) ?? ctx.members[0];
}

const last4 = (s: string | null) => (s ? s.replace(/[^a-z0-9]/gi, '').slice(-4) || null : null);

export const isOf = (a: Pick<HouseholdAccount, 'programCode'>, program: Pick<ProgramInfo, 'code' | 'aliases'>) =>
  !!a.programCode && (a.programCode === program.code || !!program.aliases?.includes(a.programCode));

export const accountsOf = (ctx: LoyaltyHouseholdContext | null | undefined, member: HouseholdMember | null, program: Pick<ProgramInfo, 'code' | 'aliases'>) =>
  ctx && member ? ctx.accounts.filter((a) => a.memberId === member.id && isOf(a, program)) : [];

export const cardsOf = (ctx: CardsContext | null | undefined, member: HouseholdMember | null, issuerCode?: string) =>
  ctx && member ? ctx.cards.filter((c) => c.memberId === member.id && (!issuerCode || c.issuerCode === issuerCode)) : [];

export function accountNote(ctx: LoyaltyHouseholdContext | null | undefined, member: HouseholdMember | null, program: Pick<ProgramInfo, 'code' | 'name' | 'aliases'>): string {
  if (!ctx || !member) return '';
  const mine = accountsOf(ctx, member, program);
  if (!mine.length) return `${member.name} has no ${program.name} account in PointWise yet.`;
  const shown = mine.map((a) => (last4(a.accountLast4) ? `…${last4(a.accountLast4)}` : 'no number')).join(', ');
  return mine.length === 1 ? `Updates ${member.name}'s account (${shown}).` : `${member.name} has ${mine.length} accounts (${shown}).`;
}

const NOT_NAMES = new Set(['member', 'guest', 'there', 'again', 'back', 'card', 'cardmember', 'customer', 'traveler', 'traveller', 'friend', 'and', 'to', 'sign', 'welcome']);

export function detectMemberName(text: string): string | null {
  const top = text.slice(0, 3_000);
  const re = /\b(?:[Ww]elcome [Bb]ack|[Ww]elcome|[Hh]ello|[Hh]i|[Hh]ey|[Gg]ood (?:[Mm]orning|[Aa]fternoon|[Ee]vening))\s*,?\s+([A-Z][A-Za-z'’-]{1,30})\b/g;
  for (let m = re.exec(top); m; m = re.exec(top)) {
    const name = m[1];
    if (!NOT_NAMES.has(name.toLowerCase())) return name;
  }
  return null;
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : null);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export function cleanCard(c: Record<string, unknown>): CardInfo | null {
  if (typeof c.walletCardId !== 'string') return null;
  const ls = c.lastStatement as Record<string, unknown> | null | undefined;
  return {
    walletCardId: c.walletCardId,
    memberId: str(c.memberId, 64),
    name: str(c.name, 80) ?? 'Card',
    issuerCode: str(c.issuerCode, 40),
    issuerName: str(c.issuerName, 80) ?? '',
    lastFour: lastDigits(str(c.lastFour, 40)),
    lastStatement: ls && typeof ls.importedAt === 'string' ? { periodStart: str(ls.periodStart, 40), periodEnd: str(ls.periodEnd, 40), importedAt: ls.importedAt.slice(0, 40) } : null,
    credits: (Array.isArray(c.credits) ? c.credits : [])
      .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && typeof (x as { benefitId?: unknown }).benefitId === 'string')
      .slice(0, 40)
      .map((x) => ({ benefitId: x.benefitId as string, name: str(x.name, 80) ?? 'Credit', usedCents: num(x.usedCents), amountCents: num(x.amountCents) })),
    offerAccountId: str(c.offerAccountId, 64),
    needsReview: num(c.needsReview),
  };
}

export async function fetchLoyaltyHousehold(server: string, token: string, now: Date, fetchFn: typeof fetch = fetch): Promise<LoyaltyHouseholdContext | { error: string }> {
  try {
    const r = await fetchFn(`${server}/api/v1/loyalty/ingest/context`, { headers: { authorization: `Bearer ${token}` } });
    if (r.status === 401) return { error: 'PointWise did not accept the token. Create a Companion token in Settings → Integrations.' };
    if (!r.ok) return { error: `PointWise answered ${r.status}.` };
    const body = (await r.json()) as { members?: unknown; accounts?: unknown };
    const members = cleanMembers(body.members);
    const accounts = Array.isArray(body.accounts) ? (body.accounts as HouseholdAccount[]) : [];
    return { members, accounts, loadedAt: now.toISOString() };
  } catch {
    return { error: 'Could not reach your PointWise server.' };
  }
}

export async function fetchCardsContext(server: string, token: string, now: Date, fetchFn: typeof fetch = fetch): Promise<CardsContext | { error: string }> {
  try {
    const r = await fetchFn(`${server}/api/v1/card-extension/context`, { headers: { authorization: `Bearer ${token}` } });
    if (r.status === 401) return { error: 'PointWise did not accept the token. Create a Companion token in Settings → Integrations.' };
    if (!r.ok) return { error: `PointWise answered ${r.status}.` };
    const body = (await r.json()) as { members?: unknown; cards?: unknown };
    const members = cleanMembers(body.members);
    const cards = (Array.isArray(body.cards) ? body.cards : []).map((c) => (c && typeof c === 'object' ? cleanCard(c as Record<string, unknown>) : null)).filter((c): c is CardInfo => !!c);
    if (!members.length) return { error: 'PointWise returned no household members.' };
    return { members, cards, loadedAt: now.toISOString() };
  } catch {
    return { error: 'Could not reach your PointWise server.' };
  }
}
