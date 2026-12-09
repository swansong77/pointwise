'use client';

import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Button, ErrorText, Field, Input } from '@/components/ui';
import { useApiMutation, useAuthedQuery } from '@/lib/queries';

/**
 * A sign-in waiting for the member's verification code. LoyaltySync or BenefitSync keeps its browser open for up to
 * five minutes after a program sends a code during a sync the member started; the code typed here goes straight to
 * the service (PointWise never keeps it) and the sign-in carries on.
 */
type Service = 'loyaltysync' | 'benefitsync';

interface Prompt {
  id: string;
  service: Service;
  linkId: string;
  provider: string;
  prompt: string;
  expiresAt: string;
}

const NAME: Record<Service, string> = { loyaltysync: 'LoyaltySync', benefitsync: 'BenefitSync' };

function left(expiresAt: string, now: number) {
  const s = Math.max(0, Math.round((new Date(expiresAt).getTime() - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function PromptCard({ p, service, onSent }: { p: Prompt; service: Service; onSent: (p: Prompt) => void }) {
  const [code, setCode] = useState('');
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  // no refetch here: ['integrations', service] would also refetch the prompt list, which drops this card before the
  // confirmation shows; the list catches up at its next look
  const send = useApiMutation<string, { sent: boolean }>((c) => ({ path: `/integrations/${service}/prompts/${p.id}/code`, method: 'POST', body: { code: c } }));
  useEffect(() => {
    if (send.isSuccess) onSent(p);
  }, [send.isSuccess, onSent, p]);
  const over = new Date(p.expiresAt).getTime() <= now;
  const id = `code-${p.id}`;
  return (
    <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-slate-900" data-testid={`${service}-live-prompt`}>
      <div className="font-medium">{p.provider}: verification code</div>
      <p className="mt-1">{p.prompt}</p>
      {over ? (
        <p className="mt-2 text-slate-700">The sign-in stopped waiting. Use “Sync now” to try again.</p>
      ) : (
        <form
          className="mt-2 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            send.mutate(code.trim());
          }}
        >
          <Field label="Verification code" htmlFor={id}>
            <Input id={id} value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" required minLength={4} maxLength={14} />
          </Field>
          <Button type="submit" disabled={send.isPending}>
            Send code
          </Button>
          <span className="text-slate-700" aria-live="off">
            {left(p.expiresAt, now)} left · goes straight to {NAME[service]}, never kept by PointWise
          </span>
        </form>
      )}
      <ErrorText error={send.error} />
    </div>
  );
}

/** The prompts for one service; `interval` is how often to look (fast on the Integrations page). */
export function LivePrompts({ service, interval = 3000 }: { service: Service; interval?: number }) {
  const q = useAuthedQuery<Prompt[]>(['integrations', service, 'prompts'], `/integrations/${service}/prompts`, { refetchInterval: interval });
  // a sent prompt leaves the list at the next look; its confirmation stays for a minute
  const [sent, setSent] = useState<Array<Prompt & { at: number }>>([]);
  const onSent = useCallback((p: Prompt) => setSent((xs) => (xs.some((x) => x.id === p.id) ? xs : [...xs, { ...p, at: Date.now() }])), []);
  useEffect(() => {
    if (!sent.length) return;
    const t = setTimeout(() => setSent((xs) => xs.filter((x) => Date.now() - x.at < 60_000)), 60_000);
    return () => clearTimeout(t);
  }, [sent]);
  const open = (Array.isArray(q.data) ? q.data : []).filter((p) => !sent.some((x) => x.id === p.id));
  if (!open.length && !sent.length) return null;
  return (
    <div className="space-y-2">
      {open.map((p) => (
        <PromptCard key={p.id} p={p} service={service} onSent={onSent} />
      ))}
      {sent.map((p) => (
        <div key={p.id} className="rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm text-slate-900" data-testid={`${service}-live-prompt-sent`}>
          <div className="font-medium">{p.provider}: verification code</div>
          <p className="mt-1 font-medium text-emerald-800" role="status">
            Sent. The sign-in continues; the update arrives shortly.
          </p>
        </div>
      ))}
    </div>
  );
}

/** For the app shell: any service's waiting sign-in, on every page. */
export function LivePromptBanner() {
  // the Connections / Integrations hub shows the same prompts in its own panels
  const path = usePathname();
  if (path?.startsWith('/settings/integrations') || path?.startsWith('/settings/connections')) return null;
  return (
    <div className="space-y-2 px-4 pt-3 empty:hidden">
      <LivePrompts service="loyaltysync" interval={15000} />
      <LivePrompts service="benefitsync" interval={15000} />
    </div>
  );
}
