/** What to do this week: unused credits before they reset, enrollments, offers worth adding. Deterministic. */
import { daysLeft } from './periods';
import { offerMax, rankToAdd } from './offers';
import { CardView } from './optimize';

export interface Recommendation {
  kind: 'USE_BEFORE_RESET' | 'ENROLL' | 'ADD_OFFER' | 'USE_ADDED_OFFER';
  priority: number;
  memberId: string;
  cardId: string;
  title: string;
  valueCents: number;
  dueAt: Date | null;
  ref: string;
}

const money = (c: number) => `$${(c / 100).toFixed(c % 100 ? 2 : 0)}`;
const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`;

export function recommend(cards: readonly CardView[], now: Date): Recommendation[] {
  const out: Recommendation[] = [];
  for (const c of cards) {
    for (const b of c.benefits) {
      if (b.remainingCents <= 0) continue;
      const left = daysLeft({ start: now, end: b.periodEnd }, now);
      if (b.enrollmentRequired && !b.enrolled) out.push({ kind: 'ENROLL', priority: 60, memberId: c.memberId, cardId: c.id, title: `${c.memberName}: enroll in ${b.definition.name} on the ${c.label}; nothing counts until you do`, valueCents: b.remainingCents, dueAt: b.periodEnd, ref: b.instanceId });
      else if (left <= 14) out.push({ kind: 'USE_BEFORE_RESET', priority: 70 - left, memberId: c.memberId, cardId: c.id, title: `${c.memberName}: ${money(b.remainingCents)} ${b.definition.name} on the ${c.label} resets in ${days(left)}`, valueCents: b.remainingCents, dueAt: b.periodEnd, ref: b.instanceId });
    }
    for (const o of c.offers.filter((x) => x.state === 'ADDED' && x.expiresAt && x.expiresAt > now)) {
      const left = daysLeft({ start: now, end: o.expiresAt! }, now);
      if (left <= 7) out.push({ kind: 'USE_ADDED_OFFER', priority: 50 - left, memberId: c.memberId, cardId: c.id, title: `${c.memberName}: the added "${o.title}" offer ends in ${days(left)}`, valueCents: offerMax(o), dueAt: o.expiresAt, ref: o.id });
    }
    for (const o of rankToAdd(c.offers, now).slice(0, 3)) out.push({ kind: 'ADD_OFFER', priority: 20, memberId: c.memberId, cardId: c.id, title: `${c.memberName}: add "${o.title}" to the ${c.label}`, valueCents: offerMax(o), dueAt: o.expiresAt, ref: o.id });
  }
  return out.sort((a, b) => b.priority - a.priority || b.valueCents - a.valueCents);
}
