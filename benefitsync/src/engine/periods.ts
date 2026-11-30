/**
 * Benefit periods. All in UTC; `end` is exclusive (the first instant of the next period).
 *   MONTHLY      calendar month           QUARTERLY   Jan/Apr/Jul/Oct
 *   SEMIANNUAL   Jan–Jun and Jul–Dec      ANNUAL      calendar year
 *   CARDMEMBER_YEAR  from the account anniversary (a Feb 29 anniversary falls on Feb 28 in other years)
 *   ONE_TIME     from the anniversary (or the start of time) with no end
 */
import { Schedule } from '../core/types';

export interface Period {
  start: Date;
  end: Date;
}

const utc = (y: number, m: number, d = 1) => new Date(Date.UTC(y, m, d));
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
const FAR = utc(9999, 0);

function anniversaryIn(year: number, ann: Date): Date {
  const m = ann.getUTCMonth();
  return utc(year, m, Math.min(ann.getUTCDate(), daysIn(year, m)));
}

export function periodFor(schedule: Schedule, at: Date, anniversary?: Date | null): Period {
  const y = at.getUTCFullYear();
  const m = at.getUTCMonth();
  switch (schedule) {
    case 'MONTHLY':
      return { start: utc(y, m), end: utc(y, m + 1) };
    case 'QUARTERLY': {
      const q = Math.floor(m / 3) * 3;
      return { start: utc(y, q), end: utc(y, q + 3) };
    }
    case 'SEMIANNUAL': {
      const h = m < 6 ? 0 : 6;
      return { start: utc(y, h), end: utc(y, h + 6) };
    }
    case 'ANNUAL':
      return { start: utc(y, 0), end: utc(y + 1, 0) };
    case 'CARDMEMBER_YEAR': {
      if (!anniversary) return { start: utc(y, 0), end: utc(y + 1, 0) };
      const thisYear = anniversaryIn(y, anniversary);
      const start = at >= thisYear ? thisYear : anniversaryIn(y - 1, anniversary);
      return { start, end: anniversaryIn(start.getUTCFullYear() + 1, anniversary) };
    }
    case 'ONE_TIME':
      return { start: anniversary ?? utc(1970, 0), end: FAR };
  }
}

/** The period after this one. */
export const nextPeriod = (schedule: Schedule, p: Period, anniversary?: Date | null): Period | null => (schedule === 'ONE_TIME' ? null : periodFor(schedule, p.end, anniversary));

/** The value for a period: an override keyed by month number ("12" = December) when there is one. */
export function valueFor(valueCents: number, overrides: Record<string, number> | null | undefined, p: Period): number {
  const o = overrides?.[String(p.start.getUTCMonth() + 1)];
  return typeof o === 'number' && o >= 0 ? o : valueCents;
}

/** Whole days left until the period ends (0 on the last day). */
export const daysLeft = (p: Period, now: Date) => Math.max(0, Math.ceil((p.end.getTime() - now.getTime()) / 86_400_000) - 1);
