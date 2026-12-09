import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectionsHub } from '../src/components/connections-hub';

vi.mock('next-auth/react', () => ({ useSession: () => ({ status: 'authenticated', data: { accessToken: 't', user: { role: 'USER' } } }) }));

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
const wrap = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

describe('ConnectionsHub', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const u = String(url);
        if (u.endsWith('/sync-status')) {
          return ok({
            generatedAt: '2026-12-08T12:00:00Z',
            summary: { total: 0, ok: 0, due: 0, queued: 0, needsYou: 0, conflicts: 0, failed: 0 },
            members: [],
            targets: [],
          });
        }
        if (u.endsWith('/integrations/loyaltysync') || u.endsWith('/integrations/benefitsync')) {
          return ok({ enabled: false, links: [], note: 'disabled in test' });
        }
        if (u.endsWith('/mailboxes/providers')) return ok({ google: false, microsoft: false });
        if (u.endsWith('/household')) return ok({ members: [] });
        return ok([]);
      }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('renders unified SyncHealth, extensions, sync services, mailboxes, and import links', async () => {
    wrap(<ConnectionsHub />);
    await waitFor(() => expect(screen.getByTestId('connections-hub')).toBeInTheDocument());
    expect(screen.getByText('Connections & Sync Hub')).toBeInTheDocument();
    expect(screen.getByTestId('mailbox-panel')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Import & Plaid bank links/ })).toHaveAttribute('href', '/import');
    expect(screen.getByRole('link', { name: /Statements & forwarding email/ })).toHaveAttribute('href', '/spending');
    expect(screen.getByRole('link', { name: /Offer automation rules/ })).toHaveAttribute('href', '/offers/automation');
  });
});
