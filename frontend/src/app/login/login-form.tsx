'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { signIn } from 'next-auth/react';
import { useEffect, useState, type FormEvent } from 'react';
import { Button, ErrorText, Field, Input } from '@/components/ui';
import { clearOfflineData } from '@/lib/offline';
import { dropStaleShares } from '@/lib/share';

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
    if (!res || res.error) {
      setError(signInErrorText(res?.error ?? ''));
      return;
    }
    router.push(callbackUrl);
    router.refresh();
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
