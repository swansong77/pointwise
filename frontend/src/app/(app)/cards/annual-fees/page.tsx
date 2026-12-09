import Link from 'next/link';
import { ChiefFees } from '@/components/chief-fees';
import { PageHeader } from '@/components/ui';

export default function AnnualFeesPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Annual fees & renewals"
        subtitle="What each card costs, what it returned over the last 12 months, and whether to keep, ask for retention, product-change, or cancel."
        action={
          <div className="flex flex-wrap gap-2">
            <Link href="/portfolio" className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
              Portfolio value
            </Link>
            <Link href="/wallet" className="rounded-lg bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700">
              Manage cards
            </Link>
          </div>
        }
      />
      <ChiefFees />
    </div>
  );
}
