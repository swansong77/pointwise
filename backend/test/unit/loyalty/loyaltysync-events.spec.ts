import { createHmac } from 'crypto';
import { LsEvent, mapLoyaltySyncEvent, sourceTypeFor, verifyLoyaltySyncSignature } from '../../../src/domain/loyaltysync-events';

const NOW = new Date('2026-11-29T12:00:00Z');
const sign = (secret: string, body: string, at = NOW) => {
  const t = Math.floor(at.getTime() / 1000);
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
};
const ev = (o: Partial<LsEvent>): LsEvent => ({
  id: 'e1',
  type: 'PointsUpdated',
  occurredAt: NOW.toISOString(),
  household: { id: 'h', externalRef: 'h_x' },
  member: { id: 'm', externalRef: 'm_x', displayName: 'Alex' },
  account: { id: 'a', provider: 'HH_HONORS', programType: 'HOTEL', last4: '6789' },
  link: { id: 'l', tier: 'AGENT' },
  reliability: 70,
  observations: [],
  detail: {},
  ...o,
});
const obs = (entity: string, field: string, value: unknown) => ({ provider: 'HH_HONORS', entity, field, value, rule: 'agent:x', ruleConfidence: 95, observedAt: NOW.toISOString() });

describe('LoyaltySync webhook signature', () => {
  it('accepts what LoyaltySync signs and nothing else', () => {
    const body = '{"id":"e1"}';
    expect(verifyLoyaltySyncSignature('s', body, sign('s', body), NOW)).toBe(true);
    expect(verifyLoyaltySyncSignature('s', `${body} `, sign('s', body), NOW)).toBe(false);
    expect(verifyLoyaltySyncSignature('other', body, sign('s', body), NOW)).toBe(false);
    expect(verifyLoyaltySyncSignature('s', body, sign('s', body, new Date(NOW.getTime() - 600_000)), NOW)).toBe(false);
    expect(verifyLoyaltySyncSignature('', body, sign('', body), NOW)).toBe(false);
    expect(verifyLoyaltySyncSignature('s', body, undefined, NOW)).toBe(false);
    expect(verifyLoyaltySyncSignature('s', body, 't=1', NOW)).toBe(false);
    expect(verifyLoyaltySyncSignature('s', body, `t=${Math.floor(NOW.getTime() / 1000)},v1=abc`, NOW)).toBe(false);
  });
});

describe('LoyaltySync event mapping', () => {
  it('source type follows the tier', () => {
    expect(sourceTypeFor('API')).toBe('OFFICIAL_API');
    expect(sourceTypeFor('EMAIL')).toBe('EMAIL');
    expect(sourceTypeFor('AGENT')).toBe('AGGREGATOR');
    expect(sourceTypeFor(null)).toBe('AGGREGATOR');
  });
  it('balances, dates and status become ingest observations', () => {
    const m = mapLoyaltySyncEvent(ev({ observations: [obs('ACCOUNT', 'balance', 52340.4), obs('ACCOUNT', 'pendingBalance', 100), obs('ACCOUNT', 'expiresAt', '2027-03-01T00:00:00.000Z'), obs('ACCOUNT', 'statusLevel', 'Gold'), obs('STATUS', 'status', { level: 'Gold', expiresAt: '2027-12-31T00:00:00Z' }), obs('ACCOUNT', 'balance', -5), obs('ACCOUNT', 'expiresAt', 'nope'), obs('ACCOUNT', 'accountNumber', '123'), obs('STATUS', 'status', {})] }));
    expect(m).toMatchObject({ kind: 'OBSERVATIONS', provider: 'HH_HONORS', sourceType: 'AGGREGATOR', reliability: 70, last4: '6789' });
    expect(m.observations.map((o) => `${o.entity}.${o.field}`)).toEqual(['ACCOUNT.balance', 'ACCOUNT.pendingBalance', 'ACCOUNT.expiresAt', 'ACCOUNT.statusLevel', 'STATUS.status']);
    expect(m.observations[0]).toMatchObject({ value: 52340, rule: 'loyaltysync:agent:x', ruleConfidence: 95 });
    expect(m.observations[2].value).toEqual(new Date('2027-03-01T00:00:00Z'));
    expect((m.observations[4].value as { expiresAt: Date }).expiresAt).toEqual(new Date('2027-12-31T00:00:00Z'));
  });
  it('certificates map their category; e-credits and TravelBank are travel credits', () => {
    const m = mapLoyaltySyncEvent(
      ev({
        type: 'CertificateAdded',
        observations: [
          obs('CERTIFICATE', 'certificate', { category: 'TRAVEL_BANK', name: 'TravelBank', expiresAt: '2027-01-01', quantity: 0 }),
          obs('CERTIFICATE', 'certificate', { category: 'FREE_NIGHT', name: 'Free Night', expiresAt: null, quantity: 2, pointCap: 50000 }),
          obs('CERTIFICATE', 'certificate', { category: 'WEIRD', name: 'Club pass' }),
          obs('CERTIFICATE', 'certificate', { category: 'FREE_NIGHT' }),
          obs('CASHBACK', 'cashback', { balanceCents: 10 }),
        ],
      }),
    );
    expect(m.observations.map((o) => (o.value as { category: string }).category)).toEqual(['TRAVEL_CREDIT', 'FREE_NIGHT', 'OTHER']);
    expect(m.observations[0].value).toMatchObject({ quantity: 1, pointCap: null });
    expect(m.observations[1].value).toMatchObject({ quantity: 2, pointCap: 50000, expiresAt: null });
  });
  it('points expiring adds the amount as a notice', () => {
    const m = mapLoyaltySyncEvent(ev({ type: 'PointsExpiring', link: null, observations: [obs('ACCOUNT', 'expiresAt', '2027-01-15T00:00:00Z')], detail: { points: 9000 } }));
    expect(m.observations.map((o) => o.field)).toEqual(['expiresAt', 'expiringPoints']);
    expect(m.observations[1].value).toBe(9000);
    expect(mapLoyaltySyncEvent(ev({ type: 'PointsExpiring', observations: [], detail: { points: 9000 } })).kind).toBe('IGNORED');
  });
  it('notices carry status, text and the approval link', () => {
    expect(mapLoyaltySyncEvent(ev({ type: 'SyncDisabled', account: null, detail: { status: 'PAUSED', message: 'Paused after failed sign-ins' } })).notice).toEqual({ status: 'PAUSED', text: 'Paused after failed sign-ins', actionUrl: null });
    expect(mapLoyaltySyncEvent(ev({ type: 'SyncDisabled', detail: {} })).notice).toMatchObject({ status: 'DISABLED', text: 'Automatic sync was turned off.' });
    expect(mapLoyaltySyncEvent(ev({ type: 'ApprovalRequested', detail: { prompt: 'Enter the code', approveUrl: 'https://ls/approve/x' } })).notice).toEqual({ status: 'NEEDS_ATTENTION', text: 'Enter the code', actionUrl: 'https://ls/approve/x' });
    expect(mapLoyaltySyncEvent(ev({ type: 'ApprovalRequested', detail: {} })).notice!.text).toBe('LoyaltySync needs you to act.');
  });
  it('falls back to the event time and the first observation’s provider', () => {
    const m = mapLoyaltySyncEvent(ev({ account: null, observations: [{ ...obs('ACCOUNT', 'balance', 5), observedAt: 'bad', provider: 'DL_SKYMILES', ruleConfidence: 300 }] }));
    expect(m.provider).toBe('DL_SKYMILES');
    expect(m.observations[0]).toMatchObject({ observedAt: NOW, ruleConfidence: 100 });
    expect(mapLoyaltySyncEvent(ev({ type: 'Unknown', observations: [] })).kind).toBe('IGNORED');
  });
});

describe('syncResultObservations', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { syncResultObservations: obs, mapLoyaltySyncEvent: map } = require('../../../src/domain/loyaltysync-events') as typeof import('../../../src/domain/loyaltysync-events');
  const ev = (detail: Record<string, unknown>, type = 'SyncResult') =>
    ({ id: 'e1', type, occurredAt: '2026-12-01T00:00:00.000Z', household: { id: 'h', externalRef: 'h' }, member: { id: 'm', externalRef: 'm', displayName: 'A' }, subject: null, link: { id: 'l', tier: 'AGENT' }, reliability: 70, observations: [], detail }) as never;

  it('turns the summary into balance and status observations the ingest already understands', () => {
    const o = obs(ev({ providerCode: 'HH_HONORS', balances: { primary: 485000, pending: 1200, unit: 'POINTS' }, eliteStatus: { tier: 'Diamond', expiresAt: '2027-12-31' }, benefits: [] }));
    expect(o.map((x: { field: string }) => x.field)).toEqual(['balance', 'pendingBalance', 'statusLevel', 'status']);
    const m = map({ ...(ev({}) as object), observations: o } as never);
    expect(m.kind).toBe('OBSERVATIONS');
    expect(m.observations.find((x) => x.field === 'balance')?.value).toBe(485000);
    expect(m.observations.find((x) => x.field === 'status')?.value).toMatchObject({ level: 'Diamond' });
  });

  it('leaves out cash balances, empty summaries and other event types', () => {
    expect(obs(ev({ balances: { primary: 1234, pending: 0, unit: 'CENTS' }, eliteStatus: null }))).toEqual([]);
    expect(obs(ev({ balances: null, eliteStatus: null }))).toEqual([]);
    expect(obs(ev({ balances: { primary: 5, unit: 'POINTS' } }, 'PointsUpdated'))).toEqual([]);
  });

  it('extracts certificate benefits from SyncResult into CERTIFICATE observations', () => {
    const o = obs(
      ev({
        providerCode: 'HYATT',
        balances: { primary: 40000, pending: null, unit: 'POINTS' },
        eliteStatus: null,
        benefits: [
          { kind: 'FREE_NIGHT', name: 'Category 1-4 Free Night ×2', expiresAt: '2027-06-30', valueCents: 25000 },
          { kind: 'CREDIT', name: 'Statement credit (ignored here)', expiresAt: '2027-12-31', valueCents: 5000 },
        ],
      }),
    );
    expect(o.map((x: { field: string }) => x.field)).toEqual(['balance', 'certificate']);
    const m = map({ ...(ev({}) as object), observations: o } as never);
    expect(m.observations.find((x) => x.field === 'certificate')?.value).toMatchObject({
      category: 'FREE_NIGHT',
      name: 'Category 1-4 Free Night',
      quantity: 2,
    });
  });
});
