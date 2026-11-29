/**
 * Items the daily agenda leaves out because they are not for today: membership renewals, elite status that needs requalifying, and fee
 * decisions a year out. They feed the Action Center's quarterly and annual lists (pure).
 */
import type { PlanItem } from './copilot-plan';

type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Obj) : {});
const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const str = (x: unknown): string => (typeof x === 'string' ? x : '');
const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const usd = (c: number) => '$' + Math.round(c / 100).toLocaleString('en-US');
const day = (x: unknown): string => {
  const d = typeof x === 'string' || x instanceof Date ? new Date(x) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : '';
};
const word = (k: string) => k.toLowerCase().replace(/_/g, ' ');
const base = (): Pick<PlanItem, 'assumptions' | 'factors' | 'calls' | 'horizon'> => ({ assumptions: [], factors: [], calls: [], horizon: 'LATER' });

/** Global Entry, CLEAR, lounge memberships coming up for renewal in the next year */
export function membershipItems(rows: unknown, now: Date, withinDays = 366): PlanItem[] {
  void now;
  return arr(rows)
    .map(obj)
    .filter((m) => {
      const d = num(obj(m.view).daysLeft);
      return d != null && d <= withinDays && str(obj(m.view).state) !== 'NO_DATE';
    })
    .slice(0, 5)
    .map((m) => {
      const v = obj(m.view);
      const d = num(v.daysLeft) as number;
      const value = num(m.annualValueCents) ?? 0;
      const credit = str(m.creditSuggestion);
      return {
        ...base(),
        id: 'membership:' + str(m.id),
        lens: 'LOYALTY' as const,
        title: d < 0 ? `${word(str(m.kind))} membership has expired` : `${word(str(m.kind))} membership ${d <= 1 ? 'ends' : 'renews'} in ${d} days`,
        recommendation: v.renewalEligible === true ? `Renew now.${credit ? ' ' + credit : ''}` : `Renewal opens closer to ${day(m.expiresAt ?? m.renewalAt)}.`,
        reason: value > 0 ? `It is worth about ${usd(value)} a year to you.` : 'It lapses if it is not renewed.',
        evidence: [`Memberships: ${str(v.headline) || 'expiry recorded'}`],
        expectedValueCents: value || null,
        risks: d <= 14 ? ['Some renewals take weeks to process.'] : [],
        confidence: 80,
        href: '/loyalty',
        facts: { kind: 'MEMBERSHIP_RENEWAL', subject: word(str(m.kind)), member: str(m.member) || undefined, amountCents: value || undefined, daysLeft: d },
        priority: 5,
      };
    });
}

/** Elite status that is in progress but not yet kept, or at risk of lapsing */
export function statusItems(rows: unknown): PlanItem[] {
  return arr(rows)
    .map(obj)
    .filter((s) => s.current !== false && s.maintained !== true && ['HIGH', 'MEDIUM', 'EXPIRED'].includes(str(obj(s.view).risk)))
    .slice(0, 4)
    .map((s) => {
      const v = obj(s.view);
      const d = num(v.daysLeft);
      const value = num(s.valueCents) ?? 0;
      const actions = arr(v.actions).map(str);
      return {
        ...base(),
        id: 'status:' + str(s.id),
        lens: 'LOYALTY' as const,
        title: `${str(s.program)} ${str(s.level)} status: ${num(v.pct) != null ? `${num(v.pct)}% there` : 'in progress'}`,
        recommendation: actions[0] || str(v.headline) || 'Check what is still needed to qualify.',
        reason: value > 0 ? `The status is worth about ${usd(value)} a year.` : 'It lapses unless it is requalified.',
        evidence: [`Elite status: ${str(v.headline)}`],
        expectedValueCents: value || null,
        risks: ['Qualification rules can change.'],
        confidence: 65,
        href: '/loyalty',
        facts: { kind: 'STATUS_REQUAL', program: str(s.program) || undefined, member: str(s.member) || undefined, amountCents: value || undefined, daysLeft: d ?? undefined, verdict: str(v.risk).toLowerCase() },
        priority: 6,
      };
    });
}

// ───────────── loyalty tracker items ─────────────

export interface ExpiringThing {
  type: string;
  label: string;
  owner: string;
  daysLeft: number;
  valueCents: number;
  refId: string;
}

/** Travel credits (TravelBank, vouchers, future-flight credits) that lapse within four months. */
export function travelCreditItems(items: ExpiringThing[]): PlanItem[] {
  return items
    .filter((i) => i.type === 'TRAVEL_CREDIT' && i.daysLeft >= 0 && i.daysLeft <= 120)
    .slice(0, 4)
    .map((i) => ({
      ...base(),
      id: 'travel-credit:' + i.refId,
      lens: 'TRAVEL' as const,
      horizon: i.daysLeft <= 7 ? ('WEEK' as const) : i.daysLeft <= 30 ? ('MONTH' as const) : ('LATER' as const),
      title: `${i.owner}'s ${i.label} expires in ${i.daysLeft} day${i.daysLeft === 1 ? '' : 's'}`,
      recommendation: 'Book a flight that uses it, or ask the airline whether it can be extended.',
      reason: `${usd(i.valueCents)} is lost if it is not used.`,
      evidence: [`Expiration dashboard: ${i.label}, ${i.daysLeft} days left`],
      expectedValueCents: i.valueCents,
      risks: ['Some credits can only be used by the person they were issued to.'],
      confidence: 85,
      href: '/certificates/travel-credits',
      facts: { kind: 'TRAVEL_CREDIT_EXPIRING', subject: i.label, member: i.owner, amountCents: i.valueCents, daysLeft: i.daysLeft },
      priority: 7,
    }));
}

/** Cash back that expires, or a balance large enough to cash out. */
export function cashbackItems(rows: Array<{ id: string; site: string; member: string; balanceCents: number; pendingCents: number; expiresAt: Date | null }>, now: Date, payoutCents = 5000): PlanItem[] {
  const out: PlanItem[] = [];
  for (const c of rows) {
    const daysLeft = c.expiresAt ? Math.ceil((c.expiresAt.getTime() - now.getTime()) / 86_400_000) : null;
    const expiring = daysLeft != null && daysLeft >= 0 && daysLeft <= 90 && c.balanceCents > 0;
    if (!expiring && c.balanceCents < payoutCents) continue;
    out.push({
      ...base(),
      id: 'cashback:' + c.id,
      lens: 'OFFER' as const,
      title: expiring ? `${c.member}'s ${c.site} cash back expires in ${daysLeft} days` : `${c.member} has ${usd(c.balanceCents)} of ${c.site} cash back`,
      recommendation: expiring ? 'Request the payout now, or make a qualifying purchase if the site requires activity.' : 'Request a payout, or check the date of the next automatic one.',
      reason: expiring ? `${usd(c.balanceCents)} is lost if it expires.` : 'Cash sitting in a portal earns nothing and can be lost if the account goes inactive.',
      evidence: [`Cash back: ${usd(c.balanceCents)} available${c.pendingCents ? `, ${usd(c.pendingCents)} pending` : ''}`],
      expectedValueCents: c.balanceCents,
      risks: [],
      confidence: 80,
      href: '/cashback',
      facts: { kind: 'CASHBACK_PAYOUT', subject: c.site, member: c.member, amountCents: c.balanceCents, ...(daysLeft != null ? { daysLeft } : {}) },
      priority: expiring ? 6 : 3,
    });
  }
  return out.slice(0, 4);
}

/** A certificate that is not urgent yet but has a qualifying hotel already: plan the stay before it becomes urgent. */
export function certificateUseItems(ops: Array<{ certId: string; name: string; member: string; daysLeft: number | null; valueCents: number; hotel: string | null; message: string }>): PlanItem[] {
  return ops
    .filter((o) => o.hotel && (o.daysLeft == null || o.daysLeft > 90))
    .slice(0, 3)
    .map((o) => ({
      ...base(),
      id: 'cert-use:' + o.certId,
      lens: 'TRAVEL' as const,
      title: `Use ${o.member}'s ${o.name} at ${o.hotel}`,
      recommendation: o.message,
      reason: `It is worth about ${usd(o.valueCents)} there; booking early gets the best award availability.`,
      evidence: [`Certificate opportunities: ${o.name}`],
      expectedValueCents: o.valueCents || null,
      risks: ['Free night availability changes; check the hotel before planning around it.'],
      confidence: 70,
      href: '/certificates/opportunities',
      facts: { kind: 'CERTIFICATE_USE', subject: o.name, member: o.member, amountCents: o.valueCents || undefined, ...(o.daysLeft != null ? { daysLeft: o.daysLeft } : {}) },
      priority: 4,
    }));
}

/** A saved trip that needs a points transfer: say which, and from whom, before the trip gets close. */
export function transferItems(trips: Array<{ id: string; destination: string; daysToTrip: number; step: { text: string; member: string | null; points: number | null; valueCents: number } | null }>): PlanItem[] {
  return trips
    .filter((t) => t.step && t.daysToTrip >= 0 && t.daysToTrip <= 180)
    .slice(0, 3)
    .map((t) => ({
      ...base(),
      id: 'transfer:' + t.id,
      lens: 'TRAVEL' as const,
      title: `Points transfer for your trip to ${t.destination}`,
      recommendation: t.step!.text,
      reason: `Covers about ${usd(t.step!.valueCents)} of flights with points the household already holds.`,
      evidence: [`Redemption plan for ${t.destination}`],
      expectedValueCents: t.step!.valueCents || null,
      risks: ['Transfers usually cannot be undone: confirm award space before transferring.'],
      confidence: 60,
      href: '/planning',
      facts: { kind: 'TRANSFER_RECOMMENDED', subject: t.destination, member: t.step!.member ?? undefined, points: t.step!.points ?? undefined, amountCents: t.step!.valueCents || undefined, daysLeft: t.daysToTrip },
      priority: 5,
    }));
}
