import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EmailConfirmation, confirmationMessage } from '../src/components/email-confirmation';
import { SignupForm } from '../src/app/signup/signup-form';
import VerifyEmailPage from '../src/app/verify-email/page';
import { oauthErrorText } from '../src/app/login/login-form';

let search = new URLSearchParams();
vi.mock('next-auth/react', () => ({
  useSession: () => ({ status: 'authenticated', data: { accessToken: 't', user: { role: 'USER' } } }),
  signIn: vi.fn(async () => ({ error: null })),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), useSearchParams: () => search }));

const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const wrap = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
const calls: Array<{ url: string; method?: string; body?: string }> = [];
function stub(handler: (u: string) => Response) {
  calls.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method, body: init?.body as string | undefined });
      return handler(String(url));
    }),
  );
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  search = new URLSearchParams();
});

describe('email confirmation in Settings', () => {
  it('a confirmed address shows only a badge', () => {
    stub(() => ok({}));
    wrap(<EmailConfirmation email="a@b.test" confirmed invalidate={[]} />);
    expect(screen.getByTestId('email-status').textContent).toContain('Confirmed');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('an unconfirmed address can ask for a link and is told where it went', async () => {
    stub(() => ok({ status: 'SENT' }));
    wrap(<EmailConfirmation email="a@b.test" confirmed={false} invalidate={[]} />);
    expect(screen.getByText('Not confirmed')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send confirmation email' }));
    expect(await screen.findByRole('status')).toHaveTextContent('We sent a link to a@b.test');
    expect(calls[0]).toMatchObject({ method: 'POST' });
    expect(calls[0].url).toContain('/me/email/confirm');
  });

  it('a server without mail says to ask the administrator', () => {
    expect(confirmationMessage('MAIL_OFF', 'a@b.test')).toContain('Ask the administrator');
    expect(confirmationMessage('ALREADY_CONFIRMED', 'a@b.test')).toContain('already confirmed');
  });
});

describe('closed sign-up', () => {
  it('shows a notice and no form', () => {
    stub(() => ok({}));
    render(<SignupForm open={false} />);
    expect(screen.getByTestId('signup-closed').textContent).toContain('Ask the administrator');
    expect(screen.queryByTestId('signup-submit')).toBeNull();
  });
  it('an open server keeps the form', () => {
    stub(() => ok({}));
    render(<SignupForm open />);
    expect(screen.getByTestId('signup-submit')).toBeTruthy();
  });
});

describe('Google/Apple refusals on the sign-in page', () => {
  it('explains an unconfirmed address and a closed sign-up; anything else stays generic', () => {
    expect(oauthErrorText('EmailNotConfirmed')).toContain('confirm your email in Settings');
    expect(oauthErrorText('SignupClosed')).toContain('Sign-up is closed');
    expect(oauthErrorText('OAuthSignin')).toBe('Sign-in failed. Please try again.');
    expect(oauthErrorText(null)).toBeNull();
  });
});

describe('the confirmation link page', () => {
  it('waits for a click (mail scanners cannot use the link up), then confirms', async () => {
    search = new URLSearchParams('token=' + 'a'.repeat(43));
    stub(() => ok({ email: 'a@b.test' }));
    render(<VerifyEmailPage />);
    expect(calls).toHaveLength(0);
    fireEvent.click(screen.getByTestId('confirm-email'));
    expect(await screen.findByTestId('email-confirmed')).toHaveTextContent('a@b.test is confirmed');
    expect(JSON.parse(calls[0].body!)).toEqual({ token: 'a'.repeat(43) });
  });
  it('an expired link shows why', async () => {
    search = new URLSearchParams('token=' + 'a'.repeat(43));
    stub(() => ok({ statusCode: 400, message: 'This confirmation link is not valid or has expired. Send a new one from Settings.' }, 400));
    render(<VerifyEmailPage />);
    fireEvent.click(screen.getByTestId('confirm-email'));
    expect(await screen.findByRole('alert')).toHaveTextContent('not valid or has expired');
  });
  it('a cut-off link is caught without calling the server', () => {
    search = new URLSearchParams('token=abc');
    stub(() => ok({}));
    render(<VerifyEmailPage />);
    expect(screen.getByRole('alert')).toHaveTextContent('incomplete');
    expect(calls).toHaveLength(0);
  });
});
