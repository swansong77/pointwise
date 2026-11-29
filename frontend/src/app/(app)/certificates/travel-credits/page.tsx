'use client';

import { PageHeader } from '@/components/ui';
import { CertificateList } from '@/components/loyalty-tracker';
import { CERT_PAGES } from '@/lib/loyalty-tracker';

const PAGE = CERT_PAGES['travel-credits'];

export default function CertificateKindPage() {
  return (
    <div className="space-y-6">
      <PageHeader title={PAGE.title} subtitle={PAGE.subtitle} />
      <CertificateList category={PAGE.category} title={PAGE.title} />
    </div>
  );
}
