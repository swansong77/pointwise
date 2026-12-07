'use client';

import Link from 'next/link';
import { ActionCenterPanel } from '@/components/chief-center';
import { PageHeader, Panel, Spinner } from '@/components/ui';
import type { ChiefOverview } from '@/lib/chief';
import { money } from '@/lib/format';
import { useAuthedQuery } from '@/lib/queries';

const SHORTCUTS: Array<[string, string, string]> = [
  ['/offers/expirations', 'Expiring offers', '🏷️'],
  ['/certificates/expirations', 'Expiring certificates', '🎟️'],
  ['/loyalty?tab=overview#expirations', 'Expiring points', '⏳'],
  ['/benefits', 'Unused benefits', '🎁'],
  ['/next-card', 'Recommended applications', '💳'],
  ['/travel', 'Travel opportunities', '✈️'],
  ['/offers/plan', 'Shopping opportunities', '🛍️'],
  ['/chief-of-staff', 'High-value tasks', '🏛️'],
];

/** Everything that needs doing, in one place, so nobody hunts through pages for it. */
export default function ActionCenterPage() {
  const o = useAuthedQuery<ChiefOverview>(['chief', 'overview'], '/chief/overview');
  const s = o.data?.summary;
  return (
    <div className="space-y-6" data-testid="action-center">
      <PageHeader title="Action Center" subtitle="Everything worth doing, ranked by when — expiring offers, certificates and points, unused benefits and opportunities." />
      {o.isLoading && <Spinner label="Loading actions" />}
      {s && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="action-stats">
          {[
            ['Value at risk', money(s.valueAtRiskCents)],
            ['Points at risk', s.pointsAtRisk.toLocaleString('en-US')],
            ['Certificates expiring', String(s.certificatesExpiring)],
            ['New high-value offers', String(s.newHighValueOffers)],
          ].map(([label, value]) => (
            <div key={label} className="rounded-2xl border border-slate-200 bg-white p-4">
              <p className="text-xs uppercase tracking-wide text-slate-500">{label}</p>
              <p className="mt-1 text-2xl font-semibold text-slate-900">{value}</p>
            </div>
          ))}
        </div>
      )}
      {o.data && <ActionCenterPanel center={o.data.center} />}
      <Panel title="By kind" data-testid="action-kinds">
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {SHORTCUTS.map(([href, label, icon]) => (
            <li key={href}>
              <Link href={href} className="flex items-center gap-2 rounded-xl border border-slate-100 p-3 text-sm hover:border-brand-200 hover:bg-brand-50/40">
                <span aria-hidden>{icon}</span>
                <span className="font-medium text-slate-900">{label}</span>
              </Link>
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}
