'use client';

import { SectionHub } from '@/components/section-hub';
import { money } from '@/lib/format';
import type { SavingsSummary } from '@/lib/offer-dashboards';
import type { SpendSummary } from '@/lib/spend';
import { useAuthedQuery } from '@/lib/queries';

/** Analytics overview: the headline numbers that exist today; the deeper reports are on their way. */
export default function AnalyticsHubPage() {
  const sav = useAuthedQuery<SavingsSummary>(['offers', 'savings'], '/offers/intel/savings');
  const spend = useAuthedQuery<SpendSummary>(['spending', 'summary'], '/spending/summary?days=30');
  const t = sav.data?.totals;
  return (
    <SectionHub
      section="analytics"
      title="Analytics"
      subtitle="Value created, savings, spending and rewards performance."
      loading={sav.isLoading || spend.isLoading}
      stats={[
        ...(t
          ? [
              { label: 'Saved with offers', value: money(t.savedCents), href: '/offers/savings' },
              { label: 'Credits this year', value: money(t.creditsThisYearCents), href: '/benefits' },
              { label: 'Missed', value: money(t.missedCents), href: '/offers/savings' },
            ]
          : []),
        ...(spend.data ? [{ label: 'Spent (30 days)', value: money(spend.data.totalCents), href: '/spending' }] : []),
      ]}
      activity={
        sav.data && sav.data.byMonth.length > 0 ? (
          <ul className="divide-y divide-slate-100 text-sm">
            {sav.data.byMonth.slice(-6).map((m) => (
              <li key={m.month} className="flex justify-between py-2">
                <span>{m.month}</span>
                <span>{money(m.actualCents)} saved</span>
              </li>
            ))}
          </ul>
        ) : undefined
      }
    />
  );
}
