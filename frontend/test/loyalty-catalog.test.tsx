import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountEditForm } from '../src/components/account-edit';
import { AddProgramDialog } from '../src/components/add-program';
import { applyToggle, cleanName, type EditableAccount, formFromAccount, last4, liveSyncText, settingsPatch, validateSettings } from '../src/lib/loyalty-catalog';

/** AwardWallet parity, Phase 2: the "Add a program" dialog and the account edit form. Synthetic data only. */
vi.mock('next-auth/react', () => ({ useSession: () => ({ status: 'authenticated', data: { accessToken: 't', user: { role: 'USER' } } }) }));
const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }), usePathname: () => '/loyalty', useSearchParams: () => new URLSearchParams() }));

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
  push.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const entry = (o: Record<string, unknown>) => ({ type: 'program', code: 'AW_RAIL', name: 'Test Rail (Guest Points)', shortName: 'Test Rail', kind: 'TRAIN', category: 'Trains', aliases: [], domains: ['testrail.example'], popularity: 80, syncModes: ['server', 'extension'], centsPerPoint: 1.75, valueSource: 'AWARDWALLET', origin: 'AWARDWALLET', ...o });
const catalog = (results: unknown[], popular: unknown[] = results) => ({
  total: 3,
  categories: [
    { category: 'Credit Cards', label: 'Credit Cards', count: 1 },
    { category: 'Trains', label: 'Trains', count: 1 },
    { category: 'Dining', label: 'Dining', count: 1 },
    { category: 'Parking', label: 'Parking', count: 0 },
  ],
  results,
  popular,
  attribution: { text: 'Point and mile values are calculated and managed by AwardWallet.', url: 'https://awardwallet.com/point-mile-values' },
});
const members = [
  { id: 'm1', nickname: 'Alex' },
  { id: 'm2', nickname: 'Sam' },
];

const account = (o: Partial<EditableAccount> = {}): EditableAccount =>
  ({
    id: 'a1',
    profileId: 'm1',
    member: 'Alex',
    programCode: 'AW_RAIL',
    programName: 'Test Rail (Guest Points)',
    kind: 'TRAIN',
    isBankCurrency: false,
    unit: 'points',
    centsPerPoint: 1.75,
    nickname: null,
    accountLast4: '6789',
    balance: 12000,
    pendingBalance: 0,
    lifetimePoints: 0,
    statusLevel: null,
    expiresAt: '2027-05-01T00:00:00.000Z',
    lastActivityAt: null,
    valueCents: 21000,
    policy: { type: 'UNKNOWN', months: null, resetConditions: [], verified: false, source: null },
    prediction: { level: 'LOW' } as never,
    balanceSource: 'MANUAL',
    balanceReliability: 25,
    balanceObservedAt: null,
    balanceVerification: 'UNVERIFIED',
    refreshConfidence: 25,
    lastObservedAt: null,
    lastSuccessfulRefreshAt: null,
    nextRefreshAt: null,
    refreshPriority: 'NORMAL',
    freshness: 'FRESH',
    archived: false,
    doNotExpire: false,
    backgroundUpdating: true,
    dontUpdate: false,
    autoLogin: false,
    credentialMode: 'EXTENSION',
    credentialStored: false,
    loginMasked: null,
    balanceWatch: null,
    goalPoints: null,
    valueSource: 'AWARDWALLET',
    catalogCode: 'rail',
    syncModes: ['server', 'extension'],
    programDomain: 'testrail.example',
    notes: null,
    ...o,
  }) as EditableAccount;

describe('loyalty-catalog lib', () => {
  it('builds the form from an account and patches only what changed', () => {
    const a = account({ balanceWatch: { startedAt: '2026-12-01T00:00:00Z', source: 'MR', expectedPoints: 5000, requestedAt: '2026-12-02T00:00:00Z' }, goalPoints: 100, nickname: 'n', notes: 'x' });
    const f = formFromAccount(a);
    expect(f).toMatchObject({ expiresAt: '2027-05-01', watch: true, watchSource: 'MR', watchPoints: '5000', watchRequestedAt: '2026-12-02', goalPoints: '100', nickname: 'n', notes: 'x' });
    expect(settingsPatch(f, f)).toEqual({});
    const next = { ...f, profileId: 'm2', nickname: ' new ', accountNumber: ' 999 ', expiresAt: '', archived: true, credentialMode: 'EMAIL' as const, watch: false, goalPoints: '', notes: 'y' };
    expect(settingsPatch(f, next)).toEqual({ profileId: 'm2', nickname: 'new', accountNumber: '999', expiresAt: null, archived: true, credentialMode: 'EMAIL', balanceWatch: null, goalPoints: null, notes: 'y' });
    const g = formFromAccount(account());
    expect(settingsPatch(g, { ...g, expiresAt: '2027-01-02', watch: true, watchSource: ' Bank ', watchPoints: '10', watchRequestedAt: '2026-12-03', goalPoints: '7', credentialMode: 'SERVER_VAULT' })).toEqual({
      expiresAt: '2027-01-02T00:00:00.000Z',
      balanceWatch: { source: 'Bank', expectedPoints: 10, requestedAt: '2026-12-03T00:00:00.000Z' },
      goalPoints: 7,
    });
    expect(settingsPatch(g, { ...g, watch: true })).toEqual({ balanceWatch: {} });
  });

  it('validates the form', () => {
    const f = formFromAccount(account());
    expect(validateSettings(f, false)).toEqual({});
    expect(validateSettings({ ...f, autoLogin: true }, false).autoLogin).toMatch(/stored/);
    expect(validateSettings({ ...f, autoLogin: true, credentialMode: 'SERVER_VAULT' }, true)).toEqual({});
    expect(validateSettings({ ...f, watch: true, dontUpdate: true }, false).watch).toMatch(/Don't update/);
    expect(validateSettings({ ...f, watchPoints: '0' }, false).watchPoints).toBeTruthy();
    expect(validateSettings({ ...f, goalPoints: 'x' }, false).goalPoints).toBeTruthy();
    expect(validateSettings({ ...f, accountNumber: '1' }, false).accountNumber).toBeTruthy();
  });

  it("toggles follow the server's rules", () => {
    const f = { ...formFromAccount(account()), autoLogin: true, watch: true };
    expect(applyToggle(f, 'dontUpdate', true)).toMatchObject({ dontUpdate: true, backgroundUpdating: false, watch: false, autoLogin: false });
    expect(applyToggle({ ...f, dontUpdate: true }, 'backgroundUpdating', true)).toMatchObject({ dontUpdate: false, backgroundUpdating: true });
    expect(applyToggle({ ...f, dontUpdate: true }, 'watch', true).dontUpdate).toBe(false);
    expect(applyToggle(f, 'doNotExpire', true)).toMatchObject({ doNotExpire: true, expiresAt: '' });
    expect(applyToggle(f, 'archived', false).archived).toBe(false);
  });

  it('says how the account stays up to date', () => {
    const base = { syncModes: ['server', 'extension'], credentialMode: 'SERVER_VAULT' as const, dontUpdate: false, archived: false, backgroundUpdating: true };
    expect(liveSyncText(base)).toEqual({ tone: 'green', text: 'Live sync: PointWise Sync, Extension can update this program. Using: stored sign-in + e-mail.' });
    expect(liveSyncText({ ...base, emailUpdates: false }).text).toMatch(/Using: stored sign-in\.$/);
    expect(liveSyncText({ ...base, archived: true }).tone).toBe('slate');
    expect(liveSyncText({ ...base, dontUpdate: true }).text).toMatch(/never refreshes/);
    expect(liveSyncText({ ...base, backgroundUpdating: false }).text).toMatch(/Background updating is off/);
    expect(liveSyncText({ ...base, syncModes: ['ai'] }).text).toMatch(/ai/);
    expect(liveSyncText({ ...base, syncModes: [], credentialMode: 'MANUAL', emailUpdates: false }).text).toBe('This program has no automatic update yet. Using: by hand.');
    expect(liveSyncText({ ...base, syncModes: [], credentialMode: 'MANUAL' }).text).toBe('This program has no automatic update yet. Using: e-mail.');
    // an old "Program e-mails" account reads as no live source with e-mails on
    expect(liveSyncText({ ...base, syncModes: [], credentialMode: 'EMAIL' }).text).toMatch(/Using: e-mail\.$/);
  });

  it('masks and cleans', () => {
    expect(last4('123456789')).toBe('••••6789');
    expect(last4(null)).toBe('');
    expect(cleanName('IHG Hotels &amp; Resorts')).toBe('IHG Hotels & Resorts');
  });
});

describe('Add a program dialog', () => {
  it('shows the popular grid and categories, searches, and adds the chosen program for a member', async () => {
    stub((u, init) => {
      if (u.includes('/loyalty/catalog') && u.includes('q=rail')) return ok(catalog([entry({})], []));
      if (u.includes('/loyalty/catalog') && u.includes('category=Dining')) return ok(catalog([entry({ code: 'AW_CAFE', name: 'Test Cafe (Stars)', category: 'Dining', domains: [], syncModes: [] })]));
      if (u.includes('/loyalty/catalog')) return ok(catalog([], [entry({})]));
      if (u.endsWith('/household/members')) return ok(members);
      if (u.endsWith('/loyalty/accounts') && init?.method === 'POST') return ok({ id: 'new1' }, 201);
      return null;
    });
    const onClose = vi.fn();
    wrap(<AddProgramDialog onClose={onClose} />);
    const grid = await screen.findByTestId('catalog-popular');
    expect(within(grid).getByText('Test Rail')).toBeTruthy();
    expect(screen.getByText('Point and mile values are calculated and managed by AwardWallet.')).toBeTruthy();
    const cats = screen.getByTestId('catalog-categories');
    expect(within(cats).getByText('Trains · 1')).toBeTruthy();
    expect(within(cats).queryByText(/Parking/)).toBeNull();
    fireEvent.click(within(cats).getByText('Dining · 1'));
    await screen.findByText('Test Cafe (Stars)');
    fireEvent.click(within(cats).getByText(/^All/));
    fireEvent.change(screen.getByTestId('catalog-search'), { target: { value: 'rail' } });
    const results = await screen.findByTestId('catalog-results');
    expect(within(results).getByText('Trains · testrail.example · PointWise Sync, Extension')).toBeTruthy();
    expect(within(results).getByText('1.75¢')).toBeTruthy();
    fireEvent.click(within(results).getByTestId('catalog-result'));
    const form = await screen.findByTestId('add-account-form');
    await waitFor(() => expect((form.querySelector('#owner') as HTMLSelectElement).value).toBe('m1'));
    fireEvent.change(form.querySelector('#owner') as HTMLSelectElement, { target: { value: 'm2' } });
    fireEvent.change(form.querySelector('#add-balance') as HTMLInputElement, { target: { value: '1200' } });
    fireEvent.change(form.querySelector('#add-number') as HTMLInputElement, { target: { value: 'R-123456' } });
    fireEvent.click(screen.getByTestId('store-signin'));
    expect((screen.getByTestId('add-account-save') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(form.querySelector('#add-login') as HTMLInputElement, { target: { value: 'R123456' } });
    fireEvent.change(form.querySelector('#add-password') as HTMLInputElement, { target: { value: 'pw' } });
    fireEvent.click(screen.getByTestId('add-account-save'));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/loyalty/accounts/new1/edit'));
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ profileId: 'm2', balance: 1200, accountNumber: 'R-123456', programCode: 'AW_RAIL' });
    expect(calls.find((c) => c.method === 'PUT')).toMatchObject({ url: expect.stringContaining('/loyalty/accounts/new1/credential'), body: { login: 'R123456', password: 'pw' } });
    expect(onClose).toHaveBeenCalled();
  });

  it('adds a bank currency, never offers to store a Chase sign-in, and goes back', async () => {
    stub((u, init) => {
      if (u.includes('/loyalty/catalog') && u.includes('q=')) return ok(catalog([entry({ type: 'currency', code: 'CHASE_UR', name: 'Chase Ultimate Rewards', category: 'Credit Cards', domains: [], syncModes: [] })], []));
      if (u.includes('/loyalty/catalog')) return ok(catalog([], []));
      if (u.endsWith('/household/members')) return ok(members);
      if (u.endsWith('/loyalty/accounts') && init?.method === 'POST') return ok({ id: 'c1' }, 201);
      return null;
    });
    wrap(<AddProgramDialog onClose={() => {}} />);
    fireEvent.change(await screen.findByTestId('catalog-search'), { target: { value: 'chase' } });
    fireEvent.click(await screen.findByTestId('catalog-result'));
    await screen.findByTestId('add-account-form');
    expect(screen.queryByTestId('store-signin')).toBeNull();
    expect(screen.getByText(/never stores sign-ins/)).toBeTruthy();
    fireEvent.click(screen.getByText('← Another program'));
    fireEvent.change(await screen.findByTestId('catalog-search'), { target: { value: 'chase' } });
    fireEvent.click(await screen.findByTestId('catalog-result'));
    await waitFor(() => expect((screen.getByTestId('add-account-form').querySelector('#owner') as HTMLSelectElement).value).toBe('m1'));
    fireEvent.click(screen.getByTestId('add-account-save'));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/loyalty/accounts/c1/edit'));
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ profileId: 'm1', balance: 0, currencyCode: 'CHASE_UR' });
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('tracks a program by hand, points to vouchers, says when nothing matches, and closes on Escape', async () => {
    stub((u, init) => {
      if (u.includes('/loyalty/catalog')) return ok(catalog([], []));
      if (u.endsWith('/household/members')) return ok(members);
      if (u.endsWith('/loyalty/accounts') && init?.method === 'POST') return ok({ id: 'x' }, 201);
      return null;
    });
    const onClose = vi.fn();
    wrap(<AddProgramDialog onClose={onClose} />);
    fireEvent.change(await screen.findByTestId('catalog-search'), { target: { value: 'zzz' } });
    expect(await screen.findByText(/Nothing matches/)).toBeTruthy();
    fireEvent.click(screen.getByTestId('add-tab-documents'));
    expect(screen.getByTestId('add-documents').textContent).toMatch(/certificates/);
    fireEvent.click(screen.getByTestId('add-tab-manual'));
    const form = screen.getByTestId('manual-form');
    await waitFor(() => expect((form.querySelector('#owner') as HTMLSelectElement).value).toBe('m1'));
    fireEvent.change(form.querySelector('#manual-name') as HTMLInputElement, { target: { value: 'Corner Cafe' } });
    fireEvent.change(form.querySelector('#manual-kind') as HTMLSelectElement, { target: { value: 'DINING' } });
    fireEvent.change(form.querySelector('#manual-balance') as HTMLInputElement, { target: { value: '50' } });
    fireEvent.click(screen.getByTestId('manual-save'));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ profileId: 'm1', customName: 'Corner Cafe', customKind: 'DINING', balance: 50 });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByLabelText('Close'));
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});

describe('Account edit form', () => {
  it('shows the live sync banner, cascades Don’t update, discards, and saves only the changes', async () => {
    stub((u, init) => {
      if (u.endsWith('/loyalty/accounts') && !init?.method) return ok([account()]);
      if (u.endsWith('/loyalty/accounts/a1/credential')) return ok({ stored: false, loginMasked: null, hasLogin2: false, hasLogin3: false, updatedAt: null, lastUsedAt: null, blocked: false });
      if (u.endsWith('/household/members')) return ok(members);
      if (u.endsWith('/loyalty/accounts/a1') && init?.method === 'PATCH') return ok({});
      return null;
    });
    wrap(<AccountEditForm id="a1" />);
    const banner = await screen.findByTestId('live-sync-banner');
    expect(banner.textContent).toBe('Live sync: PointWise Sync, Extension can update this program. Using: extension + e-mail.');
    expect(screen.getByText('12,000 points · ••••6789')).toBeTruthy();
    const save = screen.getByTestId('edit-save') as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect((screen.getByTestId('toggle-autoLogin') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('toggle-watch'));
    expect(screen.getByTestId('watch-fields')).toBeTruthy();
    fireEvent.click(screen.getByTestId('toggle-dontUpdate'));
    expect(screen.getByTestId('toggle-watch').getAttribute('aria-checked')).toBe('false');
    expect(screen.getByTestId('toggle-backgroundUpdating').getAttribute('aria-checked')).toBe('false');
    expect(banner.textContent).toMatch(/never refreshes/);
    fireEvent.click(screen.getByTestId('edit-discard'));
    expect(screen.getByTestId('toggle-dontUpdate').getAttribute('aria-checked')).toBe('false');
    await waitFor(() => expect((screen.getByLabelText('Account owner') as HTMLSelectElement).options.length).toBe(2));
    fireEvent.change(screen.getByLabelText('Account owner'), { target: { value: 'm2' } });
    fireEvent.click(screen.getByTestId('dont-expire'));
    expect((screen.getByLabelText('Expiration date') as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('toggle-archived'));
    // the live source and program e-mails are separate: none + e-mails off is "by hand"
    expect((screen.getByTestId('email-updates') as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByTestId('live-MANUAL'));
    fireEvent.click(screen.getByLabelText(/Program e-mails/));
    // typing a balance is always there
    expect(screen.getByTestId('quick-balance')).toBeTruthy();
    fireEvent.click(save);
    await waitFor(() => expect(push).toHaveBeenCalledWith('/loyalty?tab=programs'));
    expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ profileId: 'm2', expiresAt: null, doNotExpire: true, archived: true, credentialMode: 'MANUAL', emailUpdates: false });
  });

  it('stores a sign-in, shows it masked, reveals it after the PointWise password, and removes it', async () => {
    let stored = false;
    stub((u, init) => {
      if (u.endsWith('/loyalty/accounts') && !init?.method) return ok([account({ credentialStored: stored, credentialMode: stored ? 'SERVER_VAULT' : 'EXTENSION', loginMasked: stored ? '•••3456' : null })]);
      if (u.endsWith('/loyalty/accounts/a1/credential') && init?.method === 'PUT') {
        stored = true;
        return ok({ stored: true });
      }
      if (u.endsWith('/loyalty/accounts/a1/credential') && init?.method === 'DELETE') {
        stored = false;
        return ok(undefined, 204);
      }
      if (u.endsWith('/loyalty/accounts/a1/credential')) return ok({ stored, loginMasked: stored ? '•••3456' : null, hasLogin2: false, hasLogin3: false, updatedAt: null, lastUsedAt: null, blocked: false });
      if (u.endsWith('/credential/reveal')) {
        const body = JSON.parse(String(init?.body));
        return body.password === 'right' ? ok({ login: 'R123456', login2: 'Smith', password: 'pw' }) : ok({ message: 'That is not your PointWise password' }, 403);
      }
      if (u.endsWith('/household/members')) return ok(members);
      return null;
    });
    wrap(<AccountEditForm id="a1" />);
    const box = await screen.findByTestId('stored-signin');
    fireEvent.change(within(box).getByLabelText('Sign-in'), { target: { value: 'R123456' } });
    fireEvent.change(within(box).getByLabelText('Second field (optional)'), { target: { value: 'Smith' } });
    fireEvent.change(within(box).getByLabelText('Password'), { target: { value: 'pw' } });
    fireEvent.click(within(box).getByTestId('save-signin'));
    await screen.findByText('•••3456');
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ login: 'R123456', password: 'pw', login2: 'Smith' });
    expect((screen.getByTestId('toggle-autoLogin') as HTMLButtonElement).disabled).toBe(false);
    const pw = screen.getByLabelText('Your PointWise password, to show it');
    fireEvent.change(pw, { target: { value: 'wrong' } });
    fireEvent.click(screen.getByTestId('reveal'));
    await screen.findByText(/not your PointWise password/);
    fireEvent.change(screen.getByLabelText('Your PointWise password, to show it'), { target: { value: 'right' } });
    fireEvent.click(screen.getByTestId('reveal'));
    const shown = await screen.findByTestId('revealed');
    expect(shown.textContent).toContain('R123456');
    expect(shown.textContent).toContain('Smith');
    fireEvent.click(within(shown).getByText('Hide'));
    expect(screen.queryByTestId('revealed')).toBeNull();
    fireEvent.click(screen.getByText('Replace'));
    fireEvent.click(screen.getByText('Cancel'));
    fireEvent.click(screen.getByTestId('remove-signin'));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE')).toBe(true));
  });

  it('says when the account is gone, and when a program never stores sign-ins', async () => {
    stub((u) => {
      if (u.endsWith('/loyalty/accounts')) return ok([account({ id: 'b1' })]);
      if (u.endsWith('/credential')) return ok({ stored: false, blocked: true });
      if (u.endsWith('/household/members')) return ok(members);
      return null;
    });
    const { unmount } = wrap(<AccountEditForm id="missing" />);
    expect(await screen.findByText('Account Not Found')).toBeTruthy();
    unmount();
    wrap(<AccountEditForm id="b1" />);
    expect(await screen.findByText(/never stores sign-ins/)).toBeTruthy();
  });
});
