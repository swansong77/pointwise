// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * Sync frequency tiers. Account safety beats freshness: activity can only shorten an interval down to the tier's
 * floor (never faster than daily for any tier), risk lengthens it, and a HIGH-risk provider is manual-only.
 */
import { Frequency, Risk } from '../core/types';

const H = 1;
const DAY = 24 * H;
/** default interval and the shortest the activity score may bring it to */
export const INTERVAL_HOURS: Record<Frequency, { base: number; floor: number }> = {
  HIGH: { base: DAY, floor: DAY },
  MEDIUM: { base: 7 * DAY, floor: 3 * DAY },
  LOW: { base: 30 * DAY, floor: 7 * DAY },
};
const RISK_FACTOR: Record<Risk, number> = { LOW: 1, MEDIUM: 1.5, HIGH: Infinity };

export const demote = (f: Frequency): Frequency => (f === 'HIGH' ? 'MEDIUM' : 'LOW');

export interface FrequencyInput {
  frequency: Frequency;
  /** 0–100 from activityScore() */
  activity: number;
  risk: Risk;
  /** no activity at all for a long time: treated as LOW */
  inactive?: boolean;
  /** a temporary demotion after a threshold breach */
  override?: Frequency | null;
}

/** The effective tier after inactivity and any temporary override (the slower of the two wins). */
export function effectiveFrequency(i: Pick<FrequencyInput, 'frequency' | 'inactive' | 'override'>): Frequency {
  const order: Frequency[] = ['HIGH', 'MEDIUM', 'LOW'];
  let f = i.inactive ? 'LOW' : i.frequency;
  if (i.override && order.indexOf(i.override) > order.indexOf(f)) f = i.override;
  return f;
}

/** Hours until the next scheduled sync, or null when the provider is manual-only. */
export function intervalHours(i: FrequencyInput): number | null {
  const factor = RISK_FACTOR[i.risk];
  if (!Number.isFinite(factor)) return null;
  const { base, floor } = INTERVAL_HOURS[effectiveFrequency(i)];
  const a = Math.min(100, Math.max(0, i.activity)) / 100;
  return Math.max(floor, Math.round((base - (base - floor) * a) * factor));
}
