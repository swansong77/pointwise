/**
 * The household's cards, as the member's own PointWise server lists them for the Cards extension
 * (GET /api/v1/card-extension/context, the extension token). Pure apart from the fetch, which is a parameter.
 *
 * Each card carries its member, catalog issuer and last 4 digits (5 for Amex) at most; nothing else identifies it.
 */
import { cleanMembers, type HouseholdMember } from './common/members.js';
import { lastDigits } from './capture.js';

export { memberLabel, pickMember, type HouseholdMember } from './common/members.js';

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

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : null);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** Keeps only the fields the extension uses, with sane types, and 5 digits of a card number at most. */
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
    lastStatement: ls && typeof ls.importedAt === 'string' ? { periodStart: str(ls.periodStart, 40), periodEnd: str(ls.periodEnd, 40), importedAt: ls.importedAt.slice(0, 40), ...(typeof ls.channel === 'string' ? { channel: ls.channel.slice(0, 8) } : {}) } : null,
    credits: (Array.isArray(c.credits) ? c.credits : [])
      .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && typeof (x as { benefitId?: unknown }).benefitId === 'string')
      .slice(0, 40)
      .map((x) => ({ benefitId: x.benefitId as string, name: str(x.name, 80) ?? 'Credit', usedCents: num(x.usedCents), amountCents: num(x.amountCents) })),
    offerAccountId: str(c.offerAccountId, 64),
    needsReview: num(c.needsReview),
  };
}

/** The member's cards (all of them, or at one bank). */
export const cardsOf = (ctx: CardsContext | null | undefined, member: HouseholdMember | null, issuerCode?: string) =>
  ctx && member ? ctx.cards.filter((c) => c.memberId === member.id && (!issuerCode || c.issuerCode === issuerCode)) : [];

/** Reads the household's cards from the member's PointWise server. */
export async function fetchContext(server: string, token: string, now: Date, fetchFn: typeof fetch = fetch): Promise<CardsContext | { error: string }> {
  try {
    const r = await fetchFn(`${server}/api/v1/card-extension/context`, { headers: { authorization: `Bearer ${token}` } });
    if (r.status === 401) return { error: 'PointWise did not accept the token. Create a new one in PointWise → Offers → Automation → Browser Extension (tokens made before the Cards extension only work for offers).' };
    if (r.status === 404) return { error: 'This PointWise server is too old for the Cards extension. Update it.' };
    if (!r.ok) return { error: `PointWise answered ${r.status}.` };
    const body = (await r.json()) as { members?: unknown; cards?: unknown };
    const members = cleanMembers(body.members);
    const cards = (Array.isArray(body.cards) ? body.cards : []).map((c) => (c && typeof c === 'object' ? cleanCard(c as Record<string, unknown>) : null)).filter((c): c is CardInfo => !!c);
    if (!members.length) return { error: 'PointWise returned no household members.' };
    return { members, cards, loadedAt: now.toISOString() };
  } catch {
    return { error: 'Could not reach your PointWise server. Check the address, and allow access when Chrome asks.' };
  }
}
