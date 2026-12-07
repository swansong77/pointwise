import { implausibleDrop } from '../../../src/domain/sanity';
import { topUpCents } from '../../../src/domain/benefitsync-events';
import { AGENT_RELIABILITY, mapLoyaltySyncEvent, reliabilityFor } from '../../../src/domain/loyaltysync-events';

describe('a large balance drop is held for the member', () => {
  it('flags an unexplained drop of half the balance and at least 5,000 points', () => {
    expect(implausibleDrop({ before: 80_000, after: 8_000, reliability: 80, explainedPoints: 0 })).toMatch(/80,000 to 8,000/);
  });
  it('lets through small drops, redemptions that explain it, rises and official APIs', () => {
    expect(implausibleDrop({ before: 8_000, after: 3_500, reliability: 80, explainedPoints: 0 })).toBeNull(); // under 5,000
    expect(implausibleDrop({ before: 80_000, after: 50_000, reliability: 80, explainedPoints: 0 })).toBeNull(); // under half
    expect(implausibleDrop({ before: 80_000, after: 8_000, reliability: 80, explainedPoints: 70_000 })).toBeNull();
    expect(implausibleDrop({ before: 8_000, after: 80_000, reliability: 80, explainedPoints: 0 })).toBeNull();
    expect(implausibleDrop({ before: 80_000, after: 8_000, reliability: 100, explainedPoints: 0 })).toBeNull();
    expect(implausibleDrop({ before: null, after: 8_000, reliability: 70, explainedPoints: 0 })).toBeNull();
  });
});

describe('BenefitSync usage tops up, never double-counts', () => {
  it('adds only what the period total says is missing', () => {
    expect(topUpCents(50_00, 50_00, 0)).toBe(50_00);
    expect(topUpCents(50_00, 20_00, 30_00)).toBe(20_00); // the extension recorded 30 already
    expect(topUpCents(50_00, 50_00, 50_00)).toBe(0); // the same credit from a statement
    expect(topUpCents(50_00, 50_00, 60_00)).toBe(0); // never lowers
  });
  it('without a period total, records the event amount', () => {
    expect(topUpCents(0, 15_00, 30_00)).toBe(15_00);
    expect(topUpCents(null, 15_00, 0)).toBe(15_00);
  });
});

describe("a sync service reading's reliability", () => {
  it("an agent read without its own reliability counts as the extension's, not an aggregator's", () => {
    expect(reliabilityFor('AGENT', null)).toBe(AGENT_RELIABILITY);
    expect(reliabilityFor(null, undefined)).toBe(AGENT_RELIABILITY);
    expect(reliabilityFor('API', null)).toBeNull(); // the source type's own (official API 100)
    expect(reliabilityFor('AGENT', 85)).toBe(85);
    const m = mapLoyaltySyncEvent({ id: 'e1', type: 'SyncResult', occurredAt: new Date().toISOString(), member: { id: 'm' }, link: { id: 'l', tier: 'AGENT' }, reliability: null, observations: [], detail: {} } as never);
    expect(m.reliability).toBe(70);
  });
});
