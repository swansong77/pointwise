import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BenefitSyncPanel, linkState, LoyaltySyncPanel } from '../src/components/sync-service-panel';

vi.mock('next-auth/react', () => ({ useSession: () => ({ status: 'authenticated', data: { accessToken: 't', user: { role: 'USER' } } }) }));

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
const wrap = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
const calls: Array<{ url: string; method?: string; body?: unknown }> = [];
function stub(status: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const u = String(url);
      if (u.endsWith('/integrations/loyaltysync') && !init?.method) return ok(status);
      if (u.endsWith('/loyalty/accounts'))
        return ok([
          { id: 'acc-1', programName: 'Hilton Honors', programCode: 'HH_HONORS', member: 'Alex', profileId: 'p1' },
          { id: 'acc-2', programName: 'Marriott Bonvoy', programCode: 'MAR_BONVOY', member: 'Sam', profileId: 'p2', nickname: 'Work' },
        ]);
      if (u.endsWith('/household/members')) return ok(MEMBERS);
      if (u.endsWith('/integrations/loyaltysync/links')) return ok({ connectUrl: 'http://ls.test/connect/abc' });
      if (u.endsWith('/sync')) return ok({ status: 'SKIPPED', decision: 'last sync 0.5 h ago (minimum 12 h)' });
      return ok({});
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

const MEMBERS = [
  { id: 'p1', nickname: 'Alex', isPrimary: true },
  { id: 'p2', nickname: 'Sam' },
];

const ON = {
  enabled: true,
  connectors: [
    { provider: 'MOCK_HOTEL_API', tier: 'API', name: 'Mock Hotel' },
    { provider: 'GMAIL', tier: 'EMAIL', name: 'Gmail' },
  ],
  links: [
    { id: 'l1', provider: 'MOCK_HOTEL_API', tier: 'API', status: 'ACTIVE', notice: null, actionUrl: null, loyaltyAccountId: 'acc-1', lastEventAt: '2026-11-28T00:00:00Z' },
    { id: 'l2', provider: 'MOCK_AIRLINE_WEB', tier: 'AGENT', status: 'NEEDS_ATTENTION', notice: 'Enter the verification code the program sent you', actionUrl: 'http://ls.test/approve/x', loyaltyAccountId: null, lastEventAt: null },
    { id: 'l3', provider: 'X', tier: 'AGENT', status: 'DISABLED', notice: null, actionUrl: null, loyaltyAccountId: null, lastEventAt: null },
  ],
};

describe('LoyaltySync panel', () => {
  it('explains that it is off and where balances come from instead', async () => {
    stub({ enabled: false, connectors: [], links: [] });
    wrap(<LoyaltySyncPanel />);
    expect(await screen.findByTestId('loyaltysync-off')).toHaveTextContent('never signs in to a bank or a loyalty program');
  });

  it('lists connections with their state and the action the member must take', async () => {
    stub(ON);
    wrap(<LoyaltySyncPanel />);
    const rows = await screen.findAllByTestId('loyaltysync-link');
    expect(rows).toHaveLength(3);
    await waitFor(() => expect(rows[0]).toHaveTextContent('Hilton Honors · Alex'));
    expect(rows[0]).toHaveTextContent('Syncing');
    expect(rows[1]).toHaveTextContent('Needs you');
    expect(rows[1]).toHaveTextContent('Enter the verification code');
    expect(screen.getByRole('link', { name: 'Act on it' })).toHaveAttribute('href', 'http://ls.test/approve/x');
    expect(rows[2]).toHaveTextContent('Off after repeated failures');
    expect(rows[2].querySelector('button')).toHaveTextContent('Resume');
    fireEvent.click(rows[0].querySelector('button')!);
    expect(await screen.findByTestId('loyaltysync-sync-result')).toHaveTextContent('Not now: last sync 0.5 h ago (minimum 12 h).');
    // the member may override the gap, after confirming; declining sends nothing
    const confirm = vi.fn(() => false);
    vi.stubGlobal('confirm', confirm);
    fireEvent.click(screen.getByRole('button', { name: 'Sync anyway' }));
    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/not now, last sync 0\.5 h ago \(minimum 12 h\)[\s\S]*flags or locks the account/));
    expect(calls.filter((c) => c.url.endsWith('/sync'))).toHaveLength(1);
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'Sync anyway' }));
    await waitFor(() => expect(calls.filter((c) => c.url.endsWith('/sync'))).toHaveLength(2));
    expect(calls.filter((c) => c.url.endsWith('/sync'))[1]).toMatchObject({ method: 'POST', url: expect.stringMatching(/\/links\/l1\/sync$/), body: { override: true } });
    expect(calls.filter((c) => c.url.endsWith('/sync'))[0].body).toBeUndefined();
  });

  it('connects an account through LoyaltySync’s own page; a mailbox needs no account', async () => {
    stub(ON);
    const open = vi.fn();
    vi.stubGlobal('open', open);
    wrap(<LoyaltySyncPanel />);
    fireEvent.change(await screen.findByLabelText('Connection'), { target: { value: 'MOCK_HOTEL_API:API' } });
    // the household is listed, the owner first; only the chosen member's accounts are offered
    await waitFor(() => expect(screen.getByRole('option', { name: 'Alex (you)' })).toBeInTheDocument());
    expect(screen.getByRole('option', { name: 'Sam' })).toBeInTheDocument();
    expect(screen.getByLabelText('Household member')).toHaveValue('p1');
    expect(screen.getByRole('option', { name: 'Hilton Honors' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Marriott Bonvoy · Work' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Household member'), { target: { value: 'p2' } });
    expect(screen.getByRole('option', { name: 'Marriott Bonvoy · Work' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Hilton Honors' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Household member'), { target: { value: 'p1' } });
    fireEvent.change(screen.getByLabelText('Keeps this account up to date'), { target: { value: 'acc-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue to LoyaltySync' }));
    expect(await screen.findByTestId('loyaltysync-opened')).toBeInTheDocument();
    expect(open).toHaveBeenCalledWith('http://ls.test/connect/abc', '_blank', 'noopener');
    expect(calls.find((c) => c.method === 'POST' && c.url.endsWith('/links'))!.body).toEqual({ provider: 'MOCK_HOTEL_API', tier: 'API', profileId: 'p1', loyaltyAccountId: 'acc-1' });
    fireEvent.change(screen.getByLabelText('Connection'), { target: { value: 'GMAIL:EMAIL' } });
    expect(screen.queryByLabelText('Keeps this account up to date')).not.toBeInTheDocument();
  });
});

describe('BenefitSync panel', () => {
  it('connects an issuer without choosing an account, shows the add permission, and sends wallet cards', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url: String(url), method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        const u = String(url);
        if (u.endsWith('/integrations/benefitsync') && !init?.method) return ok({ enabled: true, connectors: [{ provider: 'MOCK_ISSUER_WEB', tier: 'AGENT', name: 'Mock Bank (demo)', actions: ['ADD_OFFER'] }], links: [{ id: 'b1', provider: 'MOCK_ISSUER_WEB', tier: 'AGENT', status: 'ACTIVE', notice: null, actionUrl: null, offerAccountId: 'oa1', permissions: ['ADD_OFFERS'], lastEventAt: null }] });
        if (u.endsWith('/integrations/benefitsync/links')) return ok({ connectUrl: 'http://bs.test/connect/x' });
        if (u.endsWith('/cards/sync')) return ok({ pushed: 2 });
        if (u.endsWith('/household/members')) return ok(MEMBERS);
        return ok([]);
      }),
    );
    vi.stubGlobal('open', vi.fn());
    wrap(<BenefitSyncPanel />);
    const row = await screen.findByTestId('benefitsync-link');
    expect(row).toHaveTextContent('Mock Bank (demo)');
    expect(row).toHaveTextContent('adds offers you approve');
    fireEvent.change(screen.getByLabelText('Connection'), { target: { value: 'MOCK_ISSUER_WEB:AGENT' } });
    expect(screen.queryByLabelText('Keeps this account up to date')).not.toBeInTheDocument();
    // BenefitSync also asks whose issuer login this is
    await waitFor(() => expect(screen.getByRole('option', { name: 'Sam' })).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText('Household member'), { target: { value: 'p2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue to BenefitSync' }));
    await screen.findByTestId('benefitsync-opened');
    expect(calls.find((c) => c.method === 'POST' && c.url.endsWith('/benefitsync/links'))!.body).toEqual({ provider: 'MOCK_ISSUER_WEB', tier: 'AGENT', profileId: 'p2' });
    fireEvent.click(screen.getByRole('button', { name: 'Send my wallet cards' }));
    await waitFor(() => expect(screen.getByTestId('benefitsync-cards')).toHaveTextContent('2 card(s) sent'));
  });
});

describe('link state', () => {
  const link = (o: Record<string, unknown> = {}) => ({ id: 'l', provider: 'HH_HONORS', tier: 'AGENT' as const, status: 'ACTIVE', notice: null, actionUrl: null, lastEventAt: null, ...o });
  const health = (o: Record<string, unknown> = {}) => ({ waitingUntil: null, nextRunAt: null, lastSuccessAt: null, failureCount: 0, lastAttempt: null, ...o });

  it('a link backing off after the site refused it is waiting, not syncing (the Hilton case)', () => {
    const st = linkState(
      link({ health: health({ waitingUntil: '2026-12-01T02:26:53Z', failureCount: 1, lastAttempt: { at: '2026-11-30T20:26:53Z', ok: false, signal: 'ACCESS_DENIED', detail: 'ACCESS_DENIED at /my-account/' } }) }),
      'Hilton Honors',
    );
    expect(st).toMatchObject({ label: 'Waiting', tone: 'amber', detail: 'ACCESS_DENIED at /my-account/' });
    expect(st.explain).toMatch(/^Hilton Honors refused the automated sign-in on .+\. Next try after .+\.$/);
  });

  it('a failed last run without a back-off, a link not read yet, a healthy one, and other statuses', () => {
    expect(linkState(link({ health: health({ lastSuccessAt: '2026-11-29T00:00:00Z', lastAttempt: { at: '2026-11-30T00:00:00Z', ok: false, signal: 'UNAVAILABLE', detail: 'UNAVAILABLE: HTTP 503' } }) }), 'Mock').label).toBe('Last sync failed');
    expect(linkState(link({ health: health() }), 'Mock')).toMatchObject({ label: 'Connected, not read yet', tone: 'green' });
    expect(linkState(link({ health: health({ lastSuccessAt: '2026-11-30T00:00:00Z', lastAttempt: { at: '2026-11-30T00:00:00Z', ok: true, signal: null, detail: null } }) }), 'Mock')).toMatchObject({ label: 'Syncing', explain: null });
    // the service could not be asked: the status alone, as before
    expect(linkState(link({ health: null }), 'Mock')).toMatchObject({ label: 'Syncing', explain: null });
    expect(linkState(link({ status: 'REVOKED', health: health() }), 'Mock').label).toBe('Disconnected');
  });
});

describe('programs without a recipe', () => {
  it('lists them with how to record one', async () => {
    stub({ ...ON, recordable: [{ provider: 'AC_AEROPLAN', name: 'Air Canada Aeroplan' }, { provider: 'WYN_REWARDS', name: 'Wyndham Rewards' }] });
    wrap(<LoyaltySyncPanel />);
    const rec = await screen.findByTestId('loyaltysync-recordable');
    expect(rec).toHaveTextContent('2 more programs without a recipe yet');
    expect(rec).toHaveTextContent('Air Canada Aeroplan AC_AEROPLAN');
    expect(rec).toHaveTextContent('bash sync.sh teach <CODE>');
  });
});

describe('link names and overridable refusals', () => {
  it('names whose account each connection is, and offers "sync anyway" when the service says the refusal may be overridden', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url: String(url), method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        const u = String(url);
        if (u.endsWith('/integrations/benefitsync') && !init?.method)
          return ok({
            enabled: true,
            connectors: [{ provider: 'AMEX', tier: 'AGENT', name: 'American Express' }],
            links: [
              { id: 'b1', provider: 'AMEX', tier: 'AGENT', status: 'ACTIVE', notice: null, actionUrl: null, lastEventAt: null, member: 'Alex', username: 'al•••' },
              { id: 'b2', provider: 'AMEX', tier: 'AGENT', status: 'ACTIVE', notice: null, actionUrl: null, lastEventAt: null, member: 'Sam', username: 'sa•••' },
            ],
          });
        if (u.endsWith('/links/b2/sync')) return ok({ status: 'SKIPPED', decision: 'backing off until 2026-12-01T07:44:15.888Z (the site was not available)', overridable: true });
        return ok([]);
      }),
    );
    vi.stubGlobal('confirm', vi.fn(() => true));
    wrap(<BenefitSyncPanel />);
    const rows = await screen.findAllByTestId('benefitsync-link');
    expect(rows[0]).toHaveTextContent('American Express · Alex');
    expect(rows[0]).toHaveTextContent('al•••');
    expect(rows[1]).toHaveTextContent('American Express · Sam');
    fireEvent.click(rows[1].querySelector('button')!);
    fireEvent.click(await screen.findByRole('button', { name: 'Sync anyway' }));
    await waitFor(() => expect(calls.filter((c) => c.url.endsWith('/links/b2/sync')).map((c) => c.body)).toEqual([undefined, { override: true }]));
  });
});
