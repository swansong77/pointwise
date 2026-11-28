'use client';

import { useState } from 'react';
import { Badge, Button, ErrorText } from '@/components/ui';
import { useApiMutation } from '@/lib/queries';

type Status = 'SENT' | 'ALREADY_CONFIRMED' | 'MAIL_OFF';

/** What the member sees after asking for a confirmation email. */
export function confirmationMessage(status: Status, email: string): string {
  if (status === 'SENT') return `We sent a link to ${email}. It works for 48 hours.`;
  if (status === 'ALREADY_CONFIRMED') return 'Your address is already confirmed.';
  return 'This server does not send email. Ask the administrator to mark your address confirmed.';
}

/**
 * Email address status with a "send confirmation" button. A confirmed address lets the member later add Google or Apple sign-in to
 * this account; until then such a sign-in is refused, so nobody who registered the address first can take it over.
 */
export function EmailConfirmation({ email, confirmed, invalidate }: { email: string; confirmed: boolean; invalidate: ReadonlyArray<readonly unknown[]> }) {
  const [status, setStatus] = useState<Status | null>(null);
  const send = useApiMutation<void, { status: Status }>(() => ({ path: '/me/email/confirm', method: 'POST' }), invalidate);
  if (confirmed) {
    return (
      <p className="text-sm text-slate-700" data-testid="email-status">
        <Badge tone="green">Confirmed</Badge> <span className="ml-1">{email}</span>
      </p>
    );
  }
  return (
    <div className="space-y-2" data-testid="email-status">
      <p className="text-sm text-slate-700">
        <Badge tone="amber">Not confirmed</Badge> <span className="ml-1">Confirm {email} so you can also sign in with Google or Apple later.</span>
      </p>
      <Button variant="secondary" loading={send.isPending} onClick={() => send.mutate(undefined, { onSuccess: (r) => setStatus(r.status) })}>
        Send confirmation email
      </Button>
      {status && (
        <p role="status" className="text-sm text-slate-600">
          {confirmationMessage(status, email)}
        </p>
      )}
      <ErrorText error={send.error} />
    </div>
  );
}
