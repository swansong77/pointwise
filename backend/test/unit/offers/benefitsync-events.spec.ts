import { createHmac } from 'crypto';
import { matchUserBenefit, offerItem } from '../../../src/domain/benefitsync-events';
import { isFor, SyncEvent, verifySyncSignature } from '../../../src/domain/sync-events';

const NOW = new Date('2026-11-30T12:00:00Z');
const sign = (secret: string, body: string, at = NOW) => {
  const t = Math.floor(at.getTime() / 1000);
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
};
const ev = (o: Partial<SyncEvent>): SyncEvent => ({ schema: 'sync-platform/event@1', service: 'benefitsync', id: 'e1', type: 'OfferAdded', occurredAt: NOW.toISOString(), household: { id: 'h', externalRef: 'h_x' }, member: { id: 'm', externalRef: 'm_x', displayName: 'Alex' }, subject: { id: 'card-1', kind: 'CARD', provider: 'AMEX', type: 'AMEX_PLATINUM', last4: '1001', label: null }, link: { id: 'l', tier: 'AGENT' }, reliability: 70, observations: [], detail: {}, ...o });

describe('sync-platform events', () => {
  it('signature: what was signed, within 5 minutes', () => {
    const body = '{"id":"e1"}';
    expect(verifySyncSignature('s', body, sign('s', body), NOW)).toBe(true);
    expect(verifySyncSignature('s', body + ' ', sign('s', body), NOW)).toBe(false);
    expect(verifySyncSignature('s', body, sign('s', body, new Date(NOW.getTime() - 400_000)), NOW)).toBe(false);
    expect(verifySyncSignature('', body, sign('', body), NOW)).toBe(false);
    expect(verifySyncSignature('s', body, undefined, NOW)).toBe(false);
    expect(verifySyncSignature('s', body, 't=x,v1=1', NOW)).toBe(false);
    expect(verifySyncSignature('s', body, `t=${Math.floor(NOW.getTime() / 1000)},v1=ab`, NOW)).toBe(false);
  });
  it('each receiver takes only its own service', () => {
    expect(isFor(ev({}), 'benefitsync')).toBe(true);
    expect(isFor(ev({}), 'loyaltysync')).toBe(false);
    expect(isFor(ev({ schema: undefined, service: undefined }), 'loyaltysync')).toBe(true);
    expect(isFor(ev({ schema: undefined, service: undefined }), 'benefitsync')).toBe(false);
    expect(isFor(ev({ schema: 'other@2' }), 'benefitsync')).toBe(false);
  });
});

describe('BenefitSync mapping', () => {
  const benefits = [
    { id: 'uber', name: 'Uber Cash', amountPerPeriodCents: 1500, categorySlug: 'rideshare' },
    { id: 'dig', name: 'Digital Entertainment Credit', amountPerPeriodCents: 2500, categorySlug: 'streaming' },
    { id: 'tiny', name: 'Resy credit', amountPerPeriodCents: 100, categorySlug: 'dining' },
  ];
  it('matches a reported use to the member’s benefit by name, then shared words, then category', () => {
    expect(matchUserBenefit({ name: 'Uber Cash', category: 'rideshare', valueCents: 1500 }, benefits)?.id).toBe('uber');
    expect(matchUserBenefit({ name: 'Digital Entertainment', category: 'streaming', valueCents: 2500 }, benefits)?.id).toBe('dig');
    expect(matchUserBenefit({ name: 'Monthly rides', category: 'rideshare', valueCents: 1500 }, benefits)?.id).toBe('uber');
    // a benefit far smaller than the reported period value is not the same benefit
    expect(matchUserBenefit({ name: 'Resy dining credit', category: 'dining', valueCents: 10000 }, benefits)).toBeNull();
    expect(matchUserBenefit({ name: 'Nothing alike', category: 'x', valueCents: 0 }, benefits)).toBeNull();
  });
  it('an offer event is one inventory item keyed by BenefitSync ids', () => {
    const d = { offerId: 'o1', externalKey: 'off-coffee', program: 'OTHER', merchant: 'Mock Coffee', title: 'Spend $20, get $5 back', spendCents: 2000, rewardCents: 500, percentBp: null, capCents: null, expiresAt: '2026-12-20T00:00:00.000Z', state: 'ADDED' as const };
    expect(offerItem(ev({}), d)).toMatchObject({ externalId: 'o1', cardKey: 'card-1', merchantText: 'Mock Coffee', valueCents: 500, minSpendCents: 2000, offerType: 'STATEMENT_CREDIT', enrolled: true, endsAt: new Date('2026-12-20T00:00:00Z') });
    expect(offerItem(ev({ subject: null }), { ...d, state: 'AVAILABLE', rewardCents: null, percentBp: 1000, capCents: 1500, expiresAt: null })).toMatchObject({ cardKey: '', offerType: 'CASHBACK_PERCENT', percent: 10, valueCents: 1500, enrolled: false, endsAt: null });
    expect(offerItem(ev({ type: 'OfferEnrollmentResult' }), { ...d, state: 'AVAILABLE', status: 'DONE', rewardCents: null })).toMatchObject({ enrolled: true, valueCents: 0 });
  });
});
