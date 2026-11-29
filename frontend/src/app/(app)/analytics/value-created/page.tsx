'use client';

import { PageHeader } from '@/components/ui';
import { ValueCreatedView } from '@/components/loyalty-tracker';

/** Value Created: offers, credits, certificates and points redeemed, points kept from expiring, fees saved and cash back. */
export default function ValueCreatedPage() {
  return (
    <div className="space-y-6">
      <PageHeader title="Value created" subtitle="What PointWise has helped your household capture: lifetime, this year, this month, and by member." />
      <ValueCreatedView />
    </div>
  );
}
