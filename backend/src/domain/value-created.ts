/**
 * Value Created score (pure): every dollar of value PointWise has helped the household capture, as dated events —
 * offer savings, card credits used, certificates redeemed, points redeemed and earned, points kept from expiring,
 * annual fees saved by a product change, and cash back earned — summed for lifetime, this year, this month, the
 * household and each member, with a month-by-month series.
 *
 * Points earned are counted at a lower weight than value realised: they are potential, not yet spent.
 */

export type ValueComponent = 'OFFERS' | 'CREDITS' | 'CERTIFICATES_REDEEMED' | 'POINTS_REDEEMED' | 'POINTS_PRESERVED' | 'FEES_SAVED' | 'CASHBACK' | 'POINTS_EARNED';

export const COMPONENT_LABEL: Record<ValueComponent, string> = {
  OFFERS: 'Merchant offers',
  CREDITS: 'Card credits used',
  CERTIFICATES_REDEEMED: 'Certificates redeemed',
  POINTS_REDEEMED: 'Points redeemed',
  POINTS_PRESERVED: 'Points kept from expiring',
  FEES_SAVED: 'Annual fees saved',
  CASHBACK: 'Cash back earned',
  POINTS_EARNED: 'Points earned',
};

/** How much of each component counts toward the score. Earned points are potential value, so half. */
export const COMPONENT_WEIGHT: Record<ValueComponent, number> = { OFFERS: 1, CREDITS: 1, CERTIFICATES_REDEEMED: 1, POINTS_REDEEMED: 1, POINTS_PRESERVED: 1, FEES_SAVED: 1, CASHBACK: 1, POINTS_EARNED: 0.5 };

export interface ValueEvent {
  component: ValueComponent;
  date: Date;
  /** null when the value belongs to the whole household (e.g. an offer on no particular member's card) */
  member: string | null;
  cents: number;
  label?: string;
}

export interface ValueTotals {
  totalCents: number;
  byComponent: Array<{ component: ValueComponent; label: string; cents: number }>;
}

export interface ValueCreated {
  lifetime: ValueTotals;
  /** this calendar year */
  annual: ValueTotals;
  /** this calendar month */
  monthly: ValueTotals;
  /** the last twelve months, oldest first */
  byMonth: Array<{ month: string; cents: number }>;
  household: ValueTotals;
  perMember: Array<{ member: string; totalCents: number; byComponent: ValueTotals['byComponent'] }>;
  /** the largest single items, for "where it came from" */
  top: Array<{ component: ValueComponent; label: string; member: string | null; date: Date; cents: number }>;
  notes: string[];
}

const ym = (d: Date) => d.toISOString().slice(0, 7);
const weighted = (e: ValueEvent) => Math.round(Math.max(0, e.cents) * COMPONENT_WEIGHT[e.component]);

function totals(events: ValueEvent[]): ValueTotals {
  const by = new Map<ValueComponent, number>();
  for (const e of events) by.set(e.component, (by.get(e.component) ?? 0) + weighted(e));
  const byComponent = (Object.keys(COMPONENT_LABEL) as ValueComponent[]).map((c) => ({ component: c, label: COMPONENT_LABEL[c], cents: by.get(c) ?? 0 })).filter((x) => x.cents > 0).sort((a, b) => b.cents - a.cents);
  return { totalCents: byComponent.reduce((s, x) => s + x.cents, 0), byComponent };
}

export function valueCreated(events: ValueEvent[], now: Date): ValueCreated {
  const valid = events.filter((e) => e.cents > 0 && e.date.getTime() <= now.getTime());
  const year = now.getUTCFullYear();
  const month = ym(now);
  const months: ValueCreated['byMonth'] = [];
  for (let i = 11; i >= 0; i--) {
    const m = ym(new Date(Date.UTC(year, now.getUTCMonth() - i, 1)));
    months.push({ month: m, cents: valid.filter((e) => ym(e.date) === m).reduce((s, e) => s + weighted(e), 0) });
  }
  const names = [...new Set(valid.map((e) => e.member).filter((m): m is string => !!m))];
  const perMember = names
    .map((member) => {
      const t = totals(valid.filter((e) => e.member === member));
      return { member, totalCents: t.totalCents, byComponent: t.byComponent };
    })
    .sort((a, b) => b.totalCents - a.totalCents);
  const shared = valid.filter((e) => !e.member);
  if (shared.length) {
    const t = totals(shared);
    perMember.push({ member: 'Household (shared)', totalCents: t.totalCents, byComponent: t.byComponent });
  }
  const lifetime = totals(valid);
  return {
    lifetime,
    annual: totals(valid.filter((e) => e.date.getUTCFullYear() === year)),
    monthly: totals(valid.filter((e) => ym(e.date) === month)),
    byMonth: months,
    household: lifetime,
    perMember,
    top: [...valid]
      .sort((a, b) => weighted(b) - weighted(a))
      .slice(0, 10)
      .map((e) => ({ component: e.component, label: e.label ?? COMPONENT_LABEL[e.component], member: e.member, date: e.date, cents: weighted(e) })),
    notes: ['Points earned count at half their value: they are not spent yet.', 'Cash back is dated by its last update.'],
  };
}

// ───────────── turning records into events ─────────────

export interface PointsEvent {
  kind: string;
  points: number;
  balanceAfter: number;
  occurredAt: Date;
}

/**
 * Points kept from expiring: on an activity-based program, an earn that came when the balance was within
 * `windowDays` of its predicted expiry reset the clock, so the balance before it was preserved.
 */
export function preservedEvents(
  account: { member: string; program: string; centsPerPoint: number; policyType: string; policyMonths: number | null },
  events: PointsEvent[],
  windowDays = 90,
): ValueEvent[] {
  if (account.policyType !== 'ACTIVITY' || !account.policyMonths) return [];
  const sorted = [...events].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
  const out: ValueEvent[] = [];
  let lastActivity: Date | null = null;
  const ACTIVITY = new Set(['EARN', 'BONUS', 'PURCHASE', 'REDEEM', 'TRANSFER_IN', 'TRANSFER_OUT']);
  const RESET = new Set(['EARN', 'BONUS', 'PURCHASE', 'TRANSFER_IN']);
  for (const e of sorted) {
    if (lastActivity && RESET.has(e.kind)) {
      const expires = new Date(Date.UTC(lastActivity.getUTCFullYear(), lastActivity.getUTCMonth() + account.policyMonths, lastActivity.getUTCDate()));
      const daysLeft = (expires.getTime() - e.occurredAt.getTime()) / 86_400_000;
      const before = e.balanceAfter - e.points;
      if (daysLeft >= 0 && daysLeft <= windowDays && before > 0) out.push({ component: 'POINTS_PRESERVED', date: e.occurredAt, member: account.member, cents: Math.round(before * account.centsPerPoint), label: `${account.program}: ${before.toLocaleString('en-US')} points kept` });
    }
    if (ACTIVITY.has(e.kind)) lastActivity = e.occurredAt;
  }
  return out;
}

/** A product change to a card with a lower annual fee saves the difference every year since. */
export function feeSavedEvents(change: { member: string | null; from: string; to: string; fromFeeCents: number; toFeeCents: number; changedOn: Date }, now: Date): ValueEvent[] {
  const diff = change.fromFeeCents - change.toFeeCents;
  if (diff <= 0) return [];
  const out: ValueEvent[] = [];
  for (let y = 0; ; y++) {
    const d = new Date(Date.UTC(change.changedOn.getUTCFullYear() + y, change.changedOn.getUTCMonth(), change.changedOn.getUTCDate()));
    if (d > now || y > 50) break;
    out.push({ component: 'FEES_SAVED', date: d, member: change.member, cents: diff, label: `${change.from} → ${change.to}` });
  }
  return out;
}
