import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProgramCreditsTab } from '../src/components/loyalty-credits';
import { creditAmountLine, creditExpiryLine, dollarsToCents } from '../src/lib/loyalty-credits';

vi.mock('next-auth/react', () => ({ useSession: () => ({ status: 'authenticated', data: { accessToken: 't', user: { role: 'USER' } } }) }));

const ok = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const wrap = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
const calls: Array<{ url: string; method?: string; body?: unknown }> = [];
function stub(handler: (u: string, init?: RequestInit) => Response | null) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method, body: init?.body });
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

/** Synthetic household: Alex (Me) and Sam (Spouse). */
const MEMBERS = [
  { id: 'alex', nickname: 'Alex', relationship: 'SELF', isPrimary: true },
  { id: 'sam', nickname: 'Sam', relationship: 'SPOUSE', isPrimary: false },
];
const credit = (o: Record<string, unknown>) => ({ id: 'c1', memberId: 'alex', member: 'Alex', type: 'TravelBank cash', source: null, balanceCents: 5_000, annualCents: null, resets: null, notes: null, expiresAt: null, daysLeft: null, band: 'GREEN', status: 'AVAILABLE', live: true, expiringSoon: false, ...o });
const VIEW = {
  programs: [
    {
      key: 'UA_MILEAGEPLUS',
      program: 'United MileagePlus',
      programCode: 'UA_MILEAGEPLUS',
      pointsValueCents: 12_600,
      accounts: 2,
      creditsCents: 15_000,
      expiringSoonCents: 5_000,
      credits: [
        credit({ id: 'quest', source: 'United Quest', annualCents: 12_500, resets: 'Calendar year', expiresAt: '2026-12-31', daysLeft: 27, band: 'RED', expiringSoon: true }),
        credit({ id: 'explorer', source: 'United Explorer', balanceCents: 5_000, annualCents: 10_000, resets: 'Calendar year' }),
        credit({ id: 'sam-tb', memberId: 'sam', member: 'Sam', source: 'United Explorer', balanceCents: 5_000 }),
        credit({ id: 'old', type: 'Old voucher', balanceCents: 7_000, status: 'USED', live: false, band: 'EXPIRED' }),
      ],
    },
    { key: 'NAME:southwest rapid rewards', program: 'Southwest Rapid Rewards', programCode: null, pointsValueCents: 0, accounts: 0, creditsCents: 16_298, expiringSoonCents: 0, credits: [credit({ id: 'sw', memberId: 'sam', member: 'Sam', type: 'Travel Funds', balanceCents: 16_298, notes: 'No expiration' })] },
    { key: 'HH_HONORS', program: 'Hilton Honors', programCode: 'HH_HONORS', pointsValueCents: 50_000, accounts: 1, creditsCents: 0, expiringSoonCents: 0, credits: [] },
  ],
  totals: { pointsValueCents: 62_600, creditsCents: 31_298, combinedCents: 93_898, expiringSoonCents: 5_000, liveCredits: 4 },
  byMember: [
    { memberId: 'sam', member: 'Sam', pointsValueCents: 600, creditsCents: 21_298 },
    { memberId: 'alex', member: 'Alex', pointsValueCents: 62_000, creditsCents: 10_000 },
  ],
};

function serve(view = VIEW) {
  stub((u, init) => {
    if (u.endsWith('/household/members')) return ok(MEMBERS);
    if (u.includes('/loyalty/program-credits') && (!init?.method || init.method === 'GET')) {
      if (u.includes('memberId=sam')) return ok({ ...view, programs: view.programs.map((p) => ({ ...p, credits: p.credits.filter((c) => c.memberId === 'sam') })).filter((p) => p.credits.length || p.accounts) });
      return ok(view);
    }
    if (u.includes('/loyalty/program-credits')) return ok(init?.method === 'DELETE' ? null : { id: 'x' }, init?.method === 'DELETE' ? 204 : 200);
    return null;
  });
}

describe('program credits: helpers', () => {
  it('describes a credit: balance first, then yearly value and reset rule; expiry in words', () => {
    expect(creditAmountLine({ balanceCents: 5_000, annualCents: 12_500, resets: 'Calendar year', live: true })).toBe('$50 available · $125 a year · Calendar year');
    expect(creditAmountLine({ balanceCents: 2_550, annualCents: null, resets: null, live: false })).toBe('$25.50');
    expect(creditExpiryLine({ expiresAt: '2026-12-31', daysLeft: 27, status: 'AVAILABLE' })).toBe('Expires Dec 31, 2026 (in 27 days)');
    expect(creditExpiryLine({ expiresAt: '2026-11-01', daysLeft: -33, status: 'EXPIRED' })).toBe('Expired Nov 1, 2026');
    expect(creditExpiryLine({ expiresAt: null, daysLeft: null, status: 'AVAILABLE' })).toBe('No expiry date');
    expect([dollarsToCents('$1,234.50'), dollarsToCents(''), dollarsToCents('-1'), dollarsToCents('abc')]).toEqual([123_450, null, null, null]);
  });
});

describe('program credits tab', () => {
  it('keeps points value and credits apart, in the totals and on every program', async () => {
    serve();
    wrap(<ProgramCreditsTab />);
    await screen.findByTestId('programs-with-credits');
    expect(screen.getByTestId('credits-points-value').textContent).toContain('$626');
    expect(screen.getByTestId('credits-total').textContent).toContain('$312.98');
    expect(screen.getByTestId('credits-expiring').textContent).toContain('$50');
    expect(screen.getByTestId('credits-combined').textContent).toContain('$938.98');
    const united = screen.getAllByTestId('credit-program').find((p) => p.dataset.program === 'United MileagePlus')!;
    expect(within(united).getByTestId('program-points-value').textContent).toBe('Points value$126');
    expect(within(united).getByTestId('program-credits-total').textContent).toBe('Credits$150');
    expect(united.textContent).toContain('$50 expiring soon');
  });

  it('lists every credit on its own line: two TravelBank credits of one member, and the Spouse\'s, never merged', async () => {
    serve();
    wrap(<ProgramCreditsTab />);
    await screen.findByTestId('programs-with-credits');
    const united = screen.getAllByTestId('credit-program').find((p) => p.dataset.program === 'United MileagePlus')!;
    const rows = within(united).getAllByTestId('program-credit');
    expect(rows.map((r) => r.dataset.creditId)).toEqual(['quest', 'explorer', 'sam-tb', 'old']);
    expect(rows.map((r) => r.dataset.member)).toEqual(['Alex', 'Alex', 'Sam', 'Alex']);
    expect(rows[0].textContent).toContain('$50 available · $125 a year · Calendar year');
    expect(rows[0].textContent).toContain('from United Quest');
    expect(within(rows[0]).getByTestId('credit-band').textContent).toBe('Expires soon');
    expect(rows[1].textContent).toContain('from United Explorer');
    // a used credit is listed with its status, and can be made available again
    expect(rows[3].textContent).toContain('Used');
    expect(within(rows[3]).getByRole('button', { name: 'Mark available' })).toBeTruthy();
    // a program without credits is tucked away, and still offers to add one
    const without = screen.getByTestId('programs-without-credits');
    expect(without.textContent).toContain('Programs without credits (1)');
    expect(within(without).getByRole('button', { name: 'No credits · add one' })).toBeTruthy();
  });

  it('filters by household member', async () => {
    serve();
    wrap(<ProgramCreditsTab />);
    await screen.findByTestId('programs-with-credits');
    expect(screen.getByTestId('credits-by-member').textContent).toContain('Sam');
    fireEvent.change(screen.getByLabelText('Household member'), { target: { value: 'sam' } });
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/loyalty/program-credits?memberId=sam'))).toBe(true));
    await waitFor(() => expect(screen.getAllByTestId('program-credit').every((r) => r.dataset.member === 'Sam')).toBe(true));
    expect(screen.queryByTestId('credits-by-member')).toBeNull();
  });

  it('adds, edits, marks used and deletes a credit', async () => {
    serve();
    wrap(<ProgramCreditsTab />);
    await screen.findByTestId('programs-with-credits');
    const united = () => screen.getAllByTestId('credit-program').find((p) => p.dataset.program === 'United MileagePlus')!;

    // add, for the Spouse, on this program
    fireEvent.click(within(united()).getByRole('button', { name: 'Add another credit' }));
    const form = within(united()).getByTestId('credit-add');
    fireEvent.change(within(form).getByLabelText('Household member'), { target: { value: 'sam' } });
    fireEvent.change(within(form).getByLabelText('Credit type'), { target: { value: 'Flight credit' } });
    fireEvent.change(within(form).getByLabelText('Balance ($)'), { target: { value: '$125.50' } });
    fireEvent.change(within(form).getByLabelText('Resets'), { target: { value: 'Calendar year' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Add credit' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    expect(JSON.parse(calls.find((c) => c.method === 'POST')!.body as string)).toEqual({ profileId: 'sam', programCode: 'UA_MILEAGEPLUS', type: 'Flight credit', balanceCents: 12_550, resets: 'Calendar year' });

    // edit the first credit's balance
    const first = () => within(united()).getAllByTestId('program-credit')[0];
    fireEvent.click(within(first()).getByRole('button', { name: 'Edit' }));
    const edit = within(first()).getByTestId('credit-edit');
    expect((within(edit).getByLabelText('Balance ($)') as HTMLInputElement).value).toBe('50.00');
    fireEvent.change(within(edit).getByLabelText('Balance ($)'), { target: { value: '20' } });
    fireEvent.click(within(edit).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH' && c.url.endsWith('/program-credits/quest'))).toBe(true));
    expect(JSON.parse(calls.find((c) => c.method === 'PATCH')!.body as string)).toMatchObject({ balanceCents: 2_000, annualCents: 12_500, resets: 'Calendar year', expiresAt: '2026-12-31T00:00:00.000Z', source: 'United Quest' });

    // mark used
    fireEvent.click(within(first()).getByRole('button', { name: 'Mark used' }));
    await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH').map((c) => JSON.parse(c.body as string))).toContainEqual({ status: 'USED' }));

    // delete asks first
    fireEvent.click(within(first()).getByRole('button', { name: 'Delete' }));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    fireEvent.click(within(first()).getByRole('button', { name: 'Delete this credit' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/program-credits/quest'))).toBe(true));
  });

  it('a credit for a program with no account is added by name', async () => {
    serve({ ...VIEW, programs: [] });
    wrap(<ProgramCreditsTab />);
    expect(await screen.findByText(/no program credits yet/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add a credit to another program' }));
    fireEvent.change(screen.getByLabelText('Program'), { target: { value: 'Southwest Rapid Rewards' } });
    fireEvent.change(screen.getByLabelText('Credit type'), { target: { value: 'Travel Funds' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add credit' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    expect(JSON.parse(calls.find((c) => c.method === 'POST')!.body as string)).toEqual({ profileId: 'alex', programName: 'Southwest Rapid Rewards', type: 'Travel Funds' });
  });
});
