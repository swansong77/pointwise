'use client';

import { DataSection } from './data-section';
import { signOut } from 'next-auth/react';
import { useEffect, useState } from 'react';
import { Badge, Button, ErrorText, Field, Input, Panel, PageHeader, Spinner } from '@/components/ui';
import { json, useApi } from '@/lib/api';
import { qk, useApiMutation, useAuthedQuery, useSubscription } from '@/lib/queries';
import { money, shortDate } from '@/lib/format';
import { pushSupported, subscribeToPush, unsubscribeFromPush } from '@/lib/push';
import { AiSettingsSection, TokensSection } from './ai-section';
import { CopilotSettingsSection } from '@/components/copilot-settings';
import { NotificationPrefs } from '@/components/notification-prefs';
import { clearOfflineData } from '@/lib/offline';
import { EmailConfirmation } from '@/components/email-confirmation';
import { TwoFactorSettings } from '@/components/two-factor-settings';
import { PasskeySettings } from '@/components/passkey-settings';

interface Me {
  id: string;
  email: string;
  name: string | null;
  countryCode: string;
  hasPassword: boolean;
  emailVerified: string | null;
  accounts: Array<{ provider: string }>;
}

function SecuritySection() {
  const me = useAuthedQuery<Me>(['me'], '/me');
  return me.data ? (
    <>
      <PasskeySettings />
      <TwoFactorSettings account={me.data.email} />
    </>
  ) : null;
}

function ProfileSection() {
  const api = useApi();
  const me = useAuthedQuery<Me>(['me'], '/me');
  const [name, setName] = useState('');
  useEffect(() => {
    setName(me.data?.name ?? '');
  }, [me.data?.name]);
  const save = useApiMutation<void>(() => ({ path: '/me', method: 'PATCH', body: { name } }), [['me']]);
  if (me.isLoading) return <Spinner />;
  return (
    <Panel title="Profile">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Email" htmlFor="email">
          <Input id="email" value={me.data?.email ?? ''} disabled />
        </Field>
        <Field label="Name" htmlFor="name">
          <Input id="name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        </Field>
      </div>
      {me.data && (
        <div className="mt-3">
          <EmailConfirmation email={me.data.email} confirmed={!!me.data.emailVerified} invalidate={[['me']]} />
        </div>
      )}
      <p className="mt-2 text-xs text-slate-500">
        Sign-in methods: {me.data?.hasPassword && 'password'} {me.data?.accounts.map((a) => a.provider).join(', ')}
      </p>
      <div className="mt-4 flex items-center gap-3">
        <Button onClick={() => save.mutate(undefined)} loading={save.isPending}>
          Save profile
        </Button>
        {save.isSuccess && <span className="text-sm text-emerald-700">Saved</span>}
      </div>
      <ErrorText error={save.error} />
    </Panel>
  );
}

function SubscriptionSection() {
  const api = useApi();
  const sub = useSubscription();
  const [checkoutBanner, setCheckoutBanner] = useState<'success' | 'cancel' | null>(null);
  const [portalLoading, setPortalLoading] = useState(false);
  const [portalErr, setPortalErr] = useState<string | null>(null);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('checkout');
    if (q === 'success' || q === 'cancel') setCheckoutBanner(q);
  }, []);

  const checkout = useApiMutation<'month' | 'year' | 'lifetime', { checkoutUrl?: string }>(
    (interval) => ({ path: '/subscription/checkout', method: 'POST', body: { interval } }),
    [qk.subscription, qk.dashboard],
    (data) => {
      if (data?.checkoutUrl) window.location.assign(data.checkoutUrl);
    },
  );
  const cancel = useApiMutation<void>(() => ({ path: '/subscription/cancel', method: 'POST' }), [qk.subscription]);
  const resume = useApiMutation<void>(() => ({ path: '/subscription/resume', method: 'POST' }), [qk.subscription]);

  const openPortal = async () => {
    setPortalLoading(true);
    setPortalErr(null);
    try {
      const r = await api<{ portalUrl: string | null }>('/subscription/portal', { method: 'POST' });
      if (r.portalUrl) window.location.assign(r.portalUrl);
      else setPortalErr('Billing portal is only available for external Stripe/LemonSqueezy subscriptions.');
    } catch (e) {
      setPortalErr((e as Error).message);
    } finally {
      setPortalLoading(false);
    }
  };

  if (!sub.data) return <Spinner />;
  const s = sub.data;
  return (
    <Panel title="Subscription" data-testid="subscription">
      {checkoutBanner === 'success' && (
        <p className="mb-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          Checkout completed. Your Pro status updates automatically once the payment confirmation arrives.
        </p>
      )}
      {checkoutBanner === 'cancel' && (
        <p className="mb-3 rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-700">Checkout canceled; your plan was unchanged.</p>
      )}
      <p className="text-sm">
        Current plan: <Badge tone={s.effectivePlan === 'PRO' ? 'brand' : 'slate'}>{s.effectivePlan}</Badge>{' '}
        {s.plan === 'PRO' && (
          <span className="text-slate-500">
            · {s.interval} · {s.status.toLowerCase()}
            {s.currentPeriodEnd && ` · ${s.cancelAtPeriodEnd ? 'ends' : 'renews'} ${shortDate(s.currentPeriodEnd)}`}
          </span>
        )}
      </p>
      {s.effectivePlan === 'FREE' ? (
        <>
          <p className="mt-2 text-sm text-slate-600">Pro unlocks unlimited cards and offers, keyword offer alerts, household profiles and card comparison.</p>
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            {(['month', 'year', 'lifetime'] as const).map((k) => (
              <button
                key={k}
                className="rounded-xl border border-slate-200 p-4 text-left hover:border-brand-400 hover:bg-brand-50"
                onClick={() => checkout.mutate(k)}
                disabled={checkout.isPending}
                data-testid={`plan-${k}`}
              >
                <p className="font-semibold">{s.prices[k].label}</p>
                <p className="text-lg">{money(s.prices[k].cents)}</p>
                {s.prices[k].trialDays && <p className="text-xs text-emerald-700">{s.prices[k].trialDays}-day free trial</p>}
              </button>
            ))}
          </div>
        </>
      ) : (
        <div className="mt-4 flex flex-wrap gap-2">
          {(s.provider === 'stripe' || s.provider === 'lemonsqueezy') && (
            <Button variant="secondary" onClick={openPortal} loading={portalLoading} data-testid="manage-billing">
              Manage billing
            </Button>
          )}
          {s.status === 'CANCELED' ? (
            <Button variant="secondary" onClick={() => resume.mutate(undefined)} loading={resume.isPending}>
              Resume subscription
            </Button>
          ) : (
            s.interval !== 'lifetime' && (
              <Button variant="secondary" onClick={() => cancel.mutate(undefined)} loading={cancel.isPending} data-testid="cancel-subscription">
                Cancel at period end
              </Button>
            )
          )}
        </div>
      )}
      <ErrorText error={checkout.error || cancel.error || resume.error || (portalErr ? new Error(portalErr) : null)} />
    </Panel>
  );
}

function ReferralSection() {
  const ref = useAuthedQuery<{
    code: string;
    sharePath: string;
    stats: { total: number; pending: number; rewarded: number; earnedDays: number };
  }>(['referrals'], '/referrals');
  const [copied, setCopied] = useState(false);
  if (!ref.data) return null;
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const url = `${origin}${ref.data.sharePath}`;
  return (
    <Panel title="Refer friends" data-testid="referrals">
      <p className="text-sm text-slate-600">Share your invite link. When a friend verifies their account, you both receive 30 bonus Pro days.</p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <code className="rounded bg-slate-100 px-2.5 py-1.5 text-xs text-slate-800">{url}</code>
        <Button
          variant="secondary"
          onClick={() => {
            void navigator.clipboard?.writeText(url);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          }}
        >
          {copied ? 'Copied' : 'Copy link'}
        </Button>
      </div>
      <p className="mt-2 text-xs text-slate-500">
        {ref.data.stats.total} invited · {ref.data.stats.rewarded} rewarded · {ref.data.stats.earnedDays} Pro days earned
      </p>
    </Panel>
  );
}

function PrivacySection() {
  const api = useApi();
  const [confirm, setConfirm] = useState('');
  const del = useApiMutation<void>(() => ({ path: '/me', method: 'DELETE' }));
  async function exportData() {
    const data = await api<unknown>('/me/export');
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'pointwise-export.json';
    a.click();
    URL.revokeObjectURL(a.href);
  }
  return (
    <Panel title="Privacy & data">
      <div className="flex flex-wrap gap-3">
        <Button variant="secondary" onClick={exportData} data-testid="export-data">
          Download my data
        </Button>
      </div>
      <div className="mt-6 rounded-xl border border-red-200 bg-red-50 p-4">
        <p className="text-sm font-medium text-red-800">Delete account</p>
        <p className="text-sm text-red-700">This permanently deletes your wallet, offers and history. Type DELETE to confirm.</p>
        <div className="mt-3 flex gap-2">
          <Input aria-label="Type DELETE to confirm" value={confirm} onChange={(e) => setConfirm(e.target.value)} className="max-w-[10rem]" />
          <Button
            variant="danger"
            disabled={confirm !== 'DELETE'}
            loading={del.isPending}
            onClick={() => del.mutate(undefined, { onSuccess: () => void clearOfflineData().then(() => signOut({ callbackUrl: '/' })) })}
          >
            Delete account
          </Button>
        </div>
        <ErrorText error={del.error} />
      </div>
    </Panel>
  );
}

export default function SettingsPage() {
  return (
    <div className="space-y-6">
      <PageHeader title="Settings" />
      <ProfileSection />
      <SecuritySection />
      <SubscriptionSection />
      <ReferralSection />
      <NotificationPrefs />
      <AiSettingsSection />
      <CopilotSettingsSection />
      <TokensSection />
      <DataSection />
      <PrivacySection />
    </div>
  );
}
