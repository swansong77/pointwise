'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { signIn } from 'next-auth/react';
import { useEffect, useState, type FormEvent } from 'react';
import { Button, ErrorText, Field, Input } from '@/components/ui';
import { clearOfflineData } from '@/lib/offline';
import { dropStaleShares } from '@/lib/share';
import { isCancel, passkeyAssertion, passkeysSupported } from '@/lib/passkey';

/** Only allow same-origin relative callback paths (prevents open redirects). */
export function safeCallback(raw: string | null): string {
  if (!raw) return '/dashboard';
  try {
    const u = new URL(raw, 'http://local');
    if (u.origin !== 'http://local' && typeof window !== 'undefined' && u.origin !== window.location.origin) return '/dashboard';
    const path = u.pathname + u.search;
    return path.startsWith('/') && !path.startsWith('//') && path !== '/login' ? path : '/dashboard';
  } catch {
    return '/dashboard';
  }
}

/** The message for a failed sign-in: a wait ("TOO_MANY:<seconds>", see lib/auth.ts) says how long; anything else stays generic. */
export function signInErrorText(error: string): string {
  const m = /^TOO_MANY:(\d+)$/.exec(error);
  if (!m) return 'Invalid email or password';
  const s = Math.max(1, Number(m[1]));
  const wait = s < 60 ? `${s} second${s === 1 ? '' : 's'}` : `${Math.ceil(s / 60)} minute${Math.ceil(s / 60) === 1 ? '' : 's'}`;
  return `Too many sign-in attempts. Try again in ${wait}.`;
}

/** The ticket when the password was right and a code is needed next ("MFA_REQUIRED:<ticket>", see lib/auth.ts). */
export function secondStep(error: string | null | undefined): string | null {
  const m = /^MFA_REQUIRED:(.+)$/.exec(error ?? '');
  return m ? m[1] : null;
}

/** The message for a refused code: a wait says how long; anything else asks for the newest code. */
export function codeErrorText(error: string): string {
  if (error.startsWith('TOO_MANY:')) return signInErrorText(error);
  return 'That code is not right. Use the newest code from your app, or a recovery code.';
}

/** The message for an error NextAuth put in the address (Google/Apple sign-in refused by the API, see lib/auth.ts). */
export function oauthErrorText(code: string | null): string | null {
  if (!code) return null;
  if (code === 'EmailNotConfirmed')
    return 'An account with this email already exists, but its address is not confirmed. Sign in with your password, confirm your email in Settings, then you can use Google or Apple.';
  if (code === 'SignupClosed') return 'Sign-up is closed on this server. Ask the administrator for an account or a household invitation.';
  return 'Sign-in failed. Please try again.';
}

export function LoginForm({ providers }: { providers: { google: boolean; apple: boolean } }) {
  const router = useRouter();
  const params = useSearchParams();
  const callbackUrl = safeCallback(params.get('callbackUrl'));
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(oauthErrorText(params.get('error')));
  const [loading, setLoading] = useState(false);
  // set after a correct password when the account has two-step sign-in: the code is asked next
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [code, setCode] = useState('');
  // shown only where passkeys can work (https or localhost, and a browser that supports them)
  const [canPasskey, setCanPasskey] = useState(false);
  useEffect(() => {
    setCanPasskey(passkeysSupported());
  }, []);
  // nothing from a previous session (an expired one, or another person on this device) stays on the device
  // (a statement shared moments ago is kept: sharing while signed out leads here, then on to Spending)
  useEffect(() => {
    void clearOfflineData({ shares: false });
    void dropStaleShares();
  }, []);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    const res = await signIn('credentials', { email, password, redirect: false });
    setLoading(false);
    const step = secondStep(res?.error);
    if (step) {
      setMfaToken(step);
      setPassword('');
      return;
    }
    if (!res || res.error) {
      setError(signInErrorText(res?.error ?? ''));
      return;
    }
    router.push(callbackUrl);
    router.refresh();
  }

  async function onPasskey() {
    setError(null);
    setLoading(true);
    try {
      const res = await signIn('credentials', { ...(await passkeyAssertion()), redirect: false });
      if (!res || res.error) {
        setError(res?.error?.startsWith('TOO_MANY:') ? signInErrorText(res.error) : 'That passkey did not work. Try again, or sign in with your password.');
        return;
      }
      router.push(callbackUrl);
      router.refresh();
    } catch (err) {
      if (!isCancel(err)) setError('Passkey sign-in is not available right now. Sign in with your password.');
    } finally {
      setLoading(false);
    }
  }

  async function onCode(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    const res = await signIn('credentials', { mfaToken, code, redirect: false });
    setLoading(false);
    if (res?.error === 'MFA_EXPIRED') {
      setMfaToken(null);
      setCode('');
      setError('The sign-in took too long. Enter your email and password again.');
      return;
    }
    if (!res || res.error) {
      setError(codeErrorText(res?.error ?? ''));
      return;
    }
    router.push(callbackUrl);
    router.refresh();
  }

  if (mfaToken) {
    return (
      <form onSubmit={onCode} className="space-y-4" noValidate data-testid="mfa-step">
        <p className="text-sm text-slate-700">Enter the 6-digit code from your authenticator app. Lost your phone? Enter one of your recovery codes instead.</p>
        <Field label="Code" htmlFor="code">
          <Input id="code" inputMode="text" autoComplete="one-time-code" autoFocus required maxLength={20} value={code} onChange={(e) => setCode(e.target.value)} />
        </Field>
        {error && <ErrorText error={error} />}
        <Button type="submit" className="w-full" loading={loading} data-testid="mfa-submit">
          Verify
        </Button>
        <button
          type="button"
          className="text-sm text-brand-700 hover:underline"
          onClick={() => {
            setMfaToken(null);
            setCode('');
            setError(null);
          }}
        >
          Start again
        </button>
      </form>
    );
  }

  return (
    <div className="space-y-5">
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <Field label="Email" htmlFor="email">
          <Input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Password" htmlFor="password">
          <Input id="password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        {error && <ErrorText error={error} />}
        <Button type="submit" className="w-full" loading={loading} data-testid="login-submit">
          Sign in
        </Button>
      </form>
      {canPasskey && (
        <Button variant="secondary" className="w-full" onClick={onPasskey} disabled={loading} data-testid="passkey-signin">
          Sign in with a passkey
        </Button>
      )}
      <div className="flex justify-end text-sm">
        <Link href="/forgot-password" className="text-brand-700 hover:underline">
          Forgot password?
        </Link>
      </div>
      {(providers.google || providers.apple) && (
        <div className="space-y-2 border-t border-slate-200 pt-5">
          {providers.google && (
            <Button variant="secondary" className="w-full" onClick={() => signIn('google', { callbackUrl })}>
              Continue with Google
            </Button>
          )}
          {providers.apple && (
            <Button variant="secondary" className="w-full" onClick={() => signIn('apple', { callbackUrl })}>
              Continue with Apple
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
