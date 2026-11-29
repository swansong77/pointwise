'use client';

import { PageHeader } from '@/components/ui';
import { ProgramDirectory } from '@/components/loyalty-tracker';

export default function DirectoryPage() {
  return (
    <div className="space-y-6">
      <PageHeader title="Program directory" subtitle="Every loyalty program and bank currency PointWise knows: how its points expire and what a point is worth for planning." />
      <ProgramDirectory />
    </div>
  );
}
