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

  it('words the result for one match and for none', () => {
    expect(changeResult({ changes: [], earlierBenefits: [], rescan: { scanned: 1, benefitUpdates: [1] } })).toBe(
      'Checked 1 transactions from the last 400 days: 1 credit matched.',
    );
    expect(changeResult({ changes: [], earlierBenefits: [], rescan: { scanned: 0, benefitUpdates: [] }, released: 1 })).toContain(
      '1 match that no longer fit the product dates was released first.',
    );
  });
});
