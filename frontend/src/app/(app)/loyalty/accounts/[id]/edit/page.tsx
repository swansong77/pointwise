'use client';

import Link from 'next/link';
import { use } from 'react';
import { AccountEditForm } from '@/components/account-edit';

/** Edit one loyalty account: owner, identifier, sign-in, expiry and update settings. */
export default function EditLoyaltyAccountPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <Link href="/loyalty?tab=programs" className="text-sm text-brand-700 hover:underline">
        ← Programs & balances
      </Link>
      <AccountEditForm id={id} />
    </div>
  );
}
