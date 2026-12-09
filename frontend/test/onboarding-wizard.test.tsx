import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OnboardingWizard } from '../src/components/onboarding-wizard';

vi.mock('next-auth/react', () => ({ useSession: () => ({ status: 'authenticated', data: { accessToken: 't', user: { role: 'USER' } } }) }));

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
const wrap = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

describe('OnboardingWizard', () => {
  const calls: Array<{ url: string; method?: string; body?: unknown }> = [];

  beforeEach(() => {
    calls.length = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const u = String(url);
        calls.push({ url: u, method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        if (u.includes('/household/members')) return ok([{ id: 'p1', nickname: 'Alex', isPrimary: true, relationship: 'SELF' }]);
        if (u.includes('/cards?')) {
          return ok({
            items: [
              { id: 'c1', name: 'Sapphire Reserve', color: '#1d4ed8', issuer: { name: 'Chase' } },
            ],
            total: 1,
          });
        }
        if (u.includes('/loyalty/catalog')) {
          return ok({
            popular: [{ type: 'program', code: 'UA_MILEAGEPLUS', name: 'United MileagePlus', shortName: 'United', centsPerPoint: 1.3 }],
            results: [],
          });
        }
        if (u.endsWith('/wallet/cards') && init?.method === 'POST') return ok({ cardId: 'c1' });
        if (u.endsWith('/loyalty/accounts') && init?.method === 'POST') return ok({ id: 'la1' });
        return ok({});
      }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('adds a card, adds a loyalty program, and shows finish links in 3 steps', async () => {
    const onClose = vi.fn();
    wrap(<OnboardingWizard onClose={onClose} />);

    await waitFor(() => expect(screen.getByText('Sapphire Reserve')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '+ Add' }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/wallet/cards') && c.method === 'POST')).toBe(true));

    fireEvent.click(screen.getByTestId('onboarding-next-2'));
    await waitFor(() => expect(screen.getByText('United')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '+ Add' }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/loyalty/accounts') && c.method === 'POST')).toBe(true));

    fireEvent.click(screen.getByTestId('onboarding-next-3'));
    expect(screen.getByRole('link', { name: /See Today’s Best Cards/ })).toHaveAttribute('href', '/dashboard');
    expect(screen.getByRole('link', { name: /Connect Extensions & Email/ })).toHaveAttribute('href', '/settings/connections');

    fireEvent.click(screen.getByTestId('onboarding-finish'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
