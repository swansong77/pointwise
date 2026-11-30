'use client';

import { PageHeader } from '@/components/ui';
import { LoyaltySummaryView } from '@/components/loyalty-tracker';

/** Transferable bank points (Membership Rewards, Ultimate Rewards, ThankYou, Capital One, Bilt) across the household. */
export default function BankRewardsPage() {
  return (
    <div className="space-y-6">
      <PageHeader title="Bank rewards" subtitle="Transferable bank points for the whole household; see Transfer Bonuses for where they can go." />
      <LoyaltySummaryView only="bank" />
    </div>
  );
}
