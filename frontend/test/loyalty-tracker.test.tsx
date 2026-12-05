import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CertificateList, ExpiryDashboardView, LoyaltySummaryView, LoyaltyTrackerImport, RedemptionPlanner, ValueCreatedView } from '../src/components/loyalty-tracker';
import { daysText, looksLikeSheetUrl } from '../src/lib/loyalty-tracker';

vi.mock('next-auth/react', () => ({ useSession: () => ({ status: 'authenticated', data: { accessToken: 't', user: { role: 'USER' } } }) }));

const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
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

const item = (o: Record<string, unknown>) => ({ type: 'CERTIFICATE', category: 'FREE_NIGHT', label: 'Hilton Free Night', program: 'Hilton', owner: 'Alex', balance: 1, unit: 'certificate', date: '2027-01-10T00:00:00Z', daysLeft: 20, valueCents: 60_000, band: 'RED', bucket: 'D30', refId: 'c1', priority: { score: 80, level: 'HIGH' }, suggestion: 'Book a stay that uses it before it expires.', ...o });
const DASH = {
  generatedAt: '2026-11-29T00:00:00Z',
  certificates: { D30: [item({})], D60: [], D90: [item({ refId: 'c2', label: 'TravelBank', type: 'TRAVEL_CREDIT', band: 'ORANGE', bucket: 'D90', daysLeft: 75, valueCents: 12_500 })], D180: [] },
  points: [item({ refId: 'a1', type: 'POINTS', label: 'AAdvantage miles', balance: 40_000, unit: 'miles', band: 'RED', daysLeft: 12, valueCents: 60_000 })],
  statuses: [],
  cashback: [item({ refId: 'k1', type: 'CASHBACK', label: 'Rakuten cash back', band: 'YELLOW', daysLeft: 120, valueCents: 4_000 })],
  all: [],
  totals: { D30: { count: 2, valueCents: 120_000 }, D60: { count: 0, valueCents: 0 }, D90: { count: 1, valueCents: 12_500 }, D180: { count: 1, valueCents: 4_000 }, LATER: { count: 0, valueCents: 0 }, PAST: { count: 0, valueCents: 0 } },
  atRiskCents: 136_500,
};

describe('loyalty tracker helpers', () => {
  it('says how far away a date is and recognises Sheets links', () => {
    expect([daysText(0), daysText(1), daysText(9), daysText(-1), daysText(-4)]).toEqual(['today', '1 day', '9 days', '1 day ago', '4 days ago']);
    expect(looksLikeSheetUrl('https://docs.google.com/spreadsheets/d/abc/edit')).toBe(true);
    expect(looksLikeSheetUrl('https://example.com/x.csv')).toBe(false);
  });
});

describe('expiration dashboard', () => {
  it('shows the four windows, the colour key, and each item with its band', async () => {
    stub((u) => (u.includes('/loyalty/expiration-dashboard') ? ok(DASH) : null));
    wrap(<ExpiryDashboardView />);
    await screen.findByTestId('expiry-dashboard');
    const buckets = screen.getByTestId('expiry-buckets');
    expect(buckets.textContent).toContain('Within 30 days');
    expect(buckets.textContent).toContain('$1,200 at stake');
    expect(screen.getByLabelText('Colour key').textContent).toContain('Under 30 days');
    const rows = screen.getAllByTestId('expiry-row');
    expect(rows.map((r) => r.getAttribute('data-band'))).toEqual(['RED', 'ORANGE', 'RED', 'YELLOW']);
    expect(within(screen.getByTestId('expiry-points')).getByText(/40,000 miles/)).toBeTruthy();
  });

  it('certificates only, when asked', async () => {
    stub((u) => (u.includes('/loyalty/expiration-dashboard') ? ok(DASH) : null));
    wrap(<ExpiryDashboardView only="certificates" />);
    await screen.findByTestId('expiry-certificates');
    expect(screen.queryByTestId('expiry-points')).toBeNull();
  });
});

describe('household summary', () => {
  const SUMMARY = {
    bank: [{ program: 'Amex Membership Rewards', code: 'AMEX_MR', kind: 'OTHER', unit: 'points', points: 150_000, valueCents: 300_000, members: [{ member: 'Alex', points: 100_000, valueCents: 1 }, { member: 'Sam', points: 50_000, valueCents: 1 }] }],
    airlines: [],
    hotels: [{ program: 'Hilton Honors', code: 'HH_HONORS', kind: 'HOTEL', unit: 'points', points: 300_000, valueCents: 150_000, members: [{ member: 'Alex', points: 300_000, valueCents: 1 }] }],
    other: [],
    certificates: { count: 2, valueCents: 72_500, byCategory: [] },
    cashback: { balanceCents: 4_000, pendingCents: 1_000, sites: [] },
    byMember: [{ member: 'Alex', pointsValueCents: 1, certificatesValueCents: 2, cashbackCents: 3, totalCents: 6 }],
    totals: { bankCents: 300_000, airlinesCents: 0, hotelsCents: 150_000, otherCents: 0, certificatesCents: 72_500, cashbackCents: 5_000, totalCents: 527_500 },
  };
  it('shows totals by kind and members, or one kind', async () => {
    stub((u) => (u.includes('/loyalty/summary') ? ok(SUMMARY) : null));
    wrap(<LoyaltySummaryView />);
    const s = await screen.findByTestId('loyalty-summary');
    expect(s.textContent).toContain('$5,275');
    expect(s.textContent).toContain('Alex 100,000 · Sam 50,000');
    cleanup();
    wrap(<LoyaltySummaryView only="airlines" />);
    expect((await screen.findByTestId('summary-airlines')).textContent).toContain('No airline programs recorded yet.');
  });

  it('every line of Everything has a tile; certificates show their count and how many have no value yet', async () => {
    const summary = {
      ...SUMMARY,
      certificates: { count: 9, valueCents: 158_600, estimatedCents: 158_600, unvaluedCount: 6, byCategory: [] },
      byMember: [
        { member: 'Alex', pointsValueCents: 1, certificatesValueCents: 0, certificatesCount: 5, certificatesUnvalued: 5, cashbackCents: 0, totalCents: 1 },
        { member: 'Sam', pointsValueCents: 1, certificatesValueCents: 158_600, certificatesCount: 4, certificatesUnvalued: 1, cashbackCents: 0, totalCents: 1 },
      ],
      totals: { ...SUMMARY.totals, otherCents: 5_392, certificatesCents: 158_600, totalCents: 638_992 },
    };
    stub((u) => (u.includes('/loyalty/summary') ? ok(summary) : null));
    wrap(<LoyaltySummaryView />);
    await screen.findByTestId('loyalty-summary');
    expect(screen.getByTestId('summary-tile-other-programs').textContent).toBe('Other programs$53.92none recorded');
    expect(screen.getByTestId('summary-tile-certificates').textContent).toBe('Certificates$1,586.009 certificates, 6 unvalued$1,586.00 estimated');
    expect(screen.getByTestId('summary-tile-bank-programs').textContent).toBe('Bank programs$3,000.001 program');
    expect(screen.getByTestId('summary-tile-cash-back').textContent).toContain('$10.00 pending');
    // 4 × 2 from tablets up, 2 × 4 on phones; every tile a column with the detail at its foot; Everything stands out
    const grid = screen.getByTestId('summary-tiles');
    expect(grid.children).toHaveLength(8);
    expect(grid.className).toContain('lg:grid-cols-4');
    expect(grid.className).not.toMatch(/grid-cols-(3|5|6|7|8)\b/);
    for (const tile of Array.from(grid.children)) expect(tile.className).toContain('flex-col');
    expect(screen.getByTestId('summary-tile-everything').className).toContain('bg-brand-50');
    expect(screen.getByTestId('summary-tile-everything').textContent).toBe('Everything$6,389.92the 7 tiles added up');
    const byMember = screen.getByText('Alex').closest('li')!.textContent;
    expect(byMember).toContain('certificates $0 (5 certificates, none valued yet)');
    expect(screen.getByText('Sam').closest('li')!.textContent).toContain('certificates $1,586 (4 certificates, 1 with no value yet)');
  });
});

describe('certificates by kind', () => {
  it('lists, reserves and adds a travel credit with its cash value', async () => {
    stub((u, init) => {
      if (u.includes('/household/members')) return ok([{ id: 'p1', nickname: 'Alex' }]);
      if (u.includes('/loyalty/certificates?category=TRAVEL_CREDIT')) return ok([{ id: 'c1', category: 'TRAVEL_CREDIT', name: 'United TravelBank', program: null, member: 'Alex', status: 'AVAILABLE', quantity: 1, expiresAt: '2027-08-01T00:00:00Z', pointCap: null, eligible: [], blackout: null, restrictions: null, potentialValueCents: 0, valueCents: 12_500, view: { state: 'AVAILABLE', daysLeft: 200 } }]);
      if (init?.method) return ok({});
      return null;
    });
    wrap(<CertificateList category="TRAVEL_CREDIT" title="Travel credits" />);
    const row = await screen.findByTestId('certificate-row');
    expect(row.textContent).toContain('$125');
    fireEvent.click(within(row).getByRole('button', { name: 'Reserve' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')).toBeTruthy());
    expect(JSON.parse(calls.find((c) => c.method === 'PATCH')!.body as string)).toEqual({ status: 'RESERVED' });
    await screen.findByRole('option', { name: 'Alex' });
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Delta eCredit' } });
    fireEvent.change(screen.getByLabelText('Amount ($)'), { target: { value: '80' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')).toBeTruthy());
    expect(JSON.parse(calls.find((c) => c.method === 'POST')!.body as string)).toEqual({ profileId: 'p1', category: 'TRAVEL_CREDIT', name: 'Delta eCredit', quantity: 1, valueCents: 8_000 });
  });
});

describe('redemption planner', () => {
  it('sends the trip and shows the ordered steps with the assumptions', async () => {
    stub((u) =>
      u.includes('/loyalty/redemption-plan')
        ? ok({ destination: 'Maui', region: 'SHORT_INTERNATIONAL', nights: 5, travelers: 4, totalValueCents: 300_000, uncovered: { nights: 0, flights: false }, assumptions: ['Award prices are planning estimates.'], steps: [{ kind: 'CERTIFICATE', text: "Use Sam's Aspire Free Night for 1 night.", member: 'Sam', points: null, nights: 1, valueCents: 45_000, urgent: true, refId: 'c1' }] })
        : null,
    );
    wrap(<RedemptionPlanner />);
    fireEvent.change(screen.getByLabelText('Destination'), { target: { value: 'Maui' } });
    fireEvent.change(screen.getByLabelText('Travellers'), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make a plan' }));
    const plan = await screen.findByTestId('redemption-plan');
    expect(plan.textContent).toContain('5 nights in Maui for 4: about $3,000 paid with rewards.');
    expect(plan.textContent).toContain('Use first');
    expect(JSON.parse(calls.find((c) => c.url.includes('redemption-plan'))!.body as string)).toEqual({ destination: 'Maui', nights: 5, travelers: 4, include: 'BOTH' });
  });
});

describe('value created', () => {
  it('shows lifetime, year, month, household, sources and members', async () => {
    stub((u) =>
      u.includes('/analytics/value-created')
        ? ok({ asOf: '', lifetime: { totalCents: 82_500, byComponent: [{ component: 'CERTIFICATES_REDEEMED', label: 'Certificates redeemed', cents: 50_000 }] }, annual: { totalCents: 32_500, byComponent: [] }, monthly: { totalCents: 2_500, byComponent: [] }, household: { totalCents: 82_500, byComponent: [] }, byMonth: [{ month: '2026-11', cents: 2_500 }], perMember: [{ member: 'Sam', totalCents: 50_000, byComponent: [] }], top: [], notes: ['Points earned count at half their value: they are not spent yet.'] })
        : null,
    );
    wrap(<ValueCreatedView />);
    await screen.findByTestId('value-created');
    expect(screen.getByTestId('value-lifetime').textContent).toContain('$825');
    expect(screen.getByTestId('value-this-year').textContent).toContain('$325');
    expect(screen.getByText('Certificates redeemed')).toBeTruthy();
    expect(screen.getByText('Sam')).toBeTruthy();
    expect(screen.getByRole('table', { name: 'Value created per month' })).toBeTruthy();
  });
});

describe('tracker import', () => {
  const JOB = {
    id: 'j1',
    source: 'SPREADSHEET',
    status: 'PREVIEW',
    fileName: 'tracker.xlsx',
    createdAt: '',
    summary: { kind: 'LOYALTY', owners: ['Alex', 'Sam'], newMembers: ['Sam'], sheetsRead: [{ name: 'Loyalty_Programs', kind: 'PROGRAMS', rows: 2 }], programs: { NEW: 1, UPDATE: 0, DUPLICATE: 1, ERROR: 0, SKIPPED: 0 }, certificates: { NEW: 1, UPDATE: 0, DUPLICATE: 0, ERROR: 0, SKIPPED: 0 }, credits: { NEW: 1, UPDATE: 0, DUPLICATE: 0, ERROR: 0, SKIPPED: 0 }, statuses: { NEW: 0, UPDATE: 0, DUPLICATE: 0, ERROR: 0, SKIPPED: 0 }, cashback: { NEW: 0, UPDATE: 0, DUPLICATE: 0, ERROR: 0, SKIPPED: 0 } },
    errors: [{ sheet: 'Loyalty_Programs', row: 9, message: 'Program name is missing', severity: 'ERROR' }],
    rows: [
      { id: 'r1', kind: 'LOYALTY', rowNumber: 2, result: 'NEW', message: 'new account · Hilton Honors', data: { parsed: { programName: 'Hilton Honors', owner: 'Alex' } } },
      { id: 'r2', kind: 'LOYALTY', rowNumber: 3, result: 'DUPLICATE', message: 'already tracked with the same balance', data: { parsed: { programName: 'AAdvantage', owner: 'Sam' } } },
      { id: 'r3', kind: 'CERTIFICATE', rowNumber: 2, result: 'NEW', message: 'new free night', data: { parsed: { name: 'Hilton Free Night', owner: 'Alex' } } },
      { id: 'r4', kind: 'CREDIT', rowNumber: 2, result: 'NEW', message: 'new credit from Venture X, $300.00', data: { parsed: { program: 'Capital One Miles', creditType: 'Capital One Travel credit', owner: 'Sam' } } },
    ],
  };

  it('previews a file by kind, then imports it', async () => {
    stub((u, init) => {
      if (u.endsWith('/imports/loyalty') && init?.method === 'POST') return ok(JOB);
      if (u.endsWith('/imports/loyalty/j1/commit')) return ok({ accountsCreated: 1, accountsUpdated: 0, certificatesCreated: 1, creditsCreated: 1, creditsUpdated: 0, statusesCreated: 0, statusesUpdated: 0, cashbackUpdated: 0, membersCreated: 1, failed: [] });
      return null;
    });
    wrap(<LoyaltyTrackerImport />);
    const input = screen.getByLabelText('Excel or CSV file') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['x'], 'tracker.xlsx')] } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview the file' }));
    const preview = await screen.findByTestId('loyalty-preview');
    expect(preview.textContent).toContain('New household members: Sam.');
    expect(screen.getAllByTestId('loyalty-row')).toHaveLength(2);
    // each row: its spreadsheet row, what it is and whose, then the message on its own line (never run together)
    const first = screen.getAllByTestId('loyalty-row')[0];
    expect(first.querySelector('p')!.textContent).toBe('Row 2 Hilton Honors · Alex');
    expect(first.querySelectorAll('p')[1].textContent).toBe('new account · Hilton Honors');
    expect(first.querySelector('[title]')!.getAttribute('title')).toBe('Loyalty_Programs row 2');
    expect(screen.getByText('1 problem in the file')).toBeTruthy();
    expect(screen.getByTestId('loyalty-tab-CREDIT').textContent).toBe('Credits (1 new, 0 updated, 0 duplicate)');
    fireEvent.click(screen.getByTestId('loyalty-tab-CREDIT'));
    expect(screen.getAllByTestId('loyalty-row')[0].querySelector('p')!.textContent).toBe('Row 2 Capital One Miles · Capital One Travel credit · Sam');
    fireEvent.click(screen.getByTestId('loyalty-tab-CERTIFICATE'));
    expect(screen.getAllByTestId('loyalty-row')).toHaveLength(1);
    fireEvent.click(screen.getByTestId('loyalty-commit'));
    expect((await screen.findByTestId('loyalty-result')).textContent).toContain('1 new and 0 updated accounts, 1 certificates, 1 credits, 0 statuses, 0 cash-back balances, 1 new member.');
  });

  it('lists Membership rows under Memberships, and says how many moved off Loyalty programs', async () => {
    const job = {
      ...JOB,
      summary: { ...JOB.summary, memberships: { NEW: 2, UPDATE: 0, DUPLICATE: 0, ERROR: 0, SKIPPED: 0 } },
      errors: [],
      rows: [
        ...JOB.rows,
        { id: 'm1', kind: 'MEMBERSHIP', rowNumber: 24, result: 'NEW', message: 'new membership · Global Entry · moves it from Loyalty programs to Memberships', data: { parsed: { programName: 'Global Entry', owner: 'Alex' } } },
        { id: 'm2', kind: 'MEMBERSHIP', rowNumber: 25, result: 'NEW', message: 'new membership · Passport', data: { parsed: { programName: 'Passport', owner: 'Jo' } } },
      ],
    };
    stub((u, init) => {
      if (u.endsWith('/imports/loyalty') && init?.method === 'POST') return ok(job);
      if (u.endsWith('/imports/loyalty/j1/commit')) return ok({ accountsCreated: 1, accountsUpdated: 0, membershipsCreated: 2, membershipsUpdated: 0, accountsMovedToMemberships: 1, certificatesCreated: 1, creditsCreated: 1, creditsUpdated: 0, statusesCreated: 0, statusesUpdated: 0, cashbackUpdated: 0, membersCreated: 1, failed: [] });
      return null;
    });
    wrap(<LoyaltyTrackerImport />);
    fireEvent.change(screen.getByLabelText('Excel or CSV file'), { target: { files: [new File(['x'], 'tracker.xlsx')] } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview the file' }));
    await screen.findByTestId('loyalty-preview');
    expect(screen.getByTestId('loyalty-tab-MEMBERSHIP').textContent).toBe('Memberships (2 new, 0 updated, 0 duplicate)');
    fireEvent.click(screen.getByTestId('loyalty-tab-MEMBERSHIP'));
    const rows = screen.getAllByTestId('loyalty-row');
    expect(rows.map((r) => r.querySelector('p')!.textContent)).toEqual(['Row 24 Global Entry · Alex', 'Row 25 Passport · Jo']);
    expect(rows[0].querySelector('[title]')!.getAttribute('title')).toBe('Loyalty_Programs row 24');
    fireEvent.click(screen.getByTestId('loyalty-commit'));
    expect((await screen.findByTestId('loyalty-result')).textContent).toContain('1 new and 0 updated accounts, 2 memberships (1 moved from Loyalty programs), 1 certificates');
  });

  it('only offers a Google Sheets preview for a Sheets link, and sends it as is', async () => {
    stub((u) => (u.endsWith('/imports/loyalty/sheet-url') ? ok(JOB) : null));
    wrap(<LoyaltyTrackerImport />);
    const btn = screen.getByRole('button', { name: 'Preview the sheet' }) as HTMLButtonElement;
    fireEvent.change(screen.getByLabelText('Google Sheets link'), { target: { value: 'https://example.com/x' } });
    expect(btn.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Google Sheets link'), { target: { value: 'https://docs.google.com/spreadsheets/d/abc/edit' } });
    fireEvent.click(btn);
    await screen.findByTestId('loyalty-preview');
    expect(JSON.parse(calls.find((c) => c.url.includes('sheet-url'))!.body as string)).toEqual({ url: 'https://docs.google.com/spreadsheets/d/abc/edit' });
  });
});
