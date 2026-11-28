import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const startRegistration = vi.fn();
const startAuthentication = vi.fn();
vi.mock('@simplewebauthn/browser', () => ({
  startRegistration: (...a: unknown[]) => startRegistration(...a),
  startAuthentication: (...a: unknown[]) => startAuthentication(...a),
}));
const signIn = vi.fn();
vi.mock('next-auth/react', () => ({
  useSession: () => ({ status: 'authenticated', data: { accessToken: 't', user: { role: 'USER' } } }),
  signIn: (...a: unknown[]) => signIn(...a),
}));
const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh: vi.fn() }), useSearchParams: () => new URLSearchParams() }));

import { PasskeySettings } from '../src/components/passkey-settings';
import { LoginForm } from '../src/app/login/login-form';
import { isCancel, passkeysSupported } from '../src/lib/passkey';

const ok = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const wrap = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
const calls: Array<{ url: string; method?: string; body?: string }> = [];
function stub(handler: (u: string, method?: string) => Response) {
  calls.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method, body: init?.body as string | undefined });
      return handler(String(url), init?.method);
    }),
  );
}
const secure = (on: boolean) => {
  vi.stubGlobal('isSecureContext', on);
  vi.stubGlobal('PublicKeyCredential', on ? function PublicKeyCredential() {} : undefined);
};
const cancel = () => Object.assign(new Error('The operation either timed out or was not allowed.'), { name: 'NotAllowedError' });

beforeEach(() => {
  startRegistration.mockReset();
  startAuthentication.mockReset();
  signIn.mockReset();
  push.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('passkey settings', () => {
  it('adds a passkey through the browser and lists it', async () => {
    secure(true);
    let rows: unknown[] = [];
    stub((u, m) => {
      if (u.endsWith('/me/passkeys/options')) return ok({ challengeId: 'c1', options: { challenge: 'abc' } });
      if (u.endsWith('/me/passkeys') && m === 'POST') {
        rows = [{ id: 'p1', name: 'My phone', deviceType: 'multiDevice', backedUp: true, createdAt: '2026-11-28T00:00:00Z', lastUsedAt: null }];
        return ok(rows[0], 201);
      }
      if (u.endsWith('/me/passkeys')) return ok(rows);
      return ok({});
    });
    startRegistration.mockResolvedValue({ id: 'cred', response: {} });
    wrap(<PasskeySettings />);
    expect(await screen.findByText('No passkeys yet.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Name (optional)'), { target: { value: 'My phone' } });
    fireEvent.click(screen.getByTestId('passkey-add'));
    expect(await screen.findByText('My phone')).toBeTruthy();
    expect(startRegistration).toHaveBeenCalledWith({ optionsJSON: { challenge: 'abc' } });
    expect(JSON.parse(calls.find((c) => c.method === 'POST' && c.url.endsWith('/me/passkeys'))!.body!)).toEqual({
      challengeId: 'c1',
      response: { id: 'cred', response: {} },
      name: 'My phone',
    });
    expect(screen.getByText(/Synced · added/)).toBeTruthy();
  });

  it('closing the browser prompt is not an error', async () => {
    secure(true);
    stub((u) => (u.endsWith('/options') ? ok({ challengeId: 'c1', options: {} }) : ok([])));
    startRegistration.mockRejectedValue(cancel());
    wrap(<PasskeySettings />);
    fireEvent.click(await screen.findByTestId('passkey-add'));
    await waitFor(() => expect(startRegistration).toHaveBeenCalled());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('removes only after confirmation, and explains a plain-http address', async () => {
    secure(false);
    stub((_u, m) =>
      m === 'DELETE' ? ok({}, 204) : ok([{ id: 'p1', name: 'Laptop', deviceType: 'singleDevice', backedUp: false, createdAt: '2026-11-28T00:00:00Z', lastUsedAt: null }]),
    );
    wrap(<PasskeySettings />);
    expect(await screen.findByText('Laptop')).toBeTruthy();
    expect(screen.getByTestId('passkey-unsupported')).toHaveTextContent('https');
    expect(screen.queryByTestId('passkey-add')).toBeNull();
    vi.spyOn(window, 'confirm').mockReturnValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: 'Remove passkey Laptop' }));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    vi.spyOn(window, 'confirm').mockReturnValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: 'Remove passkey Laptop' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/me/passkeys/p1'))).toBe(true));
  });
});

describe('passkey sign-in', () => {
  it('signs in with the browser passkey and goes on', async () => {
    secure(true);
    stub(() => ok({ challengeId: 'c9', options: { challenge: 'xyz' } }));
    startAuthentication.mockResolvedValue({ id: 'cred' });
    signIn.mockResolvedValue({ ok: true, error: null });
    render(<LoginForm providers={{ google: false, apple: false }} />);
    fireEvent.click(await screen.findByTestId('passkey-signin'));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/dashboard'));
    expect(signIn).toHaveBeenCalledWith('credentials', { passkeyChallengeId: 'c9', passkeyResponse: JSON.stringify({ id: 'cred' }), redirect: false });
  });

  it('a refused passkey says so; a closed prompt says nothing; no button without passkey support', async () => {
    secure(true);
    stub(() => ok({ challengeId: 'c9', options: {} }));
    startAuthentication.mockResolvedValueOnce({ id: 'cred' }).mockRejectedValueOnce(cancel());
    signIn.mockResolvedValue({ ok: false, error: 'CredentialsSignin' });
    const { unmount } = render(<LoginForm providers={{ google: false, apple: false }} />);
    fireEvent.click(await screen.findByTestId('passkey-signin'));
    expect(await screen.findByRole('alert')).toHaveTextContent('That passkey did not work');
    fireEvent.click(screen.getByTestId('passkey-signin'));
    await waitFor(() => expect(startAuthentication).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    unmount();
    secure(false);
    render(<LoginForm providers={{ google: false, apple: false }} />);
    expect(screen.queryByTestId('passkey-signin')).toBeNull();
  });

  it('knows when passkeys can work', () => {
    secure(true);
    expect(passkeysSupported()).toBe(true);
    secure(false);
    expect(passkeysSupported()).toBe(false);
    expect(isCancel(cancel())).toBe(true);
    expect(isCancel(new Error('x'))).toBe(false);
  });
});
