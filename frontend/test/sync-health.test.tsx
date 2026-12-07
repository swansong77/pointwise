import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SyncHealth, byMember, type SyncStatusResponse } from '../src/components/sync-health';
import { AutoCapture } from '../src/components/auto-capture';

vi.mock('next-auth/react', () => ({ useSession: () => ({ status: 'authenticated', data: { accessToken: 't', user: { role: 'USER' } } }) }));
vi.mock('next/link', () => ({ default: ({ href, children, ...r }: { href: string; children: ReactNode }) => <a href={href} {...r}>{children}</a> }));

const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const wrap = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
const calls: Array<{ url: string; method?: string; body?: string }> = [];
const ALEX = '11111111-1111-4111-8111-111111111111';
const RILEY = '22222222-2222-4222-8222-222222222222';

const row = (over: Partial<SyncStatusResponse['targets'][number]>): SyncStatusResponse['targets'][number] => ({
  id: 'x',
  kind: 'LOYALTY_ACCOUNT',
  label: 'Fixture Rewards · Alex',
  code: 'FIX',
  profileId: ALEX,
  status: 'OK',
  channel: 'MAILBOX',
  automatic: true,
  lastSyncedAt: '2026-12-01T00:00:00Z',
  lastSource: 'EMAIL',
  nextSyncAt: '2026-12-08T00:00:00Z',
  action: null,
  attempts: 0,
  lastError: null,
  ...over,
});
const STATUS: SyncStatusResponse = {
  generatedAt: '2026-12-06T00:00:00Z',
  summary: { total: 3, ok: 1, due: 0, queued: 0, needsYou: 1, conflicts: 0, failed: 1 },
  members: [
    { id: ALEX, name: 'Alex' },
    { id: RILEY, name: 'Riley' },
  ],
  targets: [
    row({ id: 'f1', status: 'FAILED', label: 'Fixture Hotel · Alex', action: { kind: 'OPEN_PAGE', text: '5 automatic refreshes brought no new data.', url: null }, attempts: 5 }),
    row({ id: 'ok1' }),
    row({ id: '33333333-3333-4333-8333-333333333333', kind: 'CARD_CREDITS', label: 'Gold …4321 credits · Riley', code: 'AMEX', profileId: RILEY, status: 'NEEDS_USER', channel: 'EXTENSION', automatic: false, lastSyncedAt: null, lastSource: null, action: { kind: 'OPEN_PAGE', text: 'Open the American Express benefits page and click Read credits.', url: 'https://global.americanexpress.com/card-benefits/view-all' } }),
  ],
};

function stub(handler: (u: string, init?: RequestInit) => Response | null) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      calls.push({ url: u, method: init?.method, body: init?.body as string | undefined });
      return handler(u, init) ?? ok({});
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

describe('TC-SYNC-UI: Refresh health', () => {
  it('groups targets by member with status, source, channel and the action', async () => {
    stub((u) => (u.endsWith('/sync-status') ? ok(STATUS) : null));
    wrap(<SyncHealth />);
    const rows = await screen.findAllByTestId('sync-row');
    expect(rows).toHaveLength(3);
    expect(byMember(STATUS).map((g) => g.name)).toEqual(['Alex', 'Riley']);
    expect(within(rows[0]).getByText('Failed')).toBeTruthy();
    expect(within(rows[1]).getByText(/Updated .* from e-mail · Mailbox \(automatic\)/)).toBeTruthy();
    const riley = within(screen.getByRole('region', { name: 'Riley' }));
    expect(riley.getByText('Needs you')).toBeTruthy();
    expect(riley.getByRole('link', { name: 'Open' }).getAttribute('href')).toContain('americanexpress.com');
  });

  it('Retry clears the backoff of a failed target', async () => {
    stub((u) => (u.endsWith('/sync-status') ? ok(STATUS) : u.endsWith('/retry') ? ok({ dispatched: true, action: null }) : null));
    wrap(<SyncHealth />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry Fixture Hotel · Alex' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST' && c.url.endsWith('/sync-status/f1/retry'))).toBeTruthy());
  });

  it('Refresh stale accounts: connected channels on the server, the rest in the browser extension for that member', async () => {
    stub((u) =>
      u.endsWith('/sync-status')
        ? ok(STATUS)
        : u.endsWith('/sync-status/refresh-stale')
          ? ok({ dispatched: 2, extension: [{ id: STATUS.targets[2].id, kind: 'CARD_CREDITS', label: STATUS.targets[2].label, profileId: RILEY }] })
          : null,
    );
    // a fake Cards extension relay on this page
    const seen: unknown[] = [];
    const relay = (e: MessageEvent) => {
      const d = e.data as { source?: string; type?: string; requestId?: string; to?: string; memberId?: string; targetIds?: string[] };
      if (d?.source !== 'pointwise-app') return;
      seen.push(d);
      const reply = d.type === 'hello' ? { type: 'hello', extension: 'cards', version: '0.3.0', memberId: RILEY, capabilities: ['refresh-stale'] } : { type: 'refresh-stale', extension: 'cards', started: ['Gold …4321 credits · Riley'], skipped: [] };
      // as the relay's window.postMessage arrives in a browser: from this window and origin (jsdom leaves source empty)
      setTimeout(() => window.dispatchEvent(new MessageEvent('message', { data: { ...reply, requestId: d.requestId, source: 'pointwise-extension' }, origin: window.location.origin, source: window })), 0);
    };
    window.addEventListener('message', relay);
    try {
      wrap(<SyncHealth />);
      await screen.findAllByTestId('sync-row');
      fireEvent.click(screen.getByTestId('refresh-stale'));
      const result = await screen.findByTestId('refresh-stale-result', {}, { timeout: 4000 });
      await waitFor(() => expect(result.textContent).toContain('Refreshing in your browser for Riley'));
      expect(result.textContent).toContain('2 sent to your mailbox');
      const req = seen.find((m) => (m as { type: string }).type === 'refresh-stale') as { to: string; memberId: string; targetIds: string[] };
      expect(req).toMatchObject({ to: 'cards', memberId: RILEY, targetIds: [STATUS.targets[2].id] });
    } finally {
      window.removeEventListener('message', relay);
    }
  });

  it('without the extension it says what to install', async () => {
    stub((u) =>
      u.endsWith('/sync-status')
        ? ok(STATUS)
        : u.endsWith('/sync-status/refresh-stale')
          ? ok({ dispatched: 0, extension: [{ id: 'abc', kind: 'LOYALTY_ACCOUNT', label: 'Fixture Air · Alex', profileId: ALEX }] })
          : null,
    );
    wrap(<SyncHealth />);
    await screen.findAllByTestId('sync-row');
    fireEvent.click(screen.getByTestId('refresh-stale'));
    const result = await screen.findByTestId('refresh-stale-result', {}, { timeout: 4000 });
    expect(result.textContent).toContain('need the PointWise loyalty extension');
  });
});

describe('TC-MAILMEMBER-UI: whose e-mail?', () => {
  it('lists loyalty e-mails waiting for a member and applies the one chosen', async () => {
    const capture = {
      inbox: { configured: true, address: 'u-x@in.example.test', enabled: true, received: 1, lastReceivedAt: null, gmailFilter: '', confirmation: null },
      cards: [],
      automated: 0,
      needsCard: [],
      needsMember: [{ id: 'm1', receivedAt: '2026-12-05T00:00:00Z', fromDomain: 'e.marriott.com', subject: 'Your Bonvoy points', note: null, program: 'MAR_BONVOY' }],
      members: [
        { id: ALEX, name: 'Alex' },
        { id: RILEY, name: 'Riley' },
      ],
      recent: [],
    };
    stub((u) => (u.endsWith('/capture/status') ? ok(capture) : u.endsWith('/capture/items/m1/member') ? ok({ status: 'PROCESSED' }) : null));
    wrap(<AutoCapture />);
    const box = await screen.findByTestId('needs-member');
    fireEvent.change(within(box).getByLabelText('Household member for Your Bonvoy points'), { target: { value: RILEY } });
    fireEvent.click(within(box).getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST' && c.url.endsWith('/capture/items/m1/member'))?.body).toBe(JSON.stringify({ profileId: RILEY })));
  });
});
