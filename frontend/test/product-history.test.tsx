import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProductHistoryPanel, changeResult } from '../src/components/product-history';

vi.mock('next-auth/react', () => ({ useSession: () => ({ status: 'authenticated', data: { accessToken: 't', user: { role: 'USER' } } }) }));

const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const wrap = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
const calls: Array<{ url: string; method?: string; body?: string }> = [];
function stub(handler: (u: string, m?: string) => Response) {
  calls.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method, body: init?.body as string | undefined });
      return handler(String(url), init?.method);
    }),
  );
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const EMPTY = { changes: [], earlierBenefits: [] };
const CARDS = {
  items: [
    { id: 'plat', name: 'The Platinum Card from American Express' },
    { id: 'green', name: 'American Express Green Card' },
  ],
  total: 2,
};

describe('product history', () => {
  it('records "this account was a Platinum until a date" and says what the re-check matched', async () => {
    stub((u, m) => {
      if (u.includes('/cards?')) return ok(CARDS);
      if (m === 'POST') return ok({ ...EMPTY, summary: 'Platinum until 2026-03-01, Green since.', rescan: { scanned: 40, benefitUpdates: [1, 2, 3] }, released: 0 });
      return ok(EMPTY);
    });
    wrap(<ProductHistoryPanel walletCardId="wc1" currentName="American Express Green Card" />);
    fireEvent.click(await screen.findByTestId('product-change-open'));
    // the current product is not offered as "the other card"
    const select = (await screen.findByLabelText('Choose one')) as HTMLSelectElement;
    await waitFor(() => expect(select.options.length).toBe(2));
    expect([...select.options].map((o) => o.text)).toEqual(['Select…', 'The Platinum Card from American Express']);
    fireEvent.change(select, { target: { value: 'plat' } });
    fireEvent.change(screen.getByLabelText('Changed on'), { target: { value: '2026-03-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save and match credits again' }));
    expect(await screen.findByTestId('product-change-result')).toHaveTextContent(
      'Platinum until 2026-03-01, Green since. Checked 40 transactions from the last 400 days: 3 credits matched.',
    );
    expect(JSON.parse(calls.find((c) => c.method === 'POST')!.body!)).toEqual({ mode: 'EARLIER', cardId: 'plat', changedOn: '2026-03-01' });
  });

  it('shows the history and the earlier product’s benefits, and undoes only after confirmation', async () => {
    stub((_u, m) =>
      m === 'DELETE'
        ? ok({ ...EMPTY, rescan: { scanned: 10, benefitUpdates: [] }, released: 2 })
        : ok({
            changes: [
              {
                id: 'c1',
                from: { id: 'plat', name: 'The Platinum Card from American Express' },
                to: { id: 'green', name: 'American Express Green Card' },
                changedOn: '2026-03-01T00:00:00Z',
                recordedAs: 'EARLIER',
              },
            ],
            earlierBenefits: [
              { id: 'b1', name: 'Walmart+ membership credit (Platinum, until 2026-03-01)', activeFrom: null, activeUntil: '2026-03-01T00:00:00Z', usedCents: 6456 },
              { id: 'b2', name: 'Oura Ring credit (Platinum, until 2026-03-01)', activeFrom: null, activeUntil: '2026-03-01T00:00:00Z', usedCents: 0 },
            ],
          }),
    );
    wrap(<ProductHistoryPanel walletCardId="wc1" currentName="American Express Green Card" />);
    expect(await screen.findByTestId('product-changes')).toHaveTextContent('The Platinum Card from American Express until');
    expect(screen.getByTestId('earlier-benefits')).toHaveTextContent('$64.56 matched');
    expect(screen.getByTestId('earlier-benefits')).toHaveTextContent('none matched');
    vi.spyOn(window, 'confirm').mockReturnValueOnce(false);
    fireEvent.click(screen.getByTestId('product-change-undo'));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    vi.spyOn(window, 'confirm').mockReturnValueOnce(true);
    fireEvent.click(screen.getByTestId('product-change-undo'));
    expect(await screen.findByTestId('product-change-result')).toHaveTextContent('2 matches that no longer fit the product dates were released first');
  });

  it('adds an earlier benefit by hand when the catalog has none, and removes one only after confirmation', async () => {
    const CHANGE = {
      id: 'c1',
      from: { id: 'sp', name: 'Chase Sapphire Preferred Card' },
      to: { id: 'fr', name: 'Chase Freedom' },
      changedOn: '2026-03-01T00:00:00Z',
      recordedAs: 'EARLIER' as const,
    };
    let benefits: unknown[] = [];
    stub((u, m) => {
      if (u.endsWith('/product-history/c1/benefits') && m === 'POST') {
        benefits = [{ id: 'b1', name: 'Annual hotel credit (Chase Sapphire Preferred, until 2026-03-01)', activeFrom: null, activeUntil: '2026-03-01T00:00:00Z', usedCents: 5000 }];
        return ok({ changes: [CHANGE], earlierBenefits: benefits, rescan: { scanned: 44, benefitUpdates: [1] } });
      }
      if (m === 'DELETE') return ok({ changes: [CHANGE], earlierBenefits: [], rescan: { scanned: 44, benefitUpdates: [] } });
      return ok({ changes: [CHANGE], earlierBenefits: benefits });
    });
    wrap(<ProductHistoryPanel walletCardId="wc1" currentName="Chase Freedom" />);
    fireEvent.click(await screen.findByTestId('earlier-benefit-open'));
    const add = screen.getByRole('button', { name: 'Add and match credits' });
    expect(add).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Benefit name'), { target: { value: 'Annual hotel credit' } });
    fireEvent.change(screen.getByLabelText('Amount each time ($)'), { target: { value: '$50' } });
    fireEvent.click(add);
    expect(await screen.findByTestId('product-change-result')).toHaveTextContent('1 credit matched');
    expect(JSON.parse(calls.find((c) => c.method === 'POST')!.body!)).toEqual({ name: 'Annual hotel credit', amountCents: 5000, period: 'ANNUAL' });
    expect(await screen.findByTestId('earlier-benefits')).toHaveTextContent('$50 matched');

    vi.spyOn(window, 'confirm').mockReturnValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: /Remove earlier benefit Annual hotel credit/ }));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    vi.spyOn(window, 'confirm').mockReturnValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: /Remove earlier benefit Annual hotel credit/ }));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/product-history/benefits/b1'))).toBe(true));
  });

  it('says to add benefits by hand when the catalog has none for the earlier card', () => {
    expect(changeResult({ changes: [], earlierBenefits: [], catalogBenefits: 0, rescan: { scanned: 5, benefitUpdates: [] } })).toContain(
      'no benefits on file for the earlier card',
    );
    expect(changeResult({ changes: [], earlierBenefits: [], catalogBenefits: 3, rescan: { scanned: 5, benefitUpdates: [] } })).not.toContain('no benefits on file');
  });

  it('words the result for one match and for none', () => {
    expect(changeResult({ changes: [], earlierBenefits: [], rescan: { scanned: 1, benefitUpdates: [1] } })).toBe(
      'Checked 1 transactions from the last 400 days: 1 credit matched.',
    );
    expect(changeResult({ changes: [], earlierBenefits: [], rescan: { scanned: 0, benefitUpdates: [] }, released: 1 })).toContain(
      '1 match that no longer fit the product dates was released first.',
    );
  });
});

describe('copy benefits from another account', () => {
  it('offers the benefits of the person’s other account of the earlier card, and copies them on click', async () => {
    stub((_u, m) =>
      ok({
        changes: [{ id: 'c1', from: { id: 'p', name: 'The Platinum Card' }, to: { id: 'g', name: 'Green' }, changedOn: '2026-03-05T00:00:00Z', recordedAs: 'EARLIER' }],
        earlierBenefits: [],
        copySources: [{ changeId: 'c1', walletCardId: 'w9', label: 'The Platinum Card ··90001', benefits: 11 }],
        ...(m === 'POST' ? { copied: 11, rescan: { scanned: 9, benefitUpdates: [1] } } : {}),
      }),
    );
    wrap(<ProductHistoryPanel walletCardId="wc1" currentName="Green" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Copy the 11 benefits of The Platinum Card ··90001' }));
    expect(await screen.findByTestId('product-change-result')).toHaveTextContent('Copied 11 benefits.');
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.url).toContain('/product-history/c1/copy-benefits');
    expect(JSON.parse(post.body!)).toEqual({ sourceWalletCardId: 'w9' });
  });
});

describe('a benefit the card used to have', () => {
  it('adds one with the day it ended, on an account with no product change', async () => {
    stub((_u, m) => ok(m === 'POST' ? { changes: [], earlierBenefits: [], rescan: { scanned: 7, benefitUpdates: [1] } } : { changes: [], earlierBenefits: [] }));
    wrap(<ProductHistoryPanel walletCardId="wc1" currentName="The Platinum Card" />);
    // no earlier-benefit button without a product change; the ended-benefit one is always there
    expect(screen.queryByTestId('earlier-benefit-open')).toBeNull();
    fireEvent.click(await screen.findByTestId('ended-benefit-open'));
    fireEvent.change(screen.getByLabelText('Benefit name'), { target: { value: 'Saks credit' } });
    fireEvent.change(screen.getByLabelText('Amount each time ($)'), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText('How often'), { target: { value: 'SEMIANNUAL' } });
    expect(screen.getByRole('button', { name: 'Add and match credits' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Last day it had this benefit'), { target: { value: '2026-06-30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add and match credits' }));
    expect(await screen.findByTestId('product-change-result')).toHaveTextContent('1 credit matched');
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.url).toContain('/product-history/ended-benefits');
    expect(JSON.parse(post.body!)).toEqual({ name: 'Saks credit', amountCents: 5000, period: 'SEMIANNUAL', endedOn: '2026-06-30' });
  });
});
