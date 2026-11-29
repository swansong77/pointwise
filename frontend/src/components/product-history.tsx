'use client';

import { useState, type FormEvent } from 'react';
import { Badge, Button, ErrorText, Field, Input, Panel, Select, Spinner } from '@/components/ui';
import { money, shortDate } from '@/lib/format';
import { useApiMutation, useAuthedQuery, useCardSearch } from '@/lib/queries';

interface ProductRef {
  id: string;
  name: string;
}
export interface ProductHistory {
  changes: Array<{ id: string; from: ProductRef; to: ProductRef; changedOn: string; recordedAs: 'EARLIER' | 'CHANGE' }>;
  earlierBenefits: Array<{ id: string; name: string; activeFrom: string | null; activeUntil: string | null; usedCents: number }>;
}
interface Result extends ProductHistory {
  summary?: string;
  released?: number;
  rescan?: { scanned: number; benefitUpdates: unknown[] };
}

/** What the person is told after recording or undoing a change. */
export function changeResult(r: Result): string {
  const found = r.rescan?.benefitUpdates.length ?? 0;
  const parts = [r.summary, `Checked ${r.rescan?.scanned ?? 0} transactions from the last 400 days: ${found} credit${found === 1 ? '' : 's'} matched.`];
  if (r.released) parts.push(`${r.released} match${r.released === 1 ? '' : 'es'} that no longer fit the product dates ${r.released === 1 ? 'was' : 'were'} released first.`);
  return parts.filter(Boolean).join(' ');
}

/**
 * A card account that changed product (an upgrade or a downgrade, same account): Platinum → Green. The earlier product's benefits stay
 * on the account for the dates it had that product, so credits posted then still match, and are left out of today's lists and totals.
 */
export function ProductHistoryPanel({ walletCardId, currentName }: { walletCardId: string; currentName: string }) {
  const key = ['wallet', 'product-history', walletCardId];
  const history = useAuthedQuery<ProductHistory>(key, `/wallet/cards/${walletCardId}/product-history`);
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'EARLIER' | 'CHANGE'>('EARLIER');
  const [q, setQ] = useState('');
  const [cardId, setCardId] = useState('');
  const [changedOn, setChangedOn] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const cards = useCardSearch(q);
  const refresh = [key, ['wallet'], ['benefits'], ['benefit-audit'], ['spending']];
  const record = useApiMutation<void, Result>(() => ({ path: `/wallet/cards/${walletCardId}/product-history`, method: 'POST', body: { mode, cardId, changedOn } }), refresh);
  const undo = useApiMutation<void, Result>(() => ({ path: `/wallet/cards/${walletCardId}/product-history/latest`, method: 'DELETE' }), refresh);
  const choices = (cards.data?.items ?? []).filter((c) => c.name !== currentName);

  function submit(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    record.mutate(undefined, {
      onSuccess: (r) => {
        setMessage(changeResult(r));
        setOpen(false);
        setCardId('');
        setChangedOn('');
      },
    });
  }

  const data = history.data;
  return (
    <Panel title="Product history" data-testid="product-history">
      {history.isLoading ? (
        <Spinner label="Loading product history" />
      ) : (
        <div className="space-y-3 text-sm">
          {data?.changes.length ? (
            <ul className="space-y-1" data-testid="product-changes">
              {data.changes.map((c) => (
                <li key={c.id}>
                  <strong>{c.from.name}</strong> until {shortDate(c.changedOn)}, <strong>{c.to.name}</strong> since.
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-slate-600">
              If this account was converted from another card (for example a Platinum Card turned into a Green Card), record it here so credits from before the change match the
              benefits it had then.
            </p>
          )}
          {!!data?.earlierBenefits.length && (
            <div>
              <p className="text-xs font-medium uppercase text-slate-500">Earlier product&apos;s benefits (kept for matching credits, not in today&apos;s lists)</p>
              <ul className="mt-1 divide-y divide-slate-100" data-testid="earlier-benefits">
                {data.earlierBenefits.map((b) => (
                  <li key={b.id} className="flex justify-between gap-3 py-1">
                    <span>{b.name}</span>
                    <span className="text-slate-600">{b.usedCents ? `${money(b.usedCents)} matched` : <Badge tone="slate">none matched</Badge>}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {message && (
            <p role="status" className="text-emerald-700" data-testid="product-change-result">
              {message}
            </p>
          )}
          {open ? (
            <form onSubmit={submit} className="space-y-3 rounded-lg border border-slate-200 p-3" data-testid="product-change-form">
              <Field label="What happened" htmlFor="pc-mode">
                <Select id="pc-mode" value={mode} onChange={(e) => setMode(e.target.value as 'EARLIER' | 'CHANGE')}>
                  <option value="EARLIER">This account was another card before (it already shows its new product)</option>
                  <option value="CHANGE">This account becomes another card (switch its product)</option>
                </Select>
              </Field>
              <Field label={mode === 'EARLIER' ? 'The earlier card' : 'The new card'} htmlFor="pc-search">
                <Input id="pc-search" placeholder="Search cards, for example Platinum" value={q} onChange={(e) => setQ(e.target.value)} />
              </Field>
              <Field label="Choose one" htmlFor="pc-card">
                <Select id="pc-card" value={cardId} onChange={(e) => setCardId(e.target.value)} required>
                  <option value="">Select…</option>
                  {choices.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Changed on" htmlFor="pc-date" hint="The day the issuer converted the account (the statement or letter shows it).">
                <Input id="pc-date" type="date" required value={changedOn} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setChangedOn(e.target.value)} />
              </Field>
              <div className="flex gap-2">
                <Button type="submit" loading={record.isPending} disabled={!cardId || !changedOn}>
                  Save and match credits again
                </Button>
                <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
              </div>
              <ErrorText error={record.error} />
            </form>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => setOpen(true)} data-testid="product-change-open">
                Record a product change
              </Button>
              {!!data?.changes.length && (
                <Button
                  variant="ghost"
                  loading={undo.isPending}
                  onClick={() => {
                    if (window.confirm('Undo the latest product change? Credits matched to the earlier product will be matched again.'))
                      undo.mutate(undefined, { onSuccess: (r) => setMessage(changeResult(r)) });
                  }}
                  data-testid="product-change-undo"
                >
                  Undo latest change
                </Button>
              )}
            </div>
          )}
          <ErrorText error={undo.error} />
        </div>
      )}
    </Panel>
  );
}
