import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountsDashboard } from '../src/components/accounts-dashboard';
import { SpendAnalysis } from '../src/components/spend-analysis';
import { TripsView } from '../src/components/trips';
import { byMonth, eventLine, share, type Trip, tripDates } from '../src/lib/accounts-dashboard';
import { type EditableAccount, formFromAccount, ruleText, settingsPatch, validateSettings } from '../src/lib/loyalty-catalog';

/** AwardWallet parity, Phase 4: history, expiry rules, trips, spend analysis. Synthetic data only. */
vi.mock('next-auth/react', () => ({ useSession: () => ({ status: 'authenticated', data: { accessToken: 't', user: { role: 'USER' } } }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));

const ok = (body: unknown, status = 200) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const wrap = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
const calls: Array<{ url: string; method?: string; body?: unknown }> = [];
function stub(handler: (u: string, init?: RequestInit) => Response | null) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return handler(String(url), init) ?? ok([]);
    }),
  );
}
beforeEach(() => {
  calls.length = 0;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const trip = (o: Partial<Trip>): Trip => ({ id: 't', kind: 'FLIGHT', provider: 'United', title: 'Flight SFO → EWR', confirmationLast4: 'QX2B', startAt: '2027-01-14T00:00:00Z', endAt: '2027-01-21T00:00:00Z', origin: 'SFO', destination: 'EWR', pointsUsed: 25000, cashCents: 8640, source: 'EMAIL', member: 'Alex', notes: null, state: 'UPCOMING', ...o });

describe('phase 4 lib', () => {
  it('formats events, trip dates and months, and shares', () => {
    expect(eventLine({ kind: 'TRANSFER_IN', points: 19500, balanceAfter: 30000, occurredAt: '2027-01-05T00:00:00Z', note: null })).toBe('Jan 5, 2027 · Transfer in · +19,500 → 30,000');
    expect(eventLine({ kind: 'SNAPSHOT', points: 0, balanceAfter: 100, occurredAt: '2027-01-05T00:00:00Z', note: null })).toBe('Jan 5, 2027 · Snapshot → 100');
    expect(tripDates(trip({}))).toBe('Jan 14 – Jan 21');
    expect(tripDates(trip({ endAt: null }))).toBe('Jan 14');
    expect(tripDates(trip({ endAt: '2027-01-14T18:00:00Z' }))).toBe('Jan 14');
    expect(byMonth([trip({ id: 'a' }), trip({ id: 'b', startAt: '2027-01-30T00:00:00Z' }), trip({ id: 'c', startAt: '2027-03-01T00:00:00Z' })]).map((m) => [m.month, m.trips.length])).toEqual([
      ['January 2027', 2],
      ['March 2027', 1],
    ]);
    expect(share(25, 100)).toBe(25);
    expect(share(1, 0)).toBe(0);
  });

  it('the expiry rule: text, form, validation and patch', () => {
    expect(ruleText({ type: 'ACTIVITY', months: 18, verified: false })).toBe('Expires after 18 months without activity (not verified)');
    expect(ruleText({ type: 'FIXED', months: 36, verified: true })).toBe('Expires 36 months after earning');
    expect(ruleText({ type: 'NEVER', months: null })).toBe('Never expires');
    expect(ruleText({ type: 'WHILE_CARD_OPEN', months: null })).toBe('Kept while the card is open');
    expect(ruleText({ type: 'UNKNOWN', months: null, verified: false })).toBe('Rule not known');
    expect(ruleText({ type: 'ACTIVITY', months: null })).toBe('Expires after ? months without activity');
    expect(ruleText({ type: 'FIXED', months: null })).toBe('Expires ? months after earning');
    expect(ruleText(undefined)).toBe('Unknown');
    const a = { profileId: 'm', nickname: null, expiresAt: null, doNotExpire: false, credentialMode: 'EXTENSION', autoLogin: false, balanceWatch: null, backgroundUpdating: true, dontUpdate: false, archived: false, goalPoints: null, notes: null, policy: { type: 'ACTIVITY', months: 24, origin: 'ACCOUNT' } } as unknown as EditableAccount;
    const f = formFromAccount(a);
    expect(f).toMatchObject({ expiryRule: 'ACTIVITY', expiryMonths: '24' });
    expect(formFromAccount({ ...a, policy: { ...a.policy, origin: 'PROGRAM' } as never })).toMatchObject({ expiryRule: '', expiryMonths: '' });
    expect(validateSettings({ ...f, expiryMonths: '' }, false).expiryMonths).toBeTruthy();
    expect(settingsPatch(f, { ...f, expiryRule: 'FIXED', expiryMonths: '36' })).toEqual({ expiryPolicyType: 'FIXED', expiryPolicyMonths: 36 });
    expect(settingsPatch(f, { ...f, expiryRule: '' })).toEqual({ expiryPolicyType: null, expiryPolicyMonths: null });
    expect(settingsPatch(f, { ...f, expiryRule: 'NEVER' })).toEqual({ expiryPolicyType: 'NEVER', expiryPolicyMonths: null });
  });
});

describe('history drawer', () => {
  it('opens from a row with the balance by month and every change by source', async () => {
    const row = { id: 'a1', programName: 'Stay Club', programCode: 'S', nickname: null, last4: null, memberId: 'm1', member: 'Alex', state: 'OK', stateText: 'Up to date', statusLevel: null, balance: 30000, unit: 'points', valueCents: 1, unconfirmed: null, lastChange: null, expiresAt: null, daysLeft: null, expiringSoon: false, lastUpdatedAt: null, watching: false, subAccounts: [] };
    stub((u) => {
      if (u.includes('/dashboard/accounts')) return ok({ tab: 'active', persons: [{ id: null, name: 'All', count: 1 }], portfolio: { valueCents: 1, accounts: 1 }, archivedCount: 0, activeCount: 1, unconfirmed: [], expiringWithinYear: { accounts: 0, points: 0, valueCents: 0, next: [] }, groups: [{ category: 'Hotels', label: 'Hotels', totals: { accounts: 1, valueCents: 1, change: 0 }, persons: [{ memberId: 'm1', member: 'Alex', totals: { accounts: 1, valueCents: 1, change: 0 }, rows: [row] }] }], totals: { accounts: 1, valueCents: 1, change: 0 } });
      if (u.includes('/history')) return ok({ months: [{ month: '2026-11', balance: 10000 }, { month: '2026-12', balance: 30000 }], growth: { startBalance: 10000, endBalance: 30000, change: 20000, pct: 200 }, totals: {} });
      if (u.includes('/changes')) return ok({ events: [{ kind: 'TRANSFER_IN', points: 19500, balanceAfter: 30000, occurredAt: '2026-12-05T00:00:00Z', note: 'from Test Bank' }], observations: [{ id: 'o1', field: 'balance', value: 30000, sourceType: 'EMAIL', method: 'm', outcome: 'ACCEPTED', observedAt: '2026-12-05T00:00:00Z', resolvedAt: null }] });
      return null;
    });
    wrap(<AccountsDashboard />);
    fireEvent.click(await screen.findByTestId('open-history'));
    const d = await screen.findByTestId('history-drawer');
    expect(await within(d).findByText(/Dec 5, 2026 · Transfer in · \+19,500 → 30,000/)).toBeTruthy();
    expect(within(d).getByTestId('history-sources').textContent).toContain('E-mail: balance 30,000 · applied');
    expect(within(d).getByRole('img').getAttribute('aria-label')).toBe('Balance by month, from 10,000 to 30,000');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('history-drawer')).toBeNull();
  });
});

describe('Trips', () => {
  it('shows the timeline by month, removes a trip, and switches to past', async () => {
    stub((u, init) => {
      if (u.includes('/trips?when=upcoming')) return ok([trip({ id: 'a', state: 'NOW' }), trip({ id: 'b', kind: 'HOTEL', title: 'Stay: Harbor Inn', startAt: '2027-03-02T00:00:00Z', endAt: '2027-03-05T00:00:00Z', source: 'MANUAL', pointsUsed: null, cashCents: null, confirmationLast4: null, member: null, notes: 'late check-in' })]);
      if (u.includes('/trips?when=past')) return ok([]);
      if (u.endsWith('/household/members')) return ok([{ id: 'm1', nickname: 'Alex' }]);
      if (init?.method === 'DELETE') return ok(undefined, 204);
      return null;
    });
    wrap(<TripsView />);
    const months = await screen.findAllByTestId('trip-month');
    expect(months).toHaveLength(2);
    const first = screen.getAllByTestId('trip')[0];
    expect(first.textContent).toContain('Flight SFO → EWR');
    expect(first.textContent).toContain('Now');
    expect(first.textContent).toContain('United · Alex · conf. ••QX2B · 25,000 points · $86 · from e-mail');
    expect(screen.getByText('late check-in')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Remove Stay: Harbor Inn'));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/trips/b'))).toBe(true));
    fireEvent.click(screen.getByTestId('trips-past'));
    expect(await screen.findByText('No Past Trips')).toBeTruthy();
  });

  it('adds a trip and reads a pasted e-mail', async () => {
    stub((u, init) => {
      if (u.includes('/trips?when=')) return ok([]);
      if (u.endsWith('/household/members')) return ok([{ id: 'm1', nickname: 'Alex' }]);
      if (u.endsWith('/trips') && init?.method === 'POST') return ok({ id: 'n' }, 201);
      if (u.endsWith('/trips/import/email')) {
        const b = JSON.parse(String(init?.body));
        return ok(b.subject === 'dup' ? { saved: false, reason: 'This booking is already in your trips.' } : { saved: true, trip: trip({ title: 'Flight SFO → EWR' }) });
      }
      return null;
    });
    wrap(<TripsView />);
    expect(await screen.findByText('No Upcoming Trips')).toBeTruthy();
    const form = screen.getByTestId('add-trip');
    const save = within(form).getByTestId('trip-save') as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(within(form).getByLabelText('Kind'), { target: { value: 'HOTEL' } });
    fireEvent.change(within(form).getByLabelText('Airline, hotel or company'), { target: { value: 'Harbor Inn' } });
    fireEvent.change(within(form).getByLabelText('What'), { target: { value: 'Stay: Harbor Inn' } });
    fireEvent.change(within(form).getByLabelText('From'), { target: { value: '2027-03-02' } });
    fireEvent.change(within(form).getByLabelText('To (optional)'), { target: { value: '2027-03-05' } });
    fireEvent.change(within(form).getByLabelText('Confirmation (optional)'), { target: { value: 'AB123456' } });
    await waitFor(() => expect(within(form).getByLabelText('Who').querySelectorAll('option')).toHaveLength(2));
    fireEvent.change(within(form).getByLabelText('Who'), { target: { value: 'm1' } });
    fireEvent.click(save);
    await waitFor(() => expect(calls.find((c) => c.method === 'POST' && c.url.endsWith('/trips'))?.body).toEqual({ kind: 'HOTEL', provider: 'Harbor Inn', title: 'Stay: Harbor Inn', startAt: '2027-03-02T00:00:00.000Z', endAt: '2027-03-05T00:00:00.000Z', confirmation: 'AB123456', profileId: 'm1' }));
    const paste = screen.getByTestId('paste-trip');
    fireEvent.change(within(paste).getByLabelText("Sender's domain"), { target: { value: 'united.com' } });
    fireEvent.change(within(paste).getByLabelText('Subject'), { target: { value: 'Your trip' } });
    fireEvent.change(within(paste).getByLabelText('E-mail text'), { target: { value: 'Confirmation number: K7QX2B flight' } });
    fireEvent.click(within(paste).getByTestId('paste-save'));
    expect((await screen.findByTestId('paste-result')).textContent).toBe('Added: Flight SFO → EWR');
    fireEvent.change(within(paste).getByLabelText("Sender's domain"), { target: { value: 'united.com' } });
    fireEvent.change(within(paste).getByLabelText('Subject'), { target: { value: 'dup' } });
    fireEvent.change(within(paste).getByLabelText('E-mail text'), { target: { value: 'Confirmation number: K7QX2B flight' } });
    fireEvent.click(within(paste).getByTestId('paste-save'));
    await waitFor(() => expect(screen.getByTestId('paste-result').textContent).toBe('This booking is already in your trips.'));
  });
});

describe('Spend analysis', () => {
  it('shows totals by category and card, and changes the period', async () => {
    stub((u) =>
      u.includes('/spending/summary')
        ? ok({ since: '2026-09-01', totalCents: 100_000, byCategory: [{ category: { id: 'c', name: 'Dining', slug: 'dining' }, amountCents: 60_000, count: 12 }, { category: null, amountCents: 40_000, count: 3 }], byCard: [{ walletCardId: 'w', name: 'Everyday Card', amountCents: 100_000, count: 1 }] })
        : null,
    );
    wrap(<SpendAnalysis />);
    expect((await screen.findByTestId('spend-total')).textContent).toBe('$1,000');
    expect(screen.getByTestId('spend-by-category').textContent).toContain('Dining$600 · 60%');
    expect(screen.getByTestId('spend-by-category').textContent).toContain('Uncategorized$400 · 40%');
    expect(screen.getByTestId('spend-by-card').textContent).toContain('Everyday Card$1,000 · 1 purchase');
    expect(calls.some((c) => c.url.includes('days=90'))).toBe(true);
    fireEvent.click(screen.getByText('Last year'));
    await waitFor(() => expect(calls.some((c) => c.url.includes('days=365'))).toBe(true));
  });

  it('says when there is no spending', async () => {
    stub((u) => (u.includes('/spending/summary') ? ok({ since: 'x', totalCents: 0, byCategory: [], byCard: [] }) : null));
    wrap(<SpendAnalysis />);
    expect(await screen.findByText('No Spending Yet')).toBeTruthy();
  });
});
