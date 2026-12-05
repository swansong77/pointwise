import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CertificatesHubPage from '../src/app/(app)/certificates/page';
import { categoryNote } from '../src/lib/loyalty-tracker';

vi.mock('next-auth/react', () => ({ useSession: () => ({ status: 'authenticated', data: { accessToken: 't', user: { role: 'USER' } } }) }));

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// what GET /loyalty/certificates/summary sends for the household in the report: 8 free nights (6 estimated, 2 with no
// value yet) and 4 lounge passes; $1,000 of travel credits beside them. Synthetic.
const SUMMARY = {
  count: 12,
  valueCents: 153_500,
  estimatedCents: 153_500,
  unvaluedCount: 6,
  programs: 4,
  byCategory: [
    { category: 'FREE_NIGHT', count: 8, valueCents: 153_500, estimatedCents: 153_500, unvaluedCount: 2 },
    { category: 'OTHER', count: 4, valueCents: 0, estimatedCents: 0, unvaluedCount: 4 },
  ],
  byMember: [],
  travelCredits: { count: 7, valueCents: 100_000 },
};

describe('Certificates hub', () => {
  it('shows the Overview’s numbers: 12 certificates, $1,535.00 estimated, travel credits apart', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => (String(url).endsWith('/loyalty/certificates/summary') ? ok(SUMMARY) : ok([]))),
    );
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <CertificatesHubPage />
      </QueryClientProvider>,
    );
    const stats = await screen.findByTestId('hub-stats');
    expect(stats.textContent).toContain('Free nights8$1,535.00 estimated · 2 with no value yet');
    expect(stats.textContent).toContain('Companion0none');
    expect(stats.textContent).toContain('Upgrades0none');
    expect(within(stats).getByText('$1,535.00')).toBeTruthy();
    expect(stats.textContent).toContain('12 certificates, 6 with no value yet · $1,535.00 estimated');
    expect(stats.textContent).not.toContain('Potential value');
    const note = screen.getByTestId('cert-reconcile').textContent;
    expect(note).toContain('including 4 other awards');
    expect(note).toContain('Travel credits (7, $1,000.00) are cash');
  });
});

describe('categoryNote', () => {
  it('says what a category is worth and what has no value yet', () => {
    expect(categoryNote(undefined)).toBe('none');
    expect(categoryNote({ count: 4, valueCents: 0, estimatedCents: 0, unvaluedCount: 4 })).toBe('no value yet');
    expect(categoryNote({ count: 2, valueCents: 20_000, estimatedCents: 0, unvaluedCount: 0 })).toBe('$200.00');
    expect(categoryNote({ count: 3, valueCents: 55_000, estimatedCents: 25_000, unvaluedCount: 1 })).toBe('$550.00 ($250.00 estimated) · 1 with no value yet');
  });
});
