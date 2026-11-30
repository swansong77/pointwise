// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * Program risk classification. LOW: official API (or reading the member's own mailbox). MEDIUM: browser automation
 * with a stable sign-in, or an API that throttles. HIGH: frequent CAPTCHAs, throttling or MFA — manual-only by default.
 * An operator override always wins. Too little history (< 5 syncs) never raises the class.
 */
import { Risk, Tier } from '../core/types';
import { Rates } from './health';

export const MIN_SAMPLE = 5;

export function riskClass(tier: Tier, r: Rates | null, override?: Risk | null): Risk {
  if (override) return override;
  const base: Risk = tier === 'AGENT' ? 'MEDIUM' : 'LOW';
  if (!r || r.syncs < MIN_SAMPLE) return base;
  const hostile = r.captchaRate >= 0.1 || r.throttleRate >= 0.2 || r.mfaRate >= 0.3;
  if (tier === 'AGENT') return hostile ? 'HIGH' : 'MEDIUM';
  if (tier === 'API') return r.throttleRate >= 0.2 ? 'MEDIUM' : 'LOW';
  return 'LOW';
}
