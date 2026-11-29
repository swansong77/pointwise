'use client';

import { PageHeader } from '@/components/ui';
import { ExpiryDashboardView } from '@/components/loyalty-tracker';

/** The expiration dashboard: certificates by 30 / 60 / 90 / 180 days, then points, status and cash back. */
export default function ExpirationsPage() {
  return (
    <div className="space-y-6">
      <PageHeader title="Expiration dashboard" subtitle="Everything that can be lost, by how soon: red under 30 days, orange 30–90, yellow 90–180, green healthy." />
      <ExpiryDashboardView />
    </div>
  );
}
