import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountsDashboard, AddPersonDialog } from '../src/components/accounts-dashboard';
import { accountText, ago, dollars, type DashGroup, type DashRow, expiryText, filterGroups, signed, statusView } from '../src/lib/accounts-dashboard';

/** AwardWallet parity, Phase 3: the accounts dashboard and Add New Person. Synthetic data only. */
vi.mock('next-auth/react', () => ({ useSession: () => ({ status: 'authenticated', data: { accessToken: 't', user: { role: 'USER' } } }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => '/loyalty', useSearchParams: () => new URLSearchParams() }));

const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const wrap = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
const calls: Array<{ url: string; method?: string; body?: unknown }> = [];
function stub(handler: (u: string, init?: RequestInit) => Response | null) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return handler(String(url), init) ?? ok({});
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

const row = (o: Record<string, unknown>) => ({
  id: 'r',
  programName: 'Program',
  programCode: 'P',
  nickname: null,
  last4: null,
  memberId: 'm1',
  member: 'Alex',
  state: 'OK',
  stateText: 'Up to date',
  statusLevel: null,
  balance: 1000,
  unit: 'points',
  valueCents: 1000,
  unconfirmed: null,
  lastChange: null,
  expiresAt: null,
  daysLeft: null,
  expiringSoon: false,
  lastUpdatedAt: null,
  watching: false,
  sync: null,
  canRefresh: true,
  subAccounts: [],
  ...o,
});
const groups = [
  {
    category: 'Credit Cards',
    label: 'Credit Cards',
    totals: { accounts: 1, valueCents: 75_000, change: 0 },
    persons: [{ memberId: 'm1', member: 'Alex', totals: { accounts: 1, valueCents: 75_000, change: 0 }, rows: [row({ id: 'bank', programName: 'Bank Points', balance: 50_000, valueCents: 75_000, subAccounts: [{ kind: 'CARD', name: 'Everyday Card', last4: '4822', balance: null, valueCents: null, expiresAt: null, expiringSoon: false }] })] }],
  },
  {
    category: 'Hotels',
    label: 'Hotels',
    totals: { accounts: 2, valueCents: 21_000, change: 2_500 },
    persons: [
      { memberId: 'm1', member: 'Alex', totals: { accounts: 1, valueCents: 1_000, change: 0 }, rows: [row({ id: 'h1', programName: 'Stay Club', last4: '9887', statusLevel: 'Gold', lastChange: { points: -200, at: '2026-12-01' }, expiresAt: '2027-01-20T00:00:00Z', daysLeft: 44, expiringSoon: true, watching: true })] },
      { memberId: 'm2', member: 'Sam', totals: { accounts: 1, valueCents: 20_000, change: 2_500 }, rows: [row({ id: 'h2', programName: 'Resort Points', memberId: 'm2', member: 'Sam', state: 'UNCONFIRMED', stateText: 'Changed: confirm', balance: 40_000, valueCents: 20_000, unconfirmed: { observationId: 'obs-1', from: 40_000, to: 42_500, delta: 2_500, source: 'EMAIL', observedAt: '2026-12-06' }, expiresAt: '2027-09-01T00:00:00Z', daysLeft: 268, lastChange: { points: 300, at: '2026-12-02' } })] },
    ],
  },
];
const dash = (o: Record<string, unknown> = {}) => ({
  tab: 'active',
  persons: [
    { id: null, name: 'All', count: 3 },
    { id: 'm1', name: 'Alex', count: 2 },
    { id: 'm2', name: 'Sam', count: 1 },
  ],
  portfolio: { valueCents: 96_000, accounts: 3 },
  archivedCount: 1,
  activeCount: 3,
  unconfirmed: [{ accountId: 'h2', observationId: 'obs-1', programName: 'Resort Points', member: 'Sam', from: 40_000, to: 42_500, delta: 2_500 }],
  expiringWithinYear: { accounts: 1, points: 1000, valueCents: 1000, next: [{ accountId: 'h1', programName: 'Stay Club', member: 'Alex', daysLeft: 44, expiresAt: '2027-01-20' }] },
  groups,
  totals: { accounts: 3, valueCents: 96_000, change: 2_500 },
  ...o,
});

describe('accounts-dashboard lib', () => {
  it('formats signed changes, dollars, the account and the expiry', () => {
    expect(signed(2500)).toBe('+2,500');
    expect(signed(-350)).toBe('−350');
    expect(signed(0)).toBe('');
    expect(dollars(96_049)).toBe('$960');
    expect(accountText({ nickname: 'Work', last4: '1234' })).toBe('Work · ••1234');
    expect(accountText({ nickname: null, last4: null })).toBe('—');
    expect(expiryText({ expiresAt: null, daysLeft: null })).toBe('—');
    expect(expiryText({ expiresAt: '2026-01-01', daysLeft: -3 })).toBe('Expired');
    expect(expiryText({ expiresAt: '2026-12-08', daysLeft: 1 })).toBe('in 1 day');
    expect(expiryText({ expiresAt: '2027-01-20', daysLeft: 44 })).toBe('in 44 days');
    expect(expiryText({ expiresAt: '2027-09-01T00:00:00Z', daysLeft: 268 })).toBe('Sep 1, 2027');
  });

  it('filters by program, person or digits, recomputing totals', () => {
    const g = groups as unknown as DashGroup[];
    expect(filterGroups(g, '  ')).toBe(g);
    const sam = filterGroups(g, 'sam');
    expect(sam.map((x) => x.category)).toEqual(['Hotels']);
    expect(sam[0].totals).toEqual({ accounts: 1, valueCents: 20_000, change: 2_500 });
    expect(filterGroups(g, '9887')[0].persons[0].rows[0].id).toBe('h1');
    expect(filterGroups(g, 'zzz')).toEqual([]);
  });
});

describe('Accounts dashboard', () => {
  it('shows persons, portfolio, the change banner, the expiry strip and the grouped table with totals', async () => {
    stub((u) => (u.includes('/loyalty/dashboard/accounts') ? ok(dash()) : null));
    wrap(<AccountsDashboard />);
    const table = await screen.findByTestId('accounts-table');
    expect(screen.getByTestId('portfolio').textContent).toContain('$960');
    const persons = screen.getByTestId('persons');
    expect(within(persons).getByText('All').closest('button')?.textContent).toBe('All3');
    expect(screen.getByTestId('unconfirmed-banner').textContent).toContain('1 balance has changed and needs your OK.');
    expect(screen.getByTestId('expiring-strip').textContent).toContain('$10 expiring in the next 12 months');
    expect(screen.getByTestId('expiring-strip').textContent).toContain('Stay Club (Alex, 44 d)');
    expect(screen.getAllByTestId('category-group').map((g) => g.getAttribute('data-category'))).toEqual(['Credit Cards', 'Hotels']);
    const rows = within(table).getAllByTestId('account-row');
    expect(rows.map((r) => r.getAttribute('data-state'))).toEqual(['OK', 'OK', 'UNCONFIRMED']);
    expect(rows[1].textContent).toContain('••9887');
    expect(rows[1].textContent).toContain('Gold');
    expect(rows[1].textContent).toContain('−200');
    expect(rows[1].textContent).toContain('in 44 days');
    expect(rows[1].textContent).toContain('Watch');
    expect(rows[2].textContent).toContain('→ 42,500 (+2,500)');
    expect(screen.getByTestId('totals-row').textContent).toContain('Total · 3 accounts');
    expect(screen.getByTestId('totals-row').textContent).toContain('+2,500');
    expect(screen.getByTestId('totals-row').textContent).toContain('$960');
    fireEvent.click(screen.getByTestId('tools-menu'));
    const tools = screen.getByTestId('card-tools');
    expect(within(tools).getAllByRole('menuitem').map((a) => a.textContent)).toEqual(['Spend Analysis', 'Merchant Lookup', 'Transaction Analyzer', 'Best Card for a Purchase', 'Transfer Partners & Bonuses', 'Trips & Bookings']);
    expect(within(tools).getByText('Spend Analysis').getAttribute('href')).toBe('/analytics/spending');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('card-tools')).toBeNull();
    // the light theme only: nothing switches with the system's dark mode, and there is no second sidebar
    expect(document.body.innerHTML).not.toContain('dark:');
    expect(screen.queryByRole('complementary', { name: 'Persons and tools' })).toBeNull();
  });

  it('OK confirms one change, Confirm all confirms every change, Update all refreshes', async () => {
    stub((u) => (u.includes('/loyalty/dashboard/accounts') ? ok(dash()) : u.includes('/changes/confirm') ? ok({ confirmed: 1 }) : null));
    wrap(<AccountsDashboard />);
    fireEvent.click(await screen.findByTestId('ok'));
    await waitFor(() => expect(calls.find((c) => c.url.includes('/changes/confirm'))?.body).toEqual({ ids: ['obs-1'] }));
    fireEvent.click(screen.getByTestId('confirm-all'));
    await waitFor(() => expect(calls.filter((c) => c.url.includes('/changes/confirm')).at(-1)?.body).toEqual({}));
    fireEvent.click(screen.getByTestId('toolbar-refresh'));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/sync-status/refresh-stale') && c.method === 'POST')).toBe(true));
  });

  it('expands sub-accounts, filters, picks a person and switches to Archived', async () => {
    stub((u) => {
      if (u.includes('tab=archived')) return ok(dash({ tab: 'archived', groups: [], unconfirmed: [], expiringWithinYear: { accounts: 0, points: 0, valueCents: 0, next: [] }, portfolio: { valueCents: 0, accounts: 0 } }));
      if (u.includes('profileId=m2')) return ok(dash({ groups: [groups[1]] }));
      if (u.includes('/loyalty/dashboard/accounts')) return ok(dash());
      return null;
    });
    wrap(<AccountsDashboard />);
    fireEvent.click(await screen.findByTestId('expand-row'));
    expect(screen.getByTestId('sub-account').textContent).toContain('••4822');
    expect(screen.getByTestId('sub-account').textContent).toContain('Earning card');
    fireEvent.click(screen.getByTestId('toolbar-expand'));
    expect(screen.queryByTestId('sub-account')).toBeNull();
    fireEvent.click(screen.getByTestId('toolbar-expand'));
    expect(screen.getAllByTestId('sub-account')).toHaveLength(1);
    fireEvent.change(screen.getByTestId('accounts-filter'), { target: { value: 'resort' } });
    expect(screen.getAllByTestId('account-row')).toHaveLength(1);
    fireEvent.change(screen.getByTestId('accounts-filter'), { target: { value: 'nothing-like-this' } });
    expect(screen.getByText('Nothing Matches')).toBeTruthy();
    fireEvent.change(screen.getByTestId('accounts-filter'), { target: { value: '' } });
    fireEvent.click(within(screen.getByTestId('persons')).getByText('Sam'));
    await waitFor(() => expect(calls.some((c) => c.url.includes('profileId=m2'))).toBe(true));
    fireEvent.click(screen.getByTestId('tab-archived'));
    await waitFor(() => expect(calls.some((c) => c.url.includes('tab=archived'))).toBe(true));
    expect(await screen.findByText('Nothing Archived')).toBeTruthy();
  });

  it('opens the add-program dialog on the manual tab from Manually track, and Add New Person', async () => {
    stub((u) => (u.includes('/loyalty/dashboard/accounts') ? ok(dash()) : u.includes('/loyalty/catalog') ? ok({ total: 0, categories: [], results: [], popular: [], attribution: { text: 'x', url: 'y' } }) : u.endsWith('/household/members') ? ok([]) : null));
    wrap(<AccountsDashboard />);
    fireEvent.click(await screen.findByTestId('add-menu'));
    expect(within(screen.getByRole('menu')).getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Add Award Program (Catalog)', 'Manually Track Unlisted Program', 'Track Gift Card / Voucher / Certificate']);
    fireEvent.click(screen.getByTestId('manually-track'));
    expect(screen.getByTestId('add-tab-manual').getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByLabelText('Close'));
    fireEvent.click(screen.getByTestId('add-person'));
    expect(screen.getByTestId('add-person-dialog')).toBeTruthy();
  });

  it('says when there is nothing yet', async () => {
    stub((u) => (u.includes('/loyalty/dashboard/accounts') ? ok(dash({ groups: [], unconfirmed: [], expiringWithinYear: { accounts: 0, points: 0, valueCents: 0, next: [] } })) : null));
    wrap(<AccountsDashboard />);
    expect(await screen.findByText('No Accounts Yet')).toBeTruthy();
    expect(screen.queryByTestId('unconfirmed-banner')).toBeNull();
    expect(screen.queryByTestId('expiring-strip')).toBeNull();
  });
});

describe('Add New Person', () => {
  it('adds a person with first and last name, and invites them by e-mail', async () => {
    stub((u, init) => {
      if (u.endsWith('/household/members') && init?.method === 'POST') return ok({ id: 'p9', nickname: 'Robin' }, 201);
      if (u.endsWith('/household/members/p9/invite')) return ok({ url: 'http://x/join/abc', emailed: true });
      return null;
    });
    wrap(<AddPersonDialog onClose={() => {}} />);
    const save = screen.getByTestId('person-save') as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Robin' } });
    fireEvent.change(screen.getByLabelText('Last name'), { target: { value: 'Doe' } });
    fireEvent.click(screen.getByTestId('person-invite'));
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('E-mail (optional)'), { target: { value: 'robin@example.test' } });
    fireEvent.click(save);
    expect((await screen.findByTestId('add-person-done')).textContent).toContain('Robin was added and an invitation was e-mailed.');
    expect(calls.find((c) => c.method === 'POST' && c.url.endsWith('/household/members'))?.body).toEqual({ firstName: 'Robin', lastName: 'Doe', email: 'robin@example.test' });
  });

  it('shows the link when the invitation could not be e-mailed, adds without an invite, and closes on Escape', async () => {
    stub((u, init) => {
      if (u.endsWith('/household/members') && init?.method === 'POST') return ok({ id: 'p8', nickname: 'Lee' }, 201);
      if (u.endsWith('/invite')) return ok({ url: 'http://x/join/def', emailed: false });
      return null;
    });
    const onClose = vi.fn();
    const { unmount } = wrap(<AddPersonDialog onClose={onClose} />);
    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Lee' } });
    fireEvent.change(screen.getByLabelText('E-mail (optional)'), { target: { value: 'lee@example.test' } });
    fireEvent.click(screen.getByTestId('person-invite'));
    fireEvent.click(screen.getByTestId('person-save'));
    expect((await screen.findByTestId('add-person-done')).textContent).toContain('http://x/join/def');
    unmount();
    wrap(<AddPersonDialog onClose={onClose} />);
    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Lee' } });
    fireEvent.click(screen.getByTestId('person-save'));
    expect((await screen.findByTestId('add-person-done')).textContent).toBe('Lee was added.Done');
    fireEvent.click(screen.getByText('Done'));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('Accounts dashboard: update status and Refresh on a row', () => {
  const now = new Date('2026-12-07T12:00:00Z');
  const base = row({ id: 'x', lastUpdatedAt: '2026-12-07T10:00:00Z' }) as unknown as DashRow;

  it('says how long ago, and what each state looks like', () => {
    expect(ago('2026-12-07T11:59:40Z', now)).toBe('just now');
    expect(ago('2026-12-07T11:55:00Z', now)).toBe('5 min ago');
    expect(ago('2026-12-07T10:00:00Z', now)).toBe('2h ago');
    expect(ago('2026-11-30T12:00:00Z', now)).toBe('7 d ago');
    expect(ago(null, now)).toBeNull();
    expect(statusView(base, now)).toMatchObject({ tone: 'good', label: 'Up to date', detail: '2h ago' });
    expect(statusView(base, now, true)).toMatchObject({ tone: 'busy', label: 'Updating…', detail: 'last 2h ago' });
    expect(statusView({ ...base, state: 'STALE' }, now)).toMatchObject({ tone: 'warn', label: 'Out of date' });
    expect(statusView({ ...base, state: 'NEVER', lastUpdatedAt: null }, now)).toMatchObject({ tone: 'muted', label: 'Not updated yet' });
    expect(statusView({ ...base, state: 'UNCONFIRMED', unconfirmed: { observationId: 'o', from: 1, to: 55, delta: 54, source: 'EMAIL', observedAt: '' } }, now).label).toBe('Changed +54');
    const err = statusView({ ...base, state: 'ERROR', sync: { targetId: 't', status: 'NEEDS_USER', channel: 'SYNC_SERVICE', action: { kind: 'TWO_FACTOR', text: 'Enter the code in PointWise Sync.', url: '/loyalty?tab=sync' }, error: null } }, now);
    expect(err).toMatchObject({ tone: 'bad', label: 'Needs 2-step code', fix: { text: 'Enter the code in PointWise Sync.', url: '/loyalty?tab=sync' } });
    expect(statusView({ ...base, state: 'ERROR', sync: { targetId: 't', status: 'FAILED', channel: 'MAILBOX', action: null, error: 'timeout' } }, now)).toMatchObject({ label: 'Update failed', fix: { text: 'timeout', url: null } });
  });

  it('Refresh asks for that one account, shows Updating while it runs, and polls until the row is done', async () => {
    let state = 'OK';
    let release: () => void = () => undefined;
    const gate = new Promise<void>((res) => (release = res));
    stub((u) => {
      if (u.includes('/sync-status/loyalty/h1/retry')) return null;
      if (u.includes('/loyalty/dashboard/accounts')) return ok(dash({ groups: [{ ...groups[1], persons: [{ ...groups[1].persons[0], rows: [row({ id: 'h1', programName: 'Stay Club', state, sync: { targetId: 't', status: state === 'UPDATING' ? 'RUNNING' : 'OK', channel: 'SYNC_SERVICE', action: null, error: null } })] }] }] }));
      return null;
    });
    // hold the retry open to see the in-flight state
    const real = globalThis.fetch as unknown as (u: string, i?: RequestInit) => Promise<Response>;
    vi.stubGlobal('fetch', vi.fn(async (u: string, i?: RequestInit) => {
      if (String(u).includes('/retry')) {
        calls.push({ url: String(u), method: i?.method });
        await gate;
        state = 'UPDATING';
        return ok({ dispatched: true, status: 'RUNNING', channel: 'SYNC_SERVICE', action: null, message: 'Asked PointWise Sync to update it.' });
      }
      return real(u, i);
    }));
    wrap(<AccountsDashboard />);
    const btn = await screen.findByTestId('refresh-row');
    fireEvent.click(btn);
    await waitFor(() => expect(screen.getByTestId('account-row').getAttribute('data-state')).toBe('UPDATING'));
    expect(screen.getByTestId('row-status').textContent).toContain('Updating…');
    expect((screen.getByTestId('refresh-row') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('refresh-row'));
    release();
    await waitFor(() => expect(calls.filter((c) => c.url.includes('/retry'))).toHaveLength(1));
    expect(calls.find((c) => c.url.includes('/retry'))).toMatchObject({ url: expect.stringContaining('/sync-status/loyalty/h1/retry'), method: 'POST' });
    // the row reloads in place and stays Updating while the server says RUNNING
    await waitFor(() => expect(calls.filter((c) => c.url.includes('/loyalty/dashboard/accounts')).length).toBeGreaterThanOrEqual(2));
    expect(screen.getByTestId('account-row').getAttribute('data-state')).toBe('UPDATING');
    // what ran is said on the row
    expect((await screen.findByTestId('refresh-note')).textContent).toContain('Asked PointWise Sync to update it.');
  });

  it('says what to do when nothing can refresh it unattended, and Refresh is off for Don\'t update', async () => {
    stub((u) => {
      if (u.includes('/retry')) return ok({ dispatched: false, status: 'NEEDS_USER', channel: 'EXTENSION', action: { kind: 'OPEN_PAGE', text: 'Open stayclub.example with the PointWise extension.', url: 'https://www.stayclub.example/account' }, message: 'Open stayclub.example with the PointWise extension.' });
      if (u.includes('/loyalty/dashboard/accounts')) return ok(dash({ groups: [{ ...groups[1], persons: [{ ...groups[1].persons[0], rows: [row({ id: 'h1', programName: 'Stay Club' }), row({ id: 'off', programName: 'Paused Club', state: 'DISABLED', canRefresh: false })] }] }] }));
      return null;
    });
    wrap(<AccountsDashboard />);
    const [first, second] = await screen.findAllByTestId('refresh-row');
    expect((second as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(first);
    const note = await screen.findByTestId('refresh-note');
    expect(note.textContent).toContain('Open stayclub.example with the PointWise extension.');
    expect(within(note).getByTestId('open-program').getAttribute('href')).toBe('https://www.stayclub.example/account');
    fireEvent.click(within(note).getByText('Type it in'));
    expect(screen.getByTestId('quick-balance-row')).toBeTruthy();
    expect(screen.queryByTestId('refresh-note')).toBeNull();
    fireEvent.click(within(screen.getByTestId('quick-balance-row')).getByLabelText('Close'));
    fireEvent.click(first);
    fireEvent.click(within(await screen.findByTestId('refresh-note')).getByLabelText('Dismiss'));
    expect(screen.queryByTestId('refresh-note')).toBeNull();
  });

  it('a row that needs the member shows a red stripe and a Fix link; History and Edit are icon buttons', async () => {
    const onHistory = { opened: false };
    stub((u) => (u.includes('/loyalty/dashboard/accounts') ? ok(dash({ groups: [{ ...groups[1], persons: [{ ...groups[1].persons[0], rows: [row({ id: 'h1', programName: 'Stay Club', state: 'ERROR', sync: { targetId: 't', status: 'NEEDS_USER', channel: 'SYNC_SERVICE', action: { kind: 'SIGN_IN', text: 'Sign in again in PointWise Sync.', url: '/loyalty?tab=sync' }, error: null } })] }] }] })) : u.includes('/history') ? ok({ months: [], growth: { startBalance: 0, endBalance: 0, change: 0 } }) : u.includes('/changes') ? ok({ events: [], observations: [] }) : null));
    wrap(<AccountsDashboard />);
    const tr = await screen.findByTestId('account-row');
    expect(tr.querySelector('td')?.className).toContain('bg-red-500');
    const cell = within(tr).getByTestId('row-status');
    expect(within(cell).getByText('Needs sign-in')).toBeTruthy();
    expect(within(cell).getByText('Fix').getAttribute('href')).toBe('/loyalty?tab=sync');
    expect(within(tr).getByLabelText('Edit Stay Club').getAttribute('href')).toBe('/loyalty/accounts/h1/edit');
    fireEvent.click(within(tr).getByLabelText('History of Stay Club'));
    onHistory.opened = !!(await screen.findByTestId('history-drawer'));
    expect(onHistory.opened).toBe(true);
  });
});

describe('Accounts dashboard: Refresh follows the account’s own sources', () => {
  const one = (o: Record<string, unknown>) => dash({ unconfirmed: [], expiringWithinYear: { accounts: 0, points: 0, valueCents: 0, next: [] }, groups: [{ ...groups[1], persons: [{ ...groups[1].persons[0], rows: [row({ id: 'h1', programName: 'Stay Club', ...o })] }] }] });

  it('typed by hand only: ↻ opens the balance field instead of checking anything, and Save stores it', async () => {
    stub((u, init) => {
      if (u.includes('/loyalty/dashboard/accounts')) return ok(one({ sources: { live: 'NONE', email: false, signInStored: false } }));
      if (u.endsWith('/loyalty/accounts/h1') && init?.method === 'PATCH') return ok({ id: 'h1' });
      return null;
    });
    wrap(<AccountsDashboard />);
    expect((await screen.findAllByTestId('row-sources'))[0].textContent).toBe('By hand');
    fireEvent.click(screen.getByTestId('refresh-row'));
    const editor = screen.getByTestId('quick-balance-row');
    expect(calls.some((c) => c.url.includes('/retry'))).toBe(false);
    fireEvent.change(within(editor).getByLabelText(/New Stay Club balance/), { target: { value: '12,345' } });
    fireEvent.click(within(editor).getByTestId('quick-balance-save'));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')).toMatchObject({ url: expect.stringContaining('/loyalty/accounts/h1'), body: { balance: 12345 } }));
  });

  it('extension + e-mail: shows what the mailbox found for this account and the program to open', async () => {
    stub((u) => {
      if (u.includes('/retry'))
        return ok({
          dispatched: true,
          status: 'OK',
          channel: 'MAILBOX',
          action: null,
          manualOnly: false,
          results: [
            { source: 'MAILBOX', outcome: 'UPDATED', delta: 1250, message: 'Updated from e-mail (+1,250).' },
            { source: 'EXTENSION', outcome: 'OPEN', message: 'Open Stay Club with the PointWise extension to update it.' },
          ],
          extension: { url: 'https://www.stayclub.example/account', program: 'Stay Club', autoLogin: false, storedSignIn: false },
          message: 'Updated from e-mail (+1,250). Open Stay Club with the PointWise extension to update it.',
        });
      if (u.includes('/loyalty/dashboard/accounts')) return ok(one({ sources: { live: 'EXTENSION', email: true, signInStored: false } }));
      return null;
    });
    wrap(<AccountsDashboard />);
    expect((await screen.findAllByTestId('row-sources'))[0].textContent).toBe('Extension + e-mail');
    fireEvent.click(screen.getByTestId('refresh-row'));
    const lines = within(await screen.findByTestId('refresh-results')).getAllByRole('listitem');
    expect(lines.map((l) => l.textContent)).toEqual(['E-mail: Updated from e-mail (+1,250).', 'Extension: Open Stay Club with the PointWise extension to update it.']);
    expect(screen.getByTestId('open-program').textContent).toBe('Open Stay Club');
    expect(screen.getByTestId('open-program').getAttribute('href')).toBe('https://www.stayclub.example/account');
    expect(screen.getByTestId('refresh-note').textContent).not.toContain('Checked your mailbox');
  });
});

describe('Accounts dashboard: multi-card Chase sub-accounts, verification & negative defense', () => {
  it('formats negative dollar amounts cleanly as -$15 and renders expanded UR card balances + reconciliation controls', async () => {
    expect(dollars(-1500)).toBe('-$15');

    const chaseRow = row({
      id: 'chase-1',
      programName: 'Chase Ultimate Rewards',
      programCode: 'CHASE_UR',
      balance: 221014,
      calculatedBalance: 221014,
      reportedBalance: 220014,
      reconciliationDelta: 1000,
      verificationStatus: 'MISMATCH',
      valueCents: 331521,
      subAccounts: [
        {
          kind: 'CARD',
          name: 'Chase Sapphire Reserve',
          last4: '1369',
          balance: 120540,
          valueCents: 180810,
          expiresAt: null,
          expiringSoon: false,
          status: 'ACTIVE',
          verificationStatus: 'MISMATCH',
          captureSource: 'EXTENSION',
          capturedAt: '2026-12-09T11:55:00Z',
          cardholder: 'PRIMARY',
        },
        {
          kind: 'CARD',
          name: 'Chase Freedom',
          last4: '3812',
          balance: null,
          valueCents: null,
          expiresAt: null,
          expiringSoon: false,
          status: 'UNAVAILABLE',
          verificationStatus: 'UNVERIFIED',
          cardholder: 'AUTHORIZED_USER',
        },
      ],
    });

    stub((u, init) => {
      if (u.includes('/loyalty/dashboard/accounts')) {
        return ok(
          dash({
            unconfirmed: [],
            expiringWithinYear: { accounts: 0, points: 0, valueCents: 0, next: [] },
            groups: [{ category: 'Credit Cards', label: 'Credit Cards', persons: [{ memberId: 'm1', member: 'Alex', rows: [chaseRow], totals: { accounts: 1, valueCents: 331521, change: 0 } }], totals: { accounts: 1, valueCents: 331521, change: 0 } }],
          }),
        );
      }
      if (u.endsWith('/loyalty/accounts/chase-1/reconcile') && init?.method === 'POST') return ok({ id: 'chase-1', verificationStatus: 'MATCHED' });
      return null;
    });

    wrap(<AccountsDashboard />);
    const badges = await screen.findAllByTestId('verification-badge');
    expect(badges[0].textContent).toContain('Difference Detected');

    fireEvent.click(screen.getByTestId('expand-row'));
    const subs = await screen.findAllByTestId('sub-account');
    expect(subs.length).toBe(2);
    expect(subs[0].textContent).toContain('120,540');
    expect(subs[0].textContent).toContain('Extension');
    expect(subs[1].textContent).toContain('AU');
    expect(subs[1].textContent).toContain('Needs capture');

    const summary = await screen.findByTestId('reconciliation-summary');
    expect(summary.textContent).toContain('221,014');
    expect(summary.textContent).toContain('220,014');
    fireEvent.click(within(summary).getByTestId('reconcile-calculated'));
    await waitFor(() => expect(calls.find((c) => c.url.includes('/reconcile'))).toMatchObject({ method: 'POST', body: { mode: 'CALCULATED' } }));
  });
});
