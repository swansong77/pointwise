import { ConnectorError, ConnectorRegistry } from '../../../src/offer-automation/connector';
import { defaultMockOffers, getMockOffers, MockConnector, resetMock, setMockOffers } from '../../../src/offer-automation/mock-connector';
import { defaultRegistry } from '../../../src/offer-automation/offer-automation.module';
import { redact } from '../../../src/offer-automation/redact';

describe('redaction', () => {
  it('removes anything secret-looking, at any depth', () => {
    const out = redact({ merchant: 'Hilton', password: 'x', nested: { sessionToken: 'y', ok: 1, list: [{ otpCode: '123', n: 2 }] }, authorization: 'Bearer z' });
    expect(JSON.stringify(out)).not.toMatch(/"x"|"y"|123|Bearer/);
    expect(out.merchant).toBe('Hilton');
    expect((out.nested as { ok: number }).ok).toBe(1);
    expect(redact('plain')).toBe('plain');
    expect(redact(null)).toBeNull();
  });
});

describe('sources PointWise reads without signing in', () => {
  it('only the mock issuer is registered; real issuers are connected through BenefitSync', () => {
    const r = defaultRegistry();
    expect(r.list()).toEqual([{ id: 'mock', issuers: ['mock bank'], verified: true, canEnroll: true }]);
    for (const name of ['American Express', 'Chase', 'Citi', 'Bank of America', 'Capital One', 'Wells Fargo']) expect(r.forIssuer(name)).toBeUndefined();
    expect(new ConnectorRegistry().get('x')).toBeUndefined();
    expect(new ConnectorError('NETWORK', 'm').kind).toBe('NETWORK');
  });
});

describe('mock issuer (no sign-in, keyed by the account label)', () => {
  const ctx = (label: string, accountId = `acct-${label}`) => ({ accountId, accountLabel: label, offersUrl: null });
  const mock = new MockConnector();
  beforeEach(() => resetMock());

  it('lists, enrolls, reports already added, and shows the add on the next read', async () => {
    expect((await mock.fetchInventory(ctx('u1'))).items).toHaveLength(3);
    expect((await mock.enroll({ externalId: 'hilton-250', cardKey: '' }, ctx('u1'))).outcome).toBe('SUCCESS');
    expect((await mock.enroll({ externalId: 'hilton-250', cardKey: '' }, ctx('u1'))).outcome).toBe('ALREADY_ADDED');
    expect((await mock.enroll({ externalId: 'gone', cardKey: '' }, ctx('u1'))).outcome).toBe('FAILURE');
    expect((await mock.fetchInventory(ctx('u1'))).items.find((i) => i.externalId === 'hilton-250')!.enrolled).toBe(true);
    expect((await mock.healthCheck()).ok).toBe(true);
  });

  it('a flaky site, a refused add and a half-done add', async () => {
    setMockOffers('flaky', defaultMockOffers());
    await expect(mock.fetchInventory(ctx('flaky'))).rejects.toMatchObject({ kind: 'NETWORK' });
    expect((await mock.fetchInventory(ctx('flaky'))).items).toHaveLength(3);
    for (const [label, outcome] of [['enrollfail', 'FAILURE'], ['partial', 'PARTIAL']] as const) expect((await mock.enroll({ externalId: 'hilton-250', cardKey: '' }, ctx(label))).outcome).toBe(outcome);
    expect(getMockOffers('nobody')).toEqual([]);
    // two accounts with the same label keep their own state
    expect((await mock.enroll({ externalId: 'coffee-2', cardKey: '' }, ctx('same', 'x1'))).outcome).toBe('SUCCESS');
    expect((await mock.fetchInventory(ctx('same', 'x2'))).items.find((i) => i.externalId === 'coffee-2')!.enrolled).toBe(false);
    setMockOffers('same', []);
    expect((await mock.fetchInventory(ctx('same', 'x1'))).items).toEqual([]);
  });
});
