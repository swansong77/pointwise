/**
 * How a LoyaltySync or BenefitSync connection is really doing. A link stays ACTIVE while its service backs off after a
 * refusal (a site's block, a rate limit, a failed sign-in), so its status alone said "Syncing" when nothing was being
 * read. The service's own view of the link carries the back-off, the next run and its recent runs; this reduces that to
 * what the member needs: whether it is waiting and until when, and what happened on the last attempt.
 */
export interface RemoteRun {
  trigger?: string;
  status: string;
  decision?: string | null;
  error?: string | null;
  startedAt: string;
}

/** The fields of a sync service's link view this reads (GET /v1/links/:id). */
export interface RemoteLinkHealth {
  status: string;
  nextRunAt?: string | null;
  backoffUntil?: string | null;
  failureCount?: number;
  disabledReason?: string | null;
  lastSuccessAt?: string | null;
  runs?: RemoteRun[];
  /** the last run that did something (refused presses excluded), when the service reports it */
  lastAttempt?: RemoteRun | null;
  /** the sign-in name, already masked by the service */
  username?: string | null;
}

/** The push-back signals a service reports, as the first word of a failed run's error. */
const SIGNALS = ['THROTTLED', 'ACCESS_DENIED', 'CAPTCHA', 'MFA_REQUIRED', 'RESTRICTED', 'SESSION_EXPIRED', 'LOGIN_FAILED', 'UNAVAILABLE'] as const;
export type LinkSignal = (typeof SIGNALS)[number];

export interface LinkHealth {
  /** the service will not try again before this (null: not backing off) */
  waitingUntil: string | null;
  nextRunAt: string | null;
  lastSuccessAt: string | null;
  failureCount: number;
  /** the last attempt that did something (a run the governor skipped is left out: it only repeats the wait) */
  lastAttempt: { at: string; ok: boolean; signal: LinkSignal | null; detail: string | null } | null;
}

export function signalOf(error: string | null | undefined): LinkSignal | null {
  const head = (error ?? '').trim().split(/[\s:]/)[0];
  return (SIGNALS as readonly string[]).includes(head) ? (head as LinkSignal) : null;
}

export function linkHealth(r: RemoteLinkHealth | null | undefined, now = new Date()): LinkHealth | null {
  if (!r) return null;
  const waiting = r.backoffUntil && new Date(r.backoffUntil) > now ? r.backoffUntil : null;
  // the service's own "last attempt" when it has one: its last ten runs can all be refused presses
  const last = r.lastAttempt !== undefined ? r.lastAttempt : (r.runs ?? []).find((x) => x.status !== 'SKIPPED' && x.status !== 'NEEDS_APPROVAL');
  return {
    waitingUntil: waiting,
    nextRunAt: r.nextRunAt ?? null,
    lastSuccessAt: r.lastSuccessAt ?? null,
    failureCount: r.failureCount ?? 0,
    lastAttempt: last
      ? {
          at: last.startedAt,
          ok: last.status === 'OK' || last.status === 'PARTIAL',
          signal: signalOf(last.error),
          // the service's own words (no secrets: it never puts them in a run), trimmed for the panel
          detail: (last.error ?? (last.status === 'OK' || last.status === 'PARTIAL' ? null : last.decision) ?? null)?.slice(0, 240) ?? null,
        }
      : null,
  };
}
