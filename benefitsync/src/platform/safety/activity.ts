// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/** Account activity scoring: how much a fresher balance is worth right now. 0 (nothing happening) – 100. */
export interface ActivityInput {
  now: Date;
  lastBalanceChangeAt?: Date | null;
  /** transactions or earn/burn events seen in the last 30 days */
  recentTransactions?: number;
  upcomingTravelAt?: Date | null;
  nearestCertificateExpiry?: Date | null;
  statusExpiry?: Date | null;
  pointsExpiry?: Date | null;
  lastMemberActiveAt?: Date | null;
}

const days = (from: Date, to: Date | null | undefined) => (to ? (to.getTime() - from.getTime()) / 86_400_000 : null);
const within = (d: number | null, max: number) => d !== null && d >= 0 && d <= max;
const ago = (d: number | null, max: number) => d !== null && d <= 0 && -d <= max;

export function activityScore(i: ActivityInput): number {
  let s = 0;
  const changed = days(i.now, i.lastBalanceChangeAt);
  if (ago(changed, 7)) s += 25;
  else if (ago(changed, 30)) s += 15;
  const tx = i.recentTransactions ?? 0;
  if (tx >= 5) s += 20;
  else if (tx >= 1) s += 15;
  const travel = days(i.now, i.upcomingTravelAt);
  if (within(travel, 14)) s += 30;
  else if (within(travel, 60)) s += 15;
  const cert = days(i.now, i.nearestCertificateExpiry);
  if (within(cert, 30)) s += 25;
  else if (within(cert, 60)) s += 15;
  else if (within(cert, 90)) s += 10;
  const expiry = [i.statusExpiry, i.pointsExpiry].map((d) => days(i.now, d)).filter((d): d is number => d !== null && d >= 0);
  const soonest = expiry.length ? Math.min(...expiry) : null;
  if (within(soonest, 30)) s += 20;
  else if (within(soonest, 90)) s += 10;
  if (ago(days(i.now, i.lastMemberActiveAt), 7)) s += 10;
  return Math.min(100, s);
}

/** Nothing changed for a year, the member has not been around for 90 days and nothing is coming up. */
export function isInactive(i: ActivityInput, everSucceeded = true): boolean {
  // a connection that has not read anything yet is new, not dormant: it keeps its program's normal schedule (treating
  // it as inactive put a just-connected account's first scheduled run weeks away)
  if (!everSucceeded) return false;
  const changed = days(i.now, i.lastBalanceChangeAt);
  const seen = days(i.now, i.lastMemberActiveAt);
  return (changed === null || changed < -365) && (seen === null || seen < -90) && activityScore(i) === 0;
}
