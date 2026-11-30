'use client';

import { PageHeader } from '@/components/ui';
import { LoyaltySummaryView } from '@/components/loyalty-tracker';

/** Hotel points across the household, by program, with each member's share. */
export default function HotelsPage() {
  return (
    <div className="space-y-6">
      <PageHeader title="Hotel programs" subtitle="Hotel points by program for the whole household. Free night certificates are under Certificates." />
      <LoyaltySummaryView only="hotels" />
    </div>
  );
}
