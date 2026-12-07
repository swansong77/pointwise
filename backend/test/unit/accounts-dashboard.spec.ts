import { buildAccountsDashboard, DashAccount, rowState, STATE_TEXT } from '../../src/domain/accounts-dashboard';

/** The accounts dashboard (AwardWallet parity, Phase 3). Synthetic accounts only. */
const now = new Date('2026-12-07T12:00:00Z');
const DAY = 86_400_000;
const acct = (o: Partial<DashAccount>): DashAccount => ({
  id: 'a',
  profileId: 'm1',
  member: 'Alex',
  programName: 'Program',
  programCode: 'P',
  kind: 'AIRLINE',
  isBankCurrency: false,
  unit: 'miles',
  nickname: null,
  accountLast4: null,
  balance: 1000,
  centsPerPoint: 1,
  valueCents: 1000,
  statusLevel: null,
  active: true,
  archived: false,
  dontUpdate: false,
  freshness: 'FRESH',
  lastObservedAt: now,
  balanceSource: 'MANUAL',
  prediction: { expiresAt: null, daysLeft: null, atRiskPoints: 0, level: 'NONE' },
  doNotExpire: false,
  balanceWatch: null,
  ...o,
});
const members = [
  { id: 'm1', nickname: 'Alex', isPrimary: true },
  { id: 'm2', nickname: 'Sam' },
  { id: 'm3', nickname: 'Kid' },
];

describe('accounts dashboard: row state', () => {
  it('archived, then unconfirmed, then don\'t update, then freshness', () => {
    expect(rowState({ archived: true, dontUpdate: true, freshness: 'STALE' }, true)).toBe('ARCHIVED');
    expect(rowState({ archived: false, dontUpdate: true, freshness: 'STALE' }, true)).toBe('UNCONFIRMED');
    expect(rowState({ archived: false, dontUpdate: true, freshness: 'STALE' }, false)).toBe('DISABLED');
    expect(rowState({ archived: false, dontUpdate: false, freshness: 'NEVER' }, false)).toBe('NEVER');
    expect(rowState({ archived: false, dontUpdate: false, freshness: 'STALE' }, false)).toBe('STALE');
    expect(rowState({ archived: false, dontUpdate: false, freshness: 'AGING' }, false)).toBe('OK');
    expect(STATE_TEXT.UNCONFIRMED).toBe('Changed: confirm');
  });
});

describe('accounts dashboard: building', () => {
  const accounts = [
    acct({ id: 'air1', programName: 'Air One', valueCents: 3000, balance: 3000, accountLast4: 'AB123456', prediction: { expiresAt: new Date(now.getTime() + 90 * DAY), daysLeft: 90, atRiskPoints: 3000, level: 'HIGH' } }),
    acct({ id: 'air2', programName: 'Air Two', profileId: 'm2', member: 'Sam', valueCents: 500 }),
    acct({ id: 'hotel', programName: 'Hotel', kind: 'HOTEL', valueCents: 700, centsPerPoint: 0.5, prediction: { expiresAt: new Date(now.getTime() + 300 * DAY), daysLeft: 300, atRiskPoints: 1400, level: 'LOW' } }),
    acct({ id: 'bank', programName: 'Bank Points', kind: 'AIRLINE', isBankCurrency: true, valueCents: 2000 }),
    acct({ id: 'rail', programName: 'Rail', kind: 'TRAIN', valueCents: 100, doNotExpire: true, prediction: { expiresAt: new Date(now.getTime() + 10 * DAY), daysLeft: 10, atRiskPoints: 100, level: 'HIGH' } }),
    acct({ id: 'old', programName: 'Old Club', kind: 'SHOPPING', archived: true, active: false, valueCents: 50 }),
    acct({ id: 'far', programName: 'Far Away', kind: 'HOTEL', valueCents: 1, prediction: { expiresAt: new Date(now.getTime() + 500 * DAY), daysLeft: 500, atRiskPoints: 1, level: 'NONE' } }),
  ];
  const base = {
    accounts,
    members,
    pending: [
      { observationId: 'o-old', accountId: 'air2', value: 400, source: 'EMAIL', observedAt: new Date(now.getTime() - 2 * DAY) },
      { observationId: 'o-new', accountId: 'air2', value: 650, source: 'EXTENSION', observedAt: new Date(now.getTime() - DAY) },
    ],
    changes: [
      { accountId: 'air1', points: 500, occurredAt: new Date(now.getTime() - 3 * DAY) },
      { accountId: 'air1', points: 0, occurredAt: new Date(now.getTime() - DAY) },
      { accountId: 'hotel', points: -200, occurredAt: new Date(now.getTime() - 45 * DAY) },
    ],
    subAccounts: [
      { accountId: 'bank', kind: 'CARD' as const, name: 'Freedom', last4: '14822' },
      { accountId: 'hotel', kind: 'CERTIFICATE' as const, name: 'Free night', valueCents: 30000, expiresAt: new Date(now.getTime() + 60 * DAY), daysLeft: 60 },
      { accountId: 'hotel', kind: 'STATUS' as const, name: 'Gold status', daysLeft: 400 },
    ],
    archived: false,
    now,
  };

  it('groups by category in catalog order, then by member in household order, with totals', () => {
    const d = buildAccountsDashboard(base);
    expect(d.groups.map((g) => g.category)).toEqual(['Credit Cards', 'Airlines', 'Hotels', 'Trains']);
    const air = d.groups.find((g) => g.category === 'Airlines')!;
    expect(air.persons.map((p) => p.member)).toEqual(['Alex', 'Sam']);
    expect(air.totals).toEqual({ accounts: 2, valueCents: 3500, change: -350 });
    expect(d.totals.accounts).toBe(6);
    expect(d.portfolio).toEqual({ valueCents: 3000 + 500 + 700 + 2000 + 100 + 1, accounts: 6 });
    expect(d.activeCount).toBe(6);
    expect(d.archivedCount).toBe(1);
    expect(d.tab).toBe('active');
  });

  it('rows carry the masked number, the newest unconfirmed change, the recent change and the expiry', () => {
    const d = buildAccountsDashboard(base);
    const rows = d.groups.flatMap((g) => g.persons.flatMap((p) => p.rows));
    const air1 = rows.find((r) => r.id === 'air1')!;
    expect(air1).toMatchObject({ last4: '3456', state: 'OK', lastChange: { points: 500 }, daysLeft: 90, expiringSoon: true });
    const air2 = rows.find((r) => r.id === 'air2')!;
    expect(air2).toMatchObject({ state: 'UNCONFIRMED', stateText: 'Changed: confirm', unconfirmed: { observationId: 'o-new', from: 1000, to: 650, delta: -350, source: 'EXTENSION' } });
    const hotel = rows.find((r) => r.id === 'hotel')!;
    expect(hotel.lastChange).toBeNull(); // older than 30 days
    expect(hotel.expiringSoon).toBe(false);
    expect(hotel.subAccounts).toEqual([
      expect.objectContaining({ kind: 'CERTIFICATE', name: 'Free night', valueCents: 30000, expiringSoon: true }),
      expect.objectContaining({ kind: 'STATUS', expiringSoon: false, valueCents: null, balance: null, last4: null }),
    ]);
    expect(rows.find((r) => r.id === 'bank')!.subAccounts[0]).toMatchObject({ kind: 'CARD', name: 'Freedom', last4: '4822' });
    expect(rows.find((r) => r.id === 'rail')).toMatchObject({ expiresAt: null, daysLeft: null, expiringSoon: false });
    expect(d.unconfirmed).toEqual([{ accountId: 'air2', observationId: 'o-new', programName: 'Air Two', member: 'Sam', from: 1000, to: 650, delta: -350 }]);
  });

  it('sums what expires within a year, leaving out Don\'t expire and later dates', () => {
    const d = buildAccountsDashboard(base);
    expect(d.expiringWithinYear).toMatchObject({ accounts: 2, points: 4400, valueCents: 3000 + 700 });
    expect(d.expiringWithinYear.next.map((n) => n.accountId)).toEqual(['air1', 'hotel']);
  });

  it('counts every member in the sidebar, and shows one member when chosen', () => {
    const d = buildAccountsDashboard({ ...base, profileId: 'm2' });
    expect(d.persons).toEqual([
      { id: null, name: 'All', count: 6 },
      { id: 'm1', name: 'Alex', count: 5 },
      { id: 'm2', name: 'Sam', count: 1 },
      { id: 'm3', name: 'Kid', count: 0 },
    ]);
    expect(d.groups.flatMap((g) => g.persons.map((p) => p.member))).toEqual(['Sam']);
  });

  it('the Archived tab shows only archived accounts', () => {
    const d = buildAccountsDashboard({ ...base, archived: true });
    expect(d.tab).toBe('archived');
    expect(d.groups.map((g) => g.category)).toEqual(['Shopping']);
    expect(d.groups[0].persons[0].rows[0]).toMatchObject({ id: 'old', state: 'ARCHIVED' });
    expect(d.persons[0].count).toBe(1);
  });

  it('orders a member missing from the list last, and ties by name', () => {
    const d = buildAccountsDashboard({
      ...base,
      accounts: [acct({ id: 'x', profileId: 'gone', member: 'Gone' }), acct({ id: 'y', programName: 'B', valueCents: 5 }), acct({ id: 'z', programName: 'A', valueCents: 5 })],
      pending: [],
      changes: [],
      subAccounts: [],
    });
    expect(d.groups[0].persons.map((p) => p.member)).toEqual(['Alex', 'Gone']);
    expect(d.groups[0].persons[0].rows.map((r) => r.programName)).toEqual(['A', 'B']);
  });
});

describe('accounts dashboard: sync status on a row', () => {
  const base = { archived: false, dontUpdate: false, freshness: 'FRESH' as const };
  it('a run in flight is Updating; a failure or a needed sign-in is an error; a backoff wait is neither', () => {
    expect(rowState(base, false, { status: 'RUNNING', actionKind: null })).toBe('UPDATING');
    expect(rowState(base, false, { status: 'FAILED', actionKind: 'OPEN_PAGE' })).toBe('ERROR');
    expect(rowState(base, false, { status: 'NEEDS_USER', actionKind: 'TWO_FACTOR' })).toBe('ERROR');
    expect(rowState(base, false, { status: 'NEEDS_USER', actionKind: 'OPEN_PAGE' })).toBe('OK');
    expect(rowState({ ...base, freshness: 'STALE' }, false, { status: 'QUEUED', actionKind: null })).toBe('STALE');
    // an unconfirmed change and Don't update still win
    expect(rowState(base, true, { status: 'FAILED', actionKind: null })).toBe('UNCONFIRMED');
    expect(rowState({ ...base, dontUpdate: true }, false, { status: 'RUNNING', actionKind: null })).toBe('DISABLED');
  });

  it('carries the target, its action and whether Refresh applies', () => {
    const d = buildAccountsDashboard({
      accounts: [acct({ id: 'a1' }), acct({ id: 'a2', dontUpdate: true })],
      members,
      pending: [],
      changes: [],
      subAccounts: [],
      sync: [{ accountId: 'a1', targetId: 't1', status: 'NEEDS_USER', channel: 'SYNC_SERVICE', actionKind: 'SIGN_IN', actionText: 'Sign in again in PointWise Sync.', actionUrl: '/loyalty?tab=sync', lastError: null }],
      archived: false,
      now,
    });
    const rows = d.groups.flatMap((g) => g.persons.flatMap((p) => p.rows));
    const a1 = rows.find((r) => r.id === 'a1')!;
    expect(a1.state).toBe('ERROR');
    expect(a1.sync).toEqual({ targetId: 't1', status: 'NEEDS_USER', channel: 'SYNC_SERVICE', action: { kind: 'SIGN_IN', text: 'Sign in again in PointWise Sync.', url: '/loyalty?tab=sync' }, error: null });
    expect(a1.canRefresh).toBe(true);
    const a2 = rows.find((r) => r.id === 'a2')!;
    expect([a2.sync, a2.canRefresh]).toEqual([null, false]);
  });
});
