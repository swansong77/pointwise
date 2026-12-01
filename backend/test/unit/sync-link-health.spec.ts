import { linkHealth, signalOf } from '../../src/common/sync-link-health';

const now = new Date('2026-11-30T22:00:00Z');

describe('sync link health', () => {
  it('reads the push-back signal from a failed run', () => {
    expect(signalOf('ACCESS_DENIED: ACCESS_DENIED at /en/hilton-honors/guest/my-account/')).toBe('ACCESS_DENIED');
    expect(signalOf('RESTRICTED at /login/: the page says "locked"')).toBe('RESTRICTED');
    expect(signalOf('socket hang up')).toBeNull();
    expect(signalOf(null)).toBeNull();
  });

  it('a link backing off after a refusal is waiting, and says what the site did (the Hilton case)', () => {
    const h = linkHealth(
      {
        status: 'ACTIVE',
        backoffUntil: '2026-12-01T02:26:53.147Z',
        nextRunAt: '2026-12-01T02:26:53.147Z',
        failureCount: 1,
        lastSuccessAt: null,
        runs: [
          { trigger: 'MANUAL', status: 'SKIPPED', decision: 'backing off until 2026-12-01T02:26:53.147Z', startedAt: '2026-11-30T20:32:37Z' },
          { trigger: 'SCHEDULED', status: 'FAILED', decision: 'member-authorized sign-in', error: 'ACCESS_DENIED: ACCESS_DENIED at /en/hilton-honors/guest/my-account/', startedAt: '2026-11-30T20:26:53Z' },
        ],
      },
      now,
    );
    expect(h).toEqual({
      waitingUntil: '2026-12-01T02:26:53.147Z',
      nextRunAt: '2026-12-01T02:26:53.147Z',
      lastSuccessAt: null,
      failureCount: 1,
      lastAttempt: { at: '2026-11-30T20:26:53Z', ok: false, signal: 'ACCESS_DENIED', detail: 'ACCESS_DENIED: ACCESS_DENIED at /en/hilton-honors/guest/my-account/' },
    });
  });

  it('uses the service\'s last real attempt when refused presses filled its recent runs (Capital One)', () => {
    const skipped = Array.from({ length: 10 }, (_, i) => ({ trigger: 'MANUAL', status: 'SKIPPED', decision: 'backing off', startedAt: `2026-11-30T21:0${i}:00Z` }));
    const h = linkHealth({ status: 'ACTIVE', backoffUntil: '2026-12-01T07:44:15Z', runs: skipped, lastAttempt: { status: 'FAILED', error: 'UNAVAILABLE: runner: x', startedAt: '2026-12-01T01:44:16Z' } }, now);
    expect(h?.lastAttempt).toMatchObject({ at: '2026-12-01T01:44:16Z', ok: false, signal: 'UNAVAILABLE' });
    // an older service without lastAttempt: approvals and refusals in the list are skipped
    expect(linkHealth({ status: 'ACTIVE', runs: [{ status: 'NEEDS_APPROVAL', startedAt: 'x' }, { status: 'OK', startedAt: 'y' }] }, now)?.lastAttempt?.at).toBe('y');
  });

  it('a back-off in the past is not waiting; a good run has no detail; no runs and no remote view are handled', () => {
    const h = linkHealth({ status: 'ACTIVE', backoffUntil: '2026-11-30T21:00:00Z', runs: [{ status: 'OK', decision: 'read', startedAt: '2026-11-30T21:30:00Z' }] }, now);
    expect(h?.waitingUntil).toBeNull();
    expect(h?.lastAttempt).toEqual({ at: '2026-11-30T21:30:00Z', ok: true, signal: null, detail: null });
    expect(linkHealth({ status: 'PENDING_CONSENT' }, now)).toEqual({ waitingUntil: null, nextRunAt: null, lastSuccessAt: null, failureCount: 0, lastAttempt: null });
    expect(linkHealth(null, now)).toBeNull();
  });
});
