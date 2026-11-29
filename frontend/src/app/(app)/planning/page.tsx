'use client';

import { SectionHub } from '@/components/section-hub';
import { RedemptionPlanner } from '@/components/loyalty-tracker';
import { money, shortDate } from '@/lib/format';
import type { PlannedPurchase } from '@/lib/offer-intel';
import { useAuthedQuery } from '@/lib/queries';

/** Planning overview: future purchases and trips, and the tools to plan them. */
export default function PlanningHubPage() {
  const planned = useAuthedQuery<PlannedPurchase[]>(['offer-intel', 'planned'], '/offers/intel/planned');
  const open = (planned.data ?? []).filter((p) => !p.status || p.status === 'PLANNED');
  return (
    <SectionHub
      section="planning"
      title="Planning"
      subtitle="Plan purchases and trips so the right card, offer and points are ready when you need them."
      loading={planned.isLoading}
      stats={planned.data && [
        { label: 'Future purchases', value: String(open.length), href: '/offers/plan' },
        { label: 'Planned spend', value: money(open.reduce((n, p) => n + p.amountCents, 0)), href: '/offers/plan' },
      ]}
      activity={
        open.length > 0 ? (
          <ul className="divide-y divide-slate-100 text-sm" data-testid="planned-list">
            {open.slice(0, 6).map((p) => (
              <li key={p.id} className="flex justify-between gap-2 py-2">
                <span>{p.merchantText}{p.item ? ` — ${p.item}` : ''}</span>
                <span className="text-slate-600">{money(p.amountCents)}{p.plannedFor ? ` · ${shortDate(p.plannedFor)}` : ''}</span>
              </li>
            ))}
          </ul>
        ) : undefined
      }
    >
      <RedemptionPlanner />
    </SectionHub>
  );
}
