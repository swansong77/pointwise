import { backoffMs, creditsTarget, liveSourceOf, loyaltyTarget, MAX_ATTEMPTS, mergeDispatch, offersTarget, refreshPlan, statementTarget, TargetState } from '../../../src/domain/sync-target';

const DAY = 86_400_000;
const now = new Date('2026-12-06T12:00:00Z');
const ago = (d: number) => new Date(now.getTime() - d * DAY);
const loyalty = (over: Partial<Parameters<typeof loyaltyTarget>[0]> = {}) =>
  loyaltyTarget({ program: 'Fixture Rewards', lastObservedAt: ago(40), source: 'EMAIL', nextRefreshAt: ago(1), due: true, conflicts: 0, link: null, mailbox: false, emailRules: false, extensionRefresh: true, accountUrl: 'https://rewards.example.test/account', ...over });

const loyaltyFacts = (): Parameters<typeof loyaltyTarget>[0] => ({ program: 'Fixture Rewards', lastObservedAt: ago(40), source: 'EMAIL', nextRefreshAt: ago(1), due: true, conflicts: 0, link: null, mailbox: false, emailRules: false, extensionRefresh: true, accountUrl: 'https://rewards.example.test/account' });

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

describe('the remaining paths', () => {
  it('a link notice without a code asks to sign in; offers by mail or by hand', () => {
    const signIn = loyalty({ link: { id: 'l', remoteLinkId: 'r', status: 'NEEDS_ATTENTION', notice: null, actionUrl: null } });
    expect([signIn.actionKind, signIn.actionText]).toEqual(['SIGN_IN', 'PointWise Sync needs you to sign in again.']);
    expect(loyalty({ extensionRefresh: false }).actionText).toMatch(/Capture this page/);
    const base = { issuer: 'Fixture Bank', syncHealth: 'HEALTHY', lastError: null, offersUrl: null, lastSyncAt: null };
    expect(offersTarget({ ...base, connectorKind: 'EMAIL' }, now)).toMatchObject({ channel: 'MAILBOX', status: 'DUE' });
    expect(offersTarget({ ...base, connectorKind: 'MANUAL' }, now)).toMatchObject({ channel: 'MANUAL', status: 'NEEDS_USER' });
    expect(offersTarget({ ...base, connectorKind: 'EXTENSION', syncHealth: 'NEEDS_LOGIN', lastError: 'Signed out' }, now).actionText).toBe('Signed out');
  });

  it('statements by e-mail, and a card with nothing yet', () => {
    const base = { issuer: 'Fixture Bank', needsReauth: false, statementDue: false, statementsUrl: null };
    expect(statementTarget({ ...base, via: 'EMAIL', lastTransactionAt: ago(3), statementsThrough: null }, now)).toMatchObject({ channel: 'MAILBOX', lastSource: 'EMAIL', status: 'OK' });
    expect(statementTarget({ ...base, via: 'MANUAL', lastTransactionAt: null, statementsThrough: null }, now)).toMatchObject({ lastSyncedAt: null, lastSource: null });
  });

  it('a target that needs the member keeps its attempts until new data arrives', () => {
    const needs: TargetState = { status: 'NEEDS_USER', channel: 'EXTENSION', lastSyncedAt: ago(40), lastSource: null, nextSyncAt: null, actionKind: 'OPEN_PAGE', actionText: 'x', actionUrl: null };
    expect(mergeDispatch(needs, { status: 'RUNNING', attempts: 2, lastAttemptAt: ago(1), lastError: 'e' }, now)).toMatchObject({ attempts: 2, lastError: 'e' });
    expect(mergeDispatch(needs, null, now)).toMatchObject({ attempts: 0 });
  });
});

describe('the account’s own balance sources', () => {
  const link = { id: 'l1', remoteLinkId: 'r1', status: 'ACTIVE', notice: null, actionUrl: null };
  const base = { mailbox: true, emailRules: true, extensionRefresh: true, accountUrl: 'https://program.example' };

  it('maps the stored mode to a live source (EMAIL predates the e-mail toggle)', () => {
    expect([liveSourceOf('EXTENSION'), liveSourceOf('SERVER_VAULT'), liveSourceOf('MANUAL'), liveSourceOf('EMAIL'), liveSourceOf(undefined)]).toEqual(['EXTENSION', 'SERVER_VAULT', 'NONE', 'NONE', 'EXTENSION']);
  });

  it('e-mails off never route to the mailbox, however the mailbox is connected', () => {
    expect(loyalty({ ...base, emailUpdates: false }).channel).toBe('EXTENSION');
    expect(loyalty({ ...base, emailUpdates: false, liveSource: 'NONE' }).channel).toBe('MANUAL');
    expect(loyalty({ ...base, emailUpdates: true }).channel).toBe('MAILBOX');
    expect(loyalty({ ...base, link }).channel).toBe('SYNC_SERVICE');
    // a stored sign-in is a browser source even where the program has no one-click Refresh
    expect(loyalty({ ...base, extensionRefresh: false, emailUpdates: false, liveSource: 'SERVER_VAULT' }).channel).toBe('EXTENSION');
  });

  it('plans every source an account uses, in order', () => {
    const plan = (o: Partial<Parameters<typeof loyaltyTarget>[0]>) => refreshPlan({ ...loyaltyFacts(), ...base, ...o });
    // browser + e-mail
    expect(plan({ liveSource: 'EXTENSION', emailUpdates: true })).toMatchObject({ syncLinkId: null, mailbox: true, extension: { url: 'https://program.example', autoLogin: false, storedSignIn: false }, manualOnly: false });
    // stored sign-in + e-mail, Auto-login on
    expect(plan({ liveSource: 'SERVER_VAULT', emailUpdates: true, autoLogin: true })).toMatchObject({ mailbox: true, extension: { autoLogin: true, storedSignIn: true } });
    // stored sign-in with a PointWise Sync link
    expect(plan({ liveSource: 'SERVER_VAULT', link })).toMatchObject({ syncLinkId: 'l1' });
    // e-mail only
    expect(plan({ liveSource: 'NONE', emailUpdates: true })).toMatchObject({ mailbox: true, extension: null, manualOnly: false });
    // e-mail on but no mailbox: nothing to read now, still not "by hand"
    expect(plan({ liveSource: 'NONE', emailUpdates: true, mailbox: false })).toMatchObject({ mailbox: false, mailboxConnected: false, email: true, manualOnly: false });
    // by hand only
    expect(plan({ liveSource: 'NONE', emailUpdates: false })).toMatchObject({ syncLinkId: null, mailbox: false, extension: null, manualOnly: true });
  });
});
