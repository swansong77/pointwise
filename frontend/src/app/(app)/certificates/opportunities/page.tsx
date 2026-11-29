'use client';

import { PageHeader } from '@/components/ui';
import { CertificateOpportunities } from '@/components/loyalty-tracker';

export default function OpportunitiesPage() {
  return (
    <div className="space-y-6">
      <PageHeader title="Redemption opportunities" subtitle="Where each certificate is worth the most, the most urgent first." />
      <CertificateOpportunities />
    </div>
  );
}
