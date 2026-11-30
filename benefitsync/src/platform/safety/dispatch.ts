// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * Distributed scheduling. Load on a provider is spread out: each link gets a random window inside its interval,
 * a batch is shuffled, concurrency is capped (global, per provider, per member) and starts against one provider
 * are at least `minGapMs` apart. Nothing is ever dispatched in a burst.
 */
export type Rng = () => number;

/** mulberry32: a small seeded generator, so tests and replays are reproducible */
export function seededRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Next run inside [interval, 1.25 × interval]: randomised, and never sooner than the interval. */
export function nextWindow(now: Date, intervalHours: number, rng: Rng): Date {
  return new Date(now.getTime() + intervalHours * 3_600_000 * (1 + 0.25 * rng()));
}

export function shuffle<T>(xs: readonly T[], rng: Rng): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export interface Candidate {
  linkId: string;
  provider: string;
  memberId: string;
  /** higher runs first among equals after the shuffle (value at risk, staleness) */
  priority: number;
}

export interface Limits {
  global: number;
  perProvider: number;
  perMember: number;
  /** minimum gap between two starts against the same provider */
  minGapMs: number;
  /** extra random spread added to each start */
  jitterMs: number;
}

export const DEFAULT_LIMITS: Limits = { global: 20, perProvider: 2, perMember: 1, minGapMs: 90_000, jitterMs: 60_000 };

export interface Planned {
  linkId: string;
  provider: string;
  startAt: Date;
}

/**
 * Picks this tick's batch and staggers it. `lastStartByProvider` carries the previous batch's last start, so the
 * gap holds across ticks. Candidates not picked simply wait for the next tick.
 */
export function planDispatch(cands: readonly Candidate[], now: Date, rng: Rng, limits: Limits = DEFAULT_LIMITS, lastStartByProvider: Record<string, Date> = {}): Planned[] {
  // shuffle first, then a stable sort by priority bucket: equal priorities keep the random order
  const ordered = shuffle(cands, rng).sort((a, b) => Math.round(b.priority / 10) - Math.round(a.priority / 10));
  const perProvider = new Map<string, number>();
  const perMember = new Map<string, number>();
  const nextAt = new Map<string, number>(Object.entries(lastStartByProvider).map(([k, d]) => [k, d.getTime() + limits.minGapMs]));
  const out: Planned[] = [];
  for (const c of ordered) {
    if (out.length >= limits.global) break;
    if ((perProvider.get(c.provider) ?? 0) >= limits.perProvider) continue;
    if ((perMember.get(c.memberId) ?? 0) >= limits.perMember) continue;
    const earliest = Math.max(now.getTime(), nextAt.get(c.provider) ?? now.getTime());
    const start = earliest + Math.floor(rng() * limits.jitterMs);
    out.push({ linkId: c.linkId, provider: c.provider, startAt: new Date(start) });
    nextAt.set(c.provider, start + limits.minGapMs);
    perProvider.set(c.provider, (perProvider.get(c.provider) ?? 0) + 1);
    perMember.set(c.memberId, (perMember.get(c.memberId) ?? 0) + 1);
  }
  return out.sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
}
