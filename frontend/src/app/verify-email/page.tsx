'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { AuthCard } from '../auth-layout';
import { Button, ErrorText } from '@/components/ui';
import { apiFetch, json } from '@/lib/api';

/**
 * Opens a confirmation link. It waits for a click instead of confirming on load, so a mail scanner that opens links on its own cannot
 * use up the link.
 */
function Confirm() {
  const token = useSearchParams().get('token') ?? '';
  const [email, setEmail] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);

  async function confirm() {
    setError(null);
    setLoading(true);
    try {
      const res = await apiFetch<{ email: string }>('/auth/verify-email', { method: 'POST', ...json({ token }) });
      setEmail(res.email);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }

  if (email)
    return (
      <p role="status" className="text-sm text-emerald-700" data-testid="email-confirmed">
        {email} is confirmed.{' '}
        <Link href="/login" className="font-medium underline">
          Continue
        </Link>
      </p>
    );
  if (token.length < 20) return <ErrorText error="This confirmation link is incomplete. Open it again from the email, or send a new one from Settings." />;
  return (
    <div className="space-y-4">
      <Button className="w-full" loading={loading} onClick={confirm} data-testid="confirm-email">
        Confirm my email
      </Button>
      <ErrorText error={error} />
    </div>
  );
}

export default function VerifyEmailPage() {
  return (
    <AuthCard title="Confirm your email" subtitle="One click and you are done.">
      <Suspense>
        <Confirm />
      </Suspense>
    </AuthCard>
  );
}
