'use client';

import clsx from 'clsx';
import Link from 'next/link';
import { useState } from 'react';
import { EmptyState, ErrorText, PageHeader, Panel, Spinner } from '@/components/ui';
import { dollars, share, type SpendSummary } from '@/lib/accounts-dashboard';
import { useAuthedQuery } from '@/lib/queries';

const RANGES = [30, 90, 365] as const;

/** Spend Analysis (a credit card optimization tool): where the money went, by category and by card. */
export function SpendAnalysis() {
  const [days, setDays] = useState<(typeof RANGES)[number]>(90);
  const q = useAuthedQuery<SpendSummary>(['spending', 'summary', days], `/spending/summary?days=${days}`);
  return (
    <div className="space-y-6" data-testid="spend-analysis">
      <PageHeader title="Spend analysis" subtitle="Where your spending went, by category and by card, from your imported statements and alerts." />
      <div role="group" aria-label="Period" className="flex gap-1">
        {RANGES.map((d) => (
          <button key={d} type="button" aria-pressed={days === d} onClick={() => setDays(d)} className={clsx('rounded-full px-3 py-1 text-xs', days === d ? 'bg-brand-600 font-semibold text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200')}>
            {d === 365 ? 'Last year' : `Last ${d} days`}
          </button>
        ))}
      </div>
      {q.isLoading && <Spinner />}
      <ErrorText error={q.error} />
      {q.data && q.data.totalCents === 0 && (
        <EmptyState title="No spending yet">
          Import a statement or set up alert forwarding on <Link href="/spending" className="text-brand-700 underline">Spending</Link>.
        </EmptyState>
      )}
      {q.data && q.data.totalCents > 0 && (
        <>
          <p className="text-3xl font-semibold tabular-nums" data-testid="spend-total">
            {dollars(q.data.totalCents)}
          </p>
          <div className="grid gap-6 lg:grid-cols-2">
            <Panel title="By category">
              <ul className="space-y-2 text-sm" data-testid="spend-by-category">
                {q.data.byCategory.map((c) => (
                  <li key={c.category?.id ?? 'none'}>
                    <div className="flex justify-between tabular-nums">
                      <span>{c.category ? <Link href={`/categories/${c.category.slug}`} className="hover:underline">{c.category.name}</Link> : 'Uncategorized'}</span>
                      <span>
                        {dollars(c.amountCents)} · {share(c.amountCents, q.data!.totalCents)}%
                      </span>
                    </div>
                    <div className="mt-1 h-1.5 rounded bg-slate-100">
                      <div className="h-1.5 rounded bg-brand-500" style={{ width: `${share(c.amountCents, q.data!.totalCents)}%` }} />
                    </div>
                  </li>
                ))}
              </ul>
            </Panel>
            <Panel title="By card">
              <ul className="space-y-2 text-sm" data-testid="spend-by-card">
                {q.data.byCard.map((c) => (
                  <li key={c.walletCardId} className="flex justify-between tabular-nums">
                    <Link href={`/wallet/${c.walletCardId}`} className="hover:underline">
                      {c.name}
                    </Link>
                    <span>
                      {dollars(c.amountCents)} · {c.count} purchase{c.count === 1 ? '' : 's'}
                    </span>
                  </li>
                ))}
              </ul>
            </Panel>
          </div>
          <p className="text-sm text-slate-600">
            Check which card earns most for a place on <Link href="/merchants" className="text-brand-700 underline">Merchant lookup</Link>, or go through each purchase on <Link href="/spending" className="text-brand-700 underline">Transactions</Link>.
          </p>
        </>
      )}
    </div>
  );
}
