import { backoffMs, creditsTarget, loyaltyTarget, MAX_ATTEMPTS, mergeDispatch, offersTarget, statementTarget, TargetState } from '../../../src/domain/sync-target';

const DAY = 86_400_000;
const now = new Date('2026-12-06T12:00:00Z');
const ago = (d: number) => new Date(now.getTime() - d * DAY);
const loyalty = (over: Partial<Parameters<typeof loyaltyTarget>[0]> = {}) =>
  loyaltyTarget({ program: 'Fixture Rewards', lastObservedAt: ago(40), source: 'EMAIL', nextRefreshAt: ago(1), due: true, conflicts: 0, link: null, mailbox: false, emailRules: false, extensionRefresh: true, accountUrl: 'https://rewards.example.test/account', ...over });

describe('loyalty targets', () => {
  it('picks the best channel: a sync-service link, then a mailbox with e-mail rules, then the extension, then by hand', () => {
    expect(loyalty({ link: { id: 'l', remoteLinkId: 'r', status: 'ACTIVE', notice: null, actionUrl: null } }).channel).toBe('SYNC_SERVICE');
    expect(loyalty({ mailbox: true, emailRules: true }).channel).toBe('MAILBOX');
    expect(loyalty({ mailbox: true, emailRules: false }).channel).toBe('EXTENSION');
    expect(loyalty({ extensionRefresh: false }).channel).toBe('MANUAL');
  });

  it('is DUE for an automatic channel and NEEDS_USER otherwise, with the page to open', () => {
    expect(loyalty({ mailbox: true, emailRules: true }).status).toBe('DUE');
    const ext = loyalty();
    expect(ext.status).toBe('NEEDS_USER');
    expect(ext.actionKind).toBe('OPEN_PAGE');
    expect(ext.actionUrl).toBe('https://rewards.example.test/account');
    expect(loyalty({ due: false }).status).toBe('OK');
  });

  it('a conflict, then a link that needs the member, wins over freshness', () => {
    expect(loyalty({ conflicts: 2, due: false }).status).toBe('CONFLICT');
    const mfa = loyalty({ due: false, link: { id: 'l', remoteLinkId: 'r', status: 'NEEDS_ATTENTION', notice: 'Enter the verification code', actionUrl: 'https://sync.example.test/approve/x' } });
    expect([mfa.status, mfa.actionKind, mfa.actionUrl]).toEqual(['NEEDS_USER', 'TWO_FACTOR', 'https://sync.example.test/approve/x']);
  });
});

describe('card targets', () => {
  it('credits are due after 30 days; a BenefitSync link refreshes them, otherwise the extension (tracker or checklist)', () => {
    const base = { issuer: 'Fixture Bank', source: 'EXTENSION', link: null, tracker: false, creditsUrl: 'https://bank.example.test/' };
    expect(creditsTarget({ ...base, lastSeenAt: ago(10) }, now).status).toBe('OK');
    const due = creditsTarget({ ...base, lastSeenAt: ago(31) }, now);
    expect([due.status, due.channel, due.actionKind]).toEqual(['NEEDS_USER', 'EXTENSION', 'OPEN_PAGE']);
    expect(due.actionText).toMatch(/checklist/);
    expect(creditsTarget({ ...base, tracker: true, lastSeenAt: null }, now).actionText).toMatch(/benefits page/);
    expect(creditsTarget({ ...base, lastSeenAt: null, link: { id: 'l', remoteLinkId: 'r', status: 'ACTIVE', notice: null, actionUrl: null } }, now).status).toBe('DUE');
  });

  it('offers: 14 days; a login or code problem asks the member', () => {
    const base = { issuer: 'Fixture Bank', connectorKind: 'EXTENSION', syncHealth: 'HEALTHY', lastError: null, offersUrl: null };
    expect(offersTarget({ ...base, lastSyncAt: ago(3) }, now).status).toBe('OK');
    expect(offersTarget({ ...base, lastSyncAt: ago(15) }, now).status).toBe('NEEDS_USER');
    expect(offersTarget({ ...base, connectorKind: 'BENEFITSYNC', lastSyncAt: ago(15) }, now).status).toBe('DUE');
    expect(offersTarget({ ...base, syncHealth: 'NEEDS_MFA', lastSyncAt: ago(1) }, now).actionKind).toBe('TWO_FACTOR');
  });

  it('statements follow the capture status: sign in again, statement due, or OK', () => {
    const base = { issuer: 'Fixture Bank', via: 'BANK' as const, needsReauth: false, statementDue: false, lastTransactionAt: ago(2), statementsThrough: null, statementsUrl: null };
    expect(statementTarget(base, now).status).toBe('OK');
    expect(statementTarget({ ...base, needsReauth: true }, now).actionKind).toBe('SIGN_IN');
    const due = statementTarget({ ...base, via: 'MANUAL', statementDue: true, lastTransactionAt: null, statementsThrough: ago(50) }, now);
    expect([due.status, due.channel, due.lastSource]).toEqual(['NEEDS_USER', 'EXTENSION', 'STATEMENT']);
  });
});

describe('dispatch, backoff and failure', () => {
  const due: TargetState = { status: 'DUE', channel: 'MAILBOX', lastSyncedAt: ago(40), lastSource: 'EMAIL', nextSyncAt: ago(1), actionKind: null, actionText: null, actionUrl: null };
  const hour = 3_600_000;

  it('backs off 1 h, 4 h, 12 h, then 24 h', () => {
    expect([1, 2, 3, 4, 9].map((n) => backoffMs(n) / hour)).toEqual([1, 4, 12, 24, 24]);
  });

  it('a dispatched target waits as QUEUED, is due again after the backoff, and FAILED after the last attempt', () => {
    const at = new Date(now.getTime() - 30 * 60_000);
    expect(mergeDispatch(due, { status: 'RUNNING', attempts: 1, lastAttemptAt: at, lastError: null }, now).status).toBe('QUEUED');
    expect(mergeDispatch(due, { status: 'QUEUED', attempts: 1, lastAttemptAt: new Date(now.getTime() - 2 * hour), lastError: null }, now).status).toBe('DUE');
    const failed = mergeDispatch(due, { status: 'DUE', attempts: MAX_ATTEMPTS, lastAttemptAt: ago(2), lastError: 'IMAP timeout' }, now);
    expect(failed.status).toBe('FAILED');
    expect(failed.actionText).toMatch(/IMAP timeout/);
  });

  it('new data after the last attempt starts over', () => {
    const fresh = { ...due, lastSyncedAt: now };
    const m = mergeDispatch(fresh, { status: 'FAILED', attempts: MAX_ATTEMPTS, lastAttemptAt: ago(1), lastError: 'x' }, now);
    expect([m.status, m.attempts, m.lastError]).toEqual(['DUE', 0, null]);
    expect(mergeDispatch({ ...due, status: 'OK' }, { status: 'QUEUED', attempts: 3, lastAttemptAt: ago(1), lastError: 'x' }, now).attempts).toBe(0);
  });
});
