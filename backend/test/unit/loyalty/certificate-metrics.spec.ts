import { certificateMetrics, type CertWorthRow } from '../../../src/domain/certificate-metrics';
import { buildLoyaltySummary } from '../../../src/domain/loyalty-summary';

/** Synthetic household: two members, every certificate type, quantities, entered, estimated and unvalued values. */
const rows: CertWorthRow[] = [
  // Free Night Reward with no cap: counted, no value yet
  { category: 'FREE_NIGHT', member: 'Alex', quantity: 1, valueCents: 0, basis: 'NONE', program: 'Hilton Honors' },
  // a 35K night at 0.7¢: estimated
  { category: 'FREE_NIGHT', member: 'Alex', quantity: 1, valueCents: 24_500, basis: 'ESTIMATED', program: 'Marriott Bonvoy' },
  // anniversary nights × 2 with a value entered (already × quantity)
  { category: 'FREE_NIGHT', member: 'Sam', quantity: 2, valueCents: 60_000, basis: 'ENTERED', program: 'World of Hyatt' },
  { category: 'COMPANION', member: 'Sam', quantity: 1, valueCents: 25_000, basis: 'ENTERED', program: 'Alaska' },
  // 4 lounge passes in one row: 4 certificates, none valued
  { category: 'OTHER', member: 'Sam', quantity: 4, valueCents: 0, basis: 'NONE', program: 'Alaska' },
  // a travel credit is cash (Program credits), never a certificate
  { category: 'TRAVEL_CREDIT', member: 'Alex', quantity: 1, valueCents: 30_000, basis: 'ENTERED', program: 'Capital One' },
];

describe('certificate metrics: one set of totals for the Overview and the Certificates hub', () => {
  const m = certificateMetrics(rows);

  it('counts by quantity, values entered then estimated, and reports what has no value yet', () => {
    expect(m).toMatchObject({ count: 9, valueCents: 109_500, estimatedCents: 24_500, unvaluedCount: 5, programs: 4 });
  });

  it('leaves travel credits out', () => {
    expect(m.byCategory.map((c) => c.category)).not.toContain('TRAVEL_CREDIT');
  });

  it('by category and by member add up to the totals', () => {
    expect(m.byCategory.find((c) => c.category === 'FREE_NIGHT')).toEqual({ category: 'FREE_NIGHT', count: 4, valueCents: 84_500, estimatedCents: 24_500, unvaluedCount: 1 });
    expect(m.byCategory.find((c) => c.category === 'OTHER')).toEqual({ category: 'OTHER', count: 4, valueCents: 0, estimatedCents: 0, unvaluedCount: 4 });
    for (const k of ['count', 'valueCents', 'estimatedCents', 'unvaluedCount'] as const) {
      expect(m.byCategory.reduce((n, c) => n + c[k], 0)).toBe(m[k]);
      expect(m.byMember.reduce((n, c) => n + c[k], 0)).toBe(m[k]);
    }
  });

  it('a row without a basis counts as unvalued only when it is worth nothing', () => {
    expect(certificateMetrics([{ category: 'UPGRADE', member: 'A', quantity: 0, valueCents: 0 }])).toMatchObject({ count: 1, unvaluedCount: 1 });
    expect(certificateMetrics([{ category: 'UPGRADE', member: 'A', quantity: 1, valueCents: 5_000 }])).toMatchObject({ count: 1, unvaluedCount: 0, estimatedCents: 0 });
  });

  it('the Loyalty Overview reports exactly these numbers', () => {
    const s = buildLoyaltySummary([], rows, []);
    expect(s.certificates).toEqual({ count: m.count, valueCents: m.valueCents, estimatedCents: m.estimatedCents, unvaluedCount: m.unvaluedCount, programs: m.programs, byCategory: m.byCategory });
    expect(s.totals.certificatesCents).toBe(m.valueCents);
    expect(s.credits.valueCents).toBe(30_000);
    for (const mm of m.byMember) {
      expect(s.byMember.find((x) => x.member === mm.member)).toMatchObject({ certificatesCount: mm.count, certificatesUnvalued: mm.unvaluedCount, certificatesValueCents: mm.valueCents });
    }
  });
});
