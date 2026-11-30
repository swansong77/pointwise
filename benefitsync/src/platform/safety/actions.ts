// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * Approved write actions (for example adding an offer to a card). Each one needs the member's own approval and the
 * link's permission. They run only after a clean read, inside a governed run, under caps per run and per day, spaced
 * out with jitter. Any push-back stops the whole batch: the rest are skipped and reported, never retried in the run.
 */
import { Rng } from './dispatch';

export interface ActionCaps {
  perRun: number;
  perDay: number;
  minGapMs: number;
  maxGapMs: number;
  /** an approval older than this is not acted on */
  approvalTtlMs: number;
}

export const DEFAULT_ACTION_CAPS: ActionCaps = { perRun: 5, perDay: 10, minGapMs: 20_000, maxGapMs: 60_000, approvalTtlMs: 72 * 3_600_000 };

export interface PendingAction {
  id: string;
  approvedAt: Date;
  /** higher first (for example the offer's value) */
  priority: number;
}

export interface ActionPlan {
  now: Array<{ id: string; delayMs: number }>;
  expired: string[];
  /** left for a later run (over the caps) */
  later: string[];
}

export function planActions(pending: readonly PendingAction[], doneToday: number, caps: ActionCaps, now: Date, rng: Rng, permitted: boolean): ActionPlan {
  const expired = pending.filter((p) => now.getTime() - p.approvedAt.getTime() > caps.approvalTtlMs).map((p) => p.id);
  const live = pending.filter((p) => !expired.includes(p.id)).sort((a, b) => b.priority - a.priority || a.approvedAt.getTime() - b.approvedAt.getTime());
  if (!permitted) return { now: [], expired, later: live.map((p) => p.id) };
  const room = Math.max(0, Math.min(caps.perRun, caps.perDay - doneToday));
  const take = live.slice(0, room);
  return {
    now: take.map((p, i) => ({ id: p.id, delayMs: i === 0 ? 0 : caps.minGapMs + Math.floor(rng() * (caps.maxGapMs - caps.minGapMs)) })),
    expired,
    later: live.slice(room).map((p) => p.id),
  };
}
