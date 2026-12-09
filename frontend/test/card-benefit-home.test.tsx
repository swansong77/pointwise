import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CardBenefitHome } from '../src/components/card-benefit-home';
import type { BenefitView } from '../src/lib/portfolio-types';

vi.mock('../src/lib/queries', () => ({
  useApiMutation: () => ({ mutate: vi.fn(), isPending: false, variables: undefined }),
}));

const PLAT_BENEFITS: BenefitView[] = [
  {
    id: 'b-airline',
    name: 'Airline Fee Credit',
    kind: 'CREDIT',
    category: { slug: 'airline', name: 'Airline credits' },
    period: 'ANNUAL',
    periodMonths: 12,
    basis: 'CALENDAR',
    amountPerPeriodCents: 20000,
    annualValueCents: 20000,
    howIssued: 'Statement credit on airline incidentals',
    actionNeeded: null,
    notes: null,
    enabled: true,
    walletCard: { id: 'wc-plat', name: 'Platinum Card', issuer: 'American Express', color: '#111', profileId: null, cardholder: 'PRIMARY', status: 'APPROVED' },
    currentPeriod: {
      start: '2026-01-01T00:00:00.000Z',
      end: '2027-01-01T00:00:00.000Z',
      lastDay: '2026-12-31T00:00:00.000Z',
      allocatedCents: 20000,
      usedCents: 15000,
      remainingCents: 5000,
      percentUsed: 75,
      status: 'PARTIAL',
      daysLeft: 22,
    },
    renewsAt: '2027-01-01T00:00:00.000Z',
    year: { annualValueCents: 20000, usedThisYearCents: 15000, remainingThisYearCents: 5000, missedCents: 0 },
    usages: [],
    intelligence: {
      lifecycleState: 'PARTIALLY_USED',
      group: 'AIRLINE',
      enrollmentRequired: true,
      enrollmentStatus: 'ENROLLED',
      eligibilityRules: 'Select one airline each January.',
      termsSummary: '$200 calendar year cap.',
      estimatedAnnualValueCents: 20000,
      recommendation: '$50 remaining — schedule use within 22 days.',
      expirationLabel: '22 days left',
      opportunityScore: 8000,
    },
  },
  {
    id: 'b-saks',
    name: 'Saks Fifth Avenue Credit',
    kind: 'CREDIT',
    category: { slug: 'shopping', name: 'Shopping credits' },
    period: 'SEMIANNUAL',
    periodMonths: 6,
    basis: 'CALENDAR',
    amountPerPeriodCents: 5000,
    annualValueCents: 10000,
    howIssued: '$50 Jan-Jun, $50 Jul-Dec',
    actionNeeded: 'Enroll in Amex Benefits',
    notes: null,
    enabled: true,
    walletCard: { id: 'wc-plat', name: 'Platinum Card', issuer: 'American Express', color: '#111', profileId: null, cardholder: 'PRIMARY', status: 'APPROVED' },
    currentPeriod: {
      start: '2026-07-01T00:00:00.000Z',
      end: '2027-01-01T00:00:00.000Z',
      lastDay: '2026-12-31T00:00:00.000Z',
      allocatedCents: 5000,
      usedCents: 0,
      remainingCents: 5000,
      percentUsed: 0,
      status: 'UNUSED',
      daysLeft: 22,
    },
    renewsAt: '2027-01-01T00:00:00.000Z',
    year: { annualValueCents: 10000, usedThisYearCents: 0, remainingThisYearCents: 10000, missedCents: 0 },
    usages: [],
    intelligence: {
      lifecycleState: 'AVAILABLE',
      group: 'SHOPPING',
      enrollmentRequired: true,
      enrollmentStatus: 'ACTION_NEEDED',
      eligibilityRules: 'Valid at Saks or saks.com.',
      termsSummary: 'Enrollment required.',
      estimatedAnnualValueCents: 10000,
      recommendation: 'Action needed: Enroll in Amex Benefits before spending.',
      expirationLabel: '22 days left',
      opportunityScore: 9500,
    },
  },
];

describe('CardBenefitHome UI', () => {
  it('renders totals, Value Recovery Opportunities, enrollment action, and expandable terms', () => {
    const qc = new QueryClient();
    render(
      <QueryClientProvider client={qc}>
        <CardBenefitHome
          walletCardId="wc-plat"
          cardName="The Platinum Card from American Express"
          annualFeeCents={69500}
          benefits={PLAT_BENEFITS}
          availableCatalogCount={2}
          intelligence={{
            totals: {
              annualFeeCents: 69500,
              annualValueCents: 30000,
              usedValueCents: 15000,
              remainingValueCents: 15000,
              currentPeriodRemainingCents: 10000,
              missedValueCents: 0,
              utilizationRatePct: 50,
              netRealizedValueCents: -54500,
              projectedTotalValueCents: -39500,
              benefitCount: 2,
              enrollmentNeededCount: 1,
              expiringSoonCount: 0,
            },
            opportunities: [
              {
                benefitId: 'b-saks',
                name: 'Saks Fifth Avenue Credit',
                group: 'SHOPPING',
                lifecycleState: 'AVAILABLE',
                enrollmentStatus: 'ACTION_NEEDED',
                remainingCents: 5000,
                estimatedValueCents: 5000,
                daysLeft: 22,
                score: 9500,
                headline: '$50 Saks Fifth Avenue Credit',
                actionText: 'Action needed: Enroll in Amex Benefits before spending.',
              },
            ],
          }}
        />
      </QueryClientProvider>,
    );

    expect(screen.getByTestId('benefit-home-totals').textContent).toContain('$300');
    expect(screen.getByTestId('benefit-home-totals').textContent).toContain('50% utilization');
    expect(screen.getByTestId('activate-catalog-benefits').textContent).toContain('2 catalog benefits ready');
    expect(screen.getByTestId('benefit-opportunities').textContent).toContain('$50 Saks Fifth Avenue Credit');
    expect(screen.getByText('Mark enrolled')).toBeTruthy();

    fireEvent.click(screen.getAllByText('Terms & history')[0]);
    expect(screen.getByText('Select one airline each January.')).toBeTruthy();
  });
});
