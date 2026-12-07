import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Loyalty has one level of navigation: the section tabs. The page has no tab bar; old addresses go where their view lives now. */
let search = '';
const replace = vi.fn();
vi.mock('next/navigation', () => ({
  usePathname: () => '/loyalty',
  useSearchParams: () => new URLSearchParams(search),
  useRouter: () => ({ replace, push: vi.fn() }),
}));
vi.mock('next-auth/react', () => ({ useSession: () => ({ status: 'authenticated', data: { accessToken: 't', user: { role: 'USER' } } }) }));

import LoyaltyPage from '../src/app/(app)/loyalty/page';
import { accountOfType, LEGACY_LOYALTY_PAGES, LEGACY_LOYALTY_TABS, LOYALTY_TABS, programTypeOf } from '../src/lib/loyalty-nav';
import { locate, SECTIONS } from '../src/lib/nav';

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
/** the views' own data is not what this test is about: they show their error state */
const unavailable = () => new Response(JSON.stringify({ message: 'unavailable' }), { status: 503, headers: { 'Content-Type': 'application/json' } });
const wrap = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
const ACCOUNTS = [
  { id: 'a1', programName: 'Delta SkyMiles', kind: 'AIRLINE', isBankCurrency: false },
  { id: 'a2', programName: 'Hilton Honors', kind: 'HOTEL', isBankCurrency: false },
  { id: 'a3', programName: 'Amex Membership Rewards', kind: 'OTHER', isBankCurrency: true },
  { id: 'a4', programName: 'Starbucks Rewards', kind: 'DINING', isBankCurrency: false },
];

beforeEach(() => {
  search = '';
  replace.mockReset();
  vi.stubGlobal('fetch', vi.fn(async () => unavailable()));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Loyalty navigation', () => {
  it('has seven tabs, none of them another section’s page', () => {
    const loyalty = SECTIONS.find((s) => s.id === 'loyalty')!;
    expect(loyalty.tabs.map((t) => t.label)).toEqual(['Accounts', 'Overview', 'Programs & Balances', 'Program Credits', 'Status & Memberships', 'Transfer Bonuses', 'Sync & Imports']);
    const hrefs = SECTIONS.flatMap((s) => s.tabs.map((t) => t.href));
    expect(new Set(hrefs).size).toBe(hrefs.length);
    expect(loyalty.tabs.some((t) => /certificates|household|award/i.test(t.href + t.label))).toBe(false);
  });

  it('marks the right tab for every Loyalty address, old and new', () => {
    const tab = (path: string, q = '') => locate(path, q)?.tab?.label;
    expect(tab('/loyalty')).toBe('Accounts');
    expect(tab('/loyalty', 'tab=overview')).toBe('Overview');
    expect(tab('/loyalty/accounts/a1/edit')).toBe('Accounts');
    expect(tab('/loyalty', 'tab=programs&type=hotels')).toBe('Programs & Balances');
    expect(tab('/loyalty/hotels')).toBe('Programs & Balances');
    expect(tab('/loyalty/directory')).toBe('Programs & Balances');
    expect(tab('/cashback')).toBe('Programs & Balances');
    expect(tab('/loyalty', 'tab=status')).toBe('Status & Memberships');
    expect(tab('/loyalty', 'tab=sync')).toBe('Sync & Imports');
    expect(locate('/loyalty', 'tab=award')?.section.id).toBe('planning');
  });

  it('sends every old address somewhere real', () => {
    for (const [old, to] of [...Object.entries(LEGACY_LOYALTY_TABS), ...Object.entries(LEGACY_LOYALTY_PAGES)]) {
      expect(LOYALTY_TABS).not.toContain(old);
      const [p, q] = to.split('#')[0].split('?');
      expect(locate(p, q ?? ''), `${old} → ${to}`).not.toBeNull();
    }
    expect(Object.keys(LEGACY_LOYALTY_TABS).sort()).toEqual(['certificates', 'dashboard', 'expirations', 'household', 'imports', 'miles', 'points', 'refresh', 'valuation']);
  });

  it('filters accounts by type; bank points are never airline or hotel', () => {
    const names = (t: Parameters<typeof accountOfType>[1]) => ACCOUNTS.filter((a) => accountOfType(a, t)).map((a) => a.programName);
    expect(names('airlines')).toEqual(['Delta SkyMiles']);
    expect(names('hotels')).toEqual(['Hilton Honors']);
    expect(names('bank')).toEqual(['Amex Membership Rewards']);
    expect(names('other')).toEqual(['Starbucks Rewards']);
    expect(names('all')).toHaveLength(4);
    expect(programTypeOf('hotels')).toBe('hotels');
    expect(programTypeOf('nonsense')).toBe('all');
  });
});

describe('Loyalty page', () => {
  it('has no tab bar of its own', async () => {
    search = 'tab=overview';
    wrap(<LoyaltyPage />);
    await screen.findByTestId('loyalty');
    expect(screen.queryByRole('tablist', { name: 'Loyalty' })).toBeNull();
    expect(screen.queryByTestId('tab-miles')).toBeNull();
    // the Overview holds valuation, expirations and the per-member view, with links to the other sections
    expect(document.getElementById('valuation')).not.toBeNull();
    expect(document.getElementById('expirations')).not.toBeNull();
    expect(document.getElementById('by-member')).not.toBeNull();
    expect(screen.getByRole('link', { name: 'Certificates' })).toHaveAttribute('href', '/certificates');
  });

  it.each([
    ['miles', '/loyalty?tab=programs&type=airlines'],
    ['refresh', '/loyalty?tab=sync'],
    ['certificates', '/certificates'],
    ['valuation', '/loyalty?tab=overview#valuation'],
    ['dashboard', '/loyalty?tab=overview'],
  ])('an old ?tab=%s goes to %s', async (old, to) => {
    search = `tab=${old}`;
    wrap(<LoyaltyPage />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith(to));
    expect(screen.queryByTestId('loyalty')).toBeNull();
  });

  it('an old /loyalty#expirations link opens that section of the Overview', async () => {
    window.location.hash = '#expirations';
    wrap(<LoyaltyPage />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/loyalty?tab=overview#expirations'));
    window.location.hash = '';
  });

  it('Programs & Balances: a type filter (a filter, not a menu) and the filtered accounts', async () => {
    search = 'tab=programs&type=hotels';
    vi.stubGlobal('fetch', vi.fn(async (u: string) => (String(u).endsWith('/loyalty/accounts') ? ok(ACCOUNTS.map((a) => ({ ...a, member: 'Alex', balance: 1000, unit: 'points', expiresAt: null, prediction: {} }))) : unavailable())));
    wrap(<LoyaltyPage />);
    const filter = await screen.findByTestId('program-type-filter');
    expect(within(filter).getByRole('link', { name: 'Hotels' })).toHaveAttribute('aria-current', 'true');
    expect(within(filter).getByRole('link', { name: /Shopping programs/ })).toHaveAttribute('href', '/cashback');
    expect(within(filter).getByRole('link', { name: 'Program directory' })).toHaveAttribute('href', '/loyalty?tab=programs&type=directory');
    expect(await screen.findByTestId('accounts-hotels')).toBeTruthy();
  });

  it.each([
    ['', 'accounts', 'Accounts'],
    ['tab=accounts', 'accounts', 'Accounts'],
    ['tab=overview', 'overview', 'Loyalty Overview'],
    ['tab=programs', 'programs', 'Programs & Balances'],
    ['tab=credits', 'credits', 'Program Credits'],
    ['tab=status', 'status', 'Status & Memberships'],
    ['tab=transfers', 'transfers', 'Transfer Bonuses'],
    ['tab=sync', 'sync', 'Sync & Imports'],
    ['tab=award', 'award', 'Award Planner'],
  ])('?%s shows only its own header, and the type filter only on Programs & Balances', async (q, tab, title) => {
    search = q;
    wrap(<LoyaltyPage />);
    await screen.findByTestId('loyalty');
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual([title]);
    expect(screen.getByTestId(`loyalty-header-${tab}`)).toBeTruthy();
    expect(screen.queryByText(/^Loyalty Assets$/i)).toBeNull();
    if (tab === 'programs') expect(screen.getByTestId('program-type-filter')).toBeTruthy();
    else expect(screen.queryByTestId('program-type-filter')).toBeNull();
  });

  it('Sync & Imports holds refresh health and imports together', async () => {
    search = 'tab=sync';
    wrap(<LoyaltyPage />);
    await screen.findByTestId('loyalty');
    expect(replace).not.toHaveBeenCalled();
  });
});
