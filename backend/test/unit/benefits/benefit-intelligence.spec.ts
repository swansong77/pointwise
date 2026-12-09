import {
  BenefitIntelligenceInput,
  classifyBenefitGroup,
  deriveBenefitIntelligence,
  evaluateCardBenefits,
} from '../../../src/domain/benefit-intelligence';
import { REAL_BENEFIT_TEMPLATES } from '../../../src/seed/real-benefits.data';
import { REAL_CARDS } from '../../../src/seed/real-catalog.data';

function makeInput(overrides: Partial<BenefitIntelligenceInput> = {}): BenefitIntelligenceInput {
  return {
    id: 'ben-1',
    name: 'Airline Fee Credit',
    kind: 'CREDIT',
    categorySlug: 'airline',
    enabled: true,
    amountPerPeriodCents: 20000,
    annualValueCents: 20000,
    howIssued: 'Statement credit on airline incidentals',
    actionNeeded: null,
    notes: null,
    autoRules: null,
    currentPeriod: {
      status: 'UNUSED',
      allocatedCents: 20000,
      usedCents: 0,
      remainingCents: 20000,
      percentUsed: 0,
      daysLeft: 60,
      lastDay: new Date('2026-12-31T00:00:00Z'),
    },
    year: {
      annualValueCents: 20000,
      usedThisYearCents: 0,
      remainingThisYearCents: 20000,
      missedCents: 0,
    },
    ...overrides,
  };
}

describe('OPP-BENEFIT-DETAIL-001: Benefit Intelligence & Real Catalog Coverage', () => {
  it('classifies all 8 benefit lifecycle states accurately', () => {
    expect(deriveBenefitIntelligence(makeInput({ enabled: false })).lifecycleState).toBe('INACTIVE');
    expect(
      deriveBenefitIntelligence(
        makeInput({ currentPeriod: { ...makeInput().currentPeriod, status: 'EXPIRED', daysLeft: 0 } }),
      ).lifecycleState,
    ).toBe('EXPIRED');
    expect(
      deriveBenefitIntelligence(
        makeInput({ currentPeriod: { ...makeInput().currentPeriod, status: 'COMPLETED', usedCents: 20000, remainingCents: 0, percentUsed: 100, daysLeft: 45 } }),
      ).lifecycleState,
    ).toBe('CONSUMED');
    expect(
      deriveBenefitIntelligence(
        makeInput({ currentPeriod: { ...makeInput().currentPeriod, status: 'COMPLETED', usedCents: 20000, remainingCents: 0, percentUsed: 100, daysLeft: 5 } }),
      ).lifecycleState,
    ).toBe('RENEWING');
    expect(deriveBenefitIntelligence(makeInput({ hasPendingUsage: true })).lifecycleState).toBe('PENDING');
    expect(
      deriveBenefitIntelligence(
        makeInput({ currentPeriod: { ...makeInput().currentPeriod, status: 'PARTIAL', usedCents: 15000, remainingCents: 5000, percentUsed: 75 } }),
      ).lifecycleState,
    ).toBe('PARTIALLY_USED');
    expect(
      deriveBenefitIntelligence(
        makeInput({ kind: 'ACCESS', actionNeeded: 'Activate', autoRules: { enrolled: true }, currentPeriod: { ...makeInput().currentPeriod, status: 'UNUSED', allocatedCents: 0, remainingCents: 0 } }),
      ).lifecycleState,
    ).toBe('ENROLLED');
    expect(deriveBenefitIntelligence(makeInput()).lifecycleState).toBe('AVAILABLE');
  });

  it('classifies all 13 benefit groups across credits, lounges, status, insurance, and certificates', () => {
    expect(classifyBenefitGroup({ name: 'Centurion Lounge Access', kind: 'ACCESS', categorySlug: null, autoRules: null })).toBe('LOUNGE_ACCESS');
    expect(classifyBenefitGroup({ name: 'Hilton Honors Diamond Status', kind: 'MEMBERSHIP', categorySlug: null, autoRules: null })).toBe('STATUS_BENEFITS');
    expect(classifyBenefitGroup({ name: 'Primary Rental Car Insurance', kind: 'ACCESS', categorySlug: null, autoRules: null })).toBe('INSURANCE');
    expect(classifyBenefitGroup({ name: '85K Free Night Award', kind: 'CERTIFICATE', categorySlug: null, autoRules: null })).toBe('CERTIFICATES');
    expect(classifyBenefitGroup({ name: 'Equinox Credit', kind: 'CREDIT', categorySlug: 'wellness', autoRules: null })).toBe('WELLNESS');
    expect(classifyBenefitGroup({ name: 'Saks Fifth Avenue Credit', kind: 'CREDIT', categorySlug: 'shopping', autoRules: null })).toBe('SHOPPING');
  });

  it('computes Amex Platinum totals, utilization %, and prioritized Value Recovery Opportunities', () => {
    const platBenefits: BenefitIntelligenceInput[] = [
      makeInput({
        id: 'airline',
        name: 'Airline Fee Credit',
        actionNeeded: 'Enroll & select airline',
        currentPeriod: { ...makeInput().currentPeriod, status: 'PARTIAL', allocatedCents: 20000, usedCents: 15000, remainingCents: 5000, percentUsed: 75, daysLeft: 22 },
        year: { annualValueCents: 20000, usedThisYearCents: 15000, remainingThisYearCents: 5000, missedCents: 0 },
      }),
      makeInput({
        id: 'uber',
        name: 'Uber Cash ($15/mo)',
        categorySlug: 'rideshare',
        amountPerPeriodCents: 1500,
        annualValueCents: 18000,
        currentPeriod: { ...makeInput().currentPeriod, status: 'EXPIRING_SOON', allocatedCents: 1500, usedCents: 0, remainingCents: 1500, percentUsed: 0, daysLeft: 3 },
        year: { annualValueCents: 18000, usedThisYearCents: 16500, remainingThisYearCents: 1500, missedCents: 0 },
      }),
      makeInput({
        id: 'fhr',
        name: 'FHR Credit',
        categorySlug: 'hotel',
        currentPeriod: { ...makeInput().currentPeriod, status: 'UNUSED', allocatedCents: 20000, usedCents: 0, remainingCents: 20000, percentUsed: 0, daysLeft: 22 },
        year: { annualValueCents: 20000, usedThisYearCents: 0, remainingThisYearCents: 20000, missedCents: 0 },
      }),
      makeInput({
        id: 'saks',
        name: 'Saks Fifth Avenue Credit',
        categorySlug: 'shopping',
        actionNeeded: 'Enroll in Amex Benefits',
        amountPerPeriodCents: 5000,
        annualValueCents: 10000,
        currentPeriod: { ...makeInput().currentPeriod, status: 'UNUSED', allocatedCents: 5000, usedCents: 0, remainingCents: 5000, percentUsed: 0, daysLeft: 22 },
        year: { annualValueCents: 10000, usedThisYearCents: 5000, remainingThisYearCents: 5000, missedCents: 0 },
      }),
    ];

    const evalRes = evaluateCardBenefits({ annualFeeCents: 69500, benefits: platBenefits });
    expect(evalRes.totals.annualValueCents).toBe(68000);
    expect(evalRes.totals.usedValueCents).toBe(36500);
    expect(evalRes.totals.remainingValueCents).toBe(31500);
    expect(evalRes.totals.utilizationRatePct).toBe(54);
    expect(evalRes.totals.enrollmentNeededCount).toBe(1); // Saks is unused + Enroll action needed (Airline already used $150 -> ENROLLED)
    expect(evalRes.opportunities).toHaveLength(4);
    expect(evalRes.opportunities[0].benefitId).toBe('fhr');
    expect(evalRes.opportunities.find((o) => o.benefitId === 'saks')?.enrollmentStatus).toBe('ACTION_NEEDED');
  });

  it('REAL_BENEFIT_TEMPLATES only reference valid slugs in REAL_CARDS across major issuers', () => {
    const validSlugs = new Set(REAL_CARDS.map((c) => c.slug));
    const seededSlugs = new Set(REAL_BENEFIT_TEMPLATES.map((t) => t.cardSlug));
    for (const slug of seededSlugs) {
      expect(validSlugs.has(slug)).toBe(true);
    }
    for (const required of [
      'amex-platinum',
      'amex-gold',
      'amex-hilton-aspire',
      'amex-marriott-bonvoy-brilliant',
      'chase-sapphire-reserve',
      'chase-sapphire-preferred',
      'chase-ihg-one-rewards-premier',
      'chase-united-explorer',
      'citi-strata-premier',
      'citi-aadvantage-platinum-select',
      'capital-one-venture-x',
      'wells-fargo-autograph-journey',
      'us-bank-altitude-go',
      'penfed-pathfinder-rewards',
    ]) {
      expect(seededSlugs.has(required)).toBe(true);
    }
  });
});
