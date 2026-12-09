/**
 * Household optimization: for one merchant, purchase, subscription, travel booking or household expense, which card
 * (whose card), which benefit and which offer give the most. Deterministic; the reason is written out.
 *
 * value = benefit still left this period that this purchase would use
 *       + an added offer it qualifies for (an available one counts too, flagged "add it first")
 *       + points earned × planning value
 */
import { EARN } from '../core/catalog';
import { appliesTo, MatchableDefinition } from './matching';
import { offerValue, OfferTerms } from './offers';

export type PurposeKind = 'PURCHASE' | 'SUBSCRIPTION' | 'TRAVEL' | 'EXPENSE' | 'MERCHANT';

export interface OptimizeInput {
  merchant: string;
  category?: string | null;
  amountCents: number;
  kind?: PurposeKind;
}

export interface CardView {
  id: string;
  memberId: string;
  memberName: string;
  product: string;
  label: string;
  benefits: Array<{ instanceId: string; definition: MatchableDefinition; remainingCents: number; enrolled: boolean; enrollmentRequired: boolean; periodEnd: Date }>;
  offers: Array<OfferTerms & { id: string; merchant: string; title: string; state: 'AVAILABLE' | 'ADDED' | 'USED' | 'EXPIRED' | 'REMOVED'; expiresAt: Date | null }>;
}

export interface Option {
  cardId: string;
  memberId: string;
  memberName: string;
  card: string;
  totalCents: number;
  benefit: { instanceId: string; name: string; cents: number; needsEnrollment: boolean } | null;
  offer: { id: string; title: string; cents: number; needsAdding: boolean } | null;
  earnCents: number;
  reason: string;
}

const money = (c: number) => `$${(c / 100).toFixed(c % 100 ? 2 : 0)}`;
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const merchantMatch = (offerMerchant: string, merchant: string) => {
  const a = norm(offerMerchant);
  const b = norm(merchant);
  return !!a && !!b && (a === b || a.includes(b) || b.includes(a));
};
const CATEGORY_OF_KIND: Partial<Record<PurposeKind, string>> = { TRAVEL: 'travel', SUBSCRIPTION: 'subscription' };

export function optimize(input: OptimizeInput, cards: readonly CardView[], now = new Date()): Option[] {
  const category = input.category ?? CATEGORY_OF_KIND[input.kind ?? 'PURCHASE'] ?? null;
  const out: Option[] = [];
  for (const c of cards) {
    // benefit: the matching one that covers the most of this purchase
    const bens = c.benefits.filter((b) => b.remainingCents > 0 && appliesTo(b.definition, input.merchant, category));
    const ben = bens.sort((a, b) => Math.min(b.remainingCents, input.amountCents) - Math.min(a.remainingCents, input.amountCents))[0];
    const benCents = ben ? Math.min(ben.remainingCents, input.amountCents) : 0;
    // offer: added beats available at equal value; exclude offers already past expiresAt
    const offs = c.offers
      .filter((o) => (o.state === 'ADDED' || o.state === 'AVAILABLE') && (!o.expiresAt || o.expiresAt > now) && merchantMatch(o.merchant, input.merchant))
      .map((o) => ({ o, cents: offerValue(o, input.amountCents), added: o.state === 'ADDED' }))
      .filter((x) => x.cents > 0)
      .sort((a, b) => b.cents - a.cents || Number(b.added) - Number(a.added));
    const off = offs[0];
    const earn = EARN[c.product] ?? { cpp: 1, rates: { other: 1 } };
    const rate: number = (category ? earn.rates[category] : undefined) ?? earn.rates.other ?? 1;
    const earnCents = Math.round(((input.amountCents - benCents) / 100) * rate * earn.cpp);
    const total = benCents + (off?.cents ?? 0) + earnCents;
    const parts: string[] = [];
    if (ben) parts.push(`${money(benCents)} ${ben.definition.name} left${ben.enrollmentRequired && !ben.enrolled ? ' (enroll first)' : ''}`);
    if (off) parts.push(`${money(off.cents)} offer "${off.o.title}"${off.added ? ' added' : ' (add it first)'}`);
    parts.push(`${rate}x points ≈ ${money(earnCents)}`);
    out.push({
      cardId: c.id,
      memberId: c.memberId,
      memberName: c.memberName,
      card: c.label,
      totalCents: total,
      benefit: ben ? { instanceId: ben.instanceId, name: ben.definition.name, cents: benCents, needsEnrollment: ben.enrollmentRequired && !ben.enrolled } : null,
      offer: off ? { id: off.o.id, title: off.o.title, cents: off.cents, needsAdding: !off.added } : null,
      earnCents,
      reason: `Use ${c.memberName}'s ${c.label}: ${parts.join(' + ')}`,
    });
  }
  // ties: fewer things to do first (no enrollment, no adding)
  const todo = (o: Option) => Number(!!o.benefit?.needsEnrollment) + Number(!!o.offer?.needsAdding);
  return out.sort((a, b) => b.totalCents - a.totalCents || todo(a) - todo(b));
}
