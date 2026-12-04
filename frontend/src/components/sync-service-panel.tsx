'use client';

import { useState } from 'react';
import { Badge, Button, EmptyState, ErrorText, Field, Panel, Select, Spinner } from '@/components/ui';
import { AccountView, Member } from '@/lib/loyalty';
import { useApiMutation, useAuthedQuery } from '@/lib/queries';
import { shortDate } from '@/lib/format';
import { LivePrompts } from '@/components/live-prompts';

/**
 * Settings → Integrations: connections made through the separate sync services (LoyaltySync for loyalty programs,
 * BenefitSync for card benefits and merchant offers). PointWise never signs in anywhere; the member gives consent
 * (and, where needed, credentials) on the service's own page, and results come back as signed events. This panel
 * only starts, shows and removes connections.
 */
export interface SyncServiceStatus {
  enabled: boolean;
  /** programs in the service's catalog that have no recipe yet: the owner records one with teach mode */
  recordable?: Array<{ provider: string; name: string }>;
  /** enabled: the provider is turned on (its terms accepted); engine LOCAL = read in the member's own browser by PointWise Sync */
  connectors: Array<{ provider: string; tier: 'API' | 'EMAIL' | 'AGENT'; name: string; actions?: string[]; enabled?: boolean; engine?: 'LOCAL' | 'HEADLESS' | null; recipe?: { verified: boolean; source: string; method?: 'agent' | 'extension' | 'manual' } | null }>;
  links: Array<{ id: string; provider: string; tier: 'API' | 'EMAIL' | 'AGENT'; status: string; notice: string | null; actionUrl: string | null; loyaltyAccountId?: string | null; offerAccountId?: string | null; permissions?: string[]; lastEventAt: string | null; lastResultAt?: string | null; lastCheckedAt?: string | null; health?: LinkHealth | null; member?: string | null; username?: string | null }>;
}
/** The service's own view of a link (null when it could not be reached): a link stays ACTIVE while it backs off. */
export interface LinkHealth {
  waitingUntil: string | null;
  nextRunAt: string | null;
  lastSuccessAt: string | null;
  failureCount: number;
  lastAttempt: { at: string; ok: boolean; signal: string | null; detail: string | null } | null;
}
export type LoyaltySyncStatus = SyncServiceStatus;

interface ServiceSpec {
  id: 'loyaltysync' | 'benefitsync';
  name: string;
  /** connections update one PointWise loyalty account (LoyaltySync) */
  needsAccount: boolean;
  what: string;
  offWhere: string;
}

const SERVICES: Record<ServiceSpec['id'], ServiceSpec> = {
  loyaltysync: { id: 'loyaltysync', name: 'LoyaltySync', needsAccount: true, what: 'balances, status and certificates', offWhere: 'Balances keep coming from forwarded emails, statements, the browser extension, imports and manual entry.' },
  benefitsync: { id: 'benefitsync', name: 'BenefitSync', needsAccount: false, what: 'card credits, benefit use and merchant offers (and adds the offers you approve, one by one)', offWhere: 'Benefits keep coming from your statements and transactions; offers from the extension, email and manual entry.' },
};
export const TIER_LABEL: Record<string, string> = { API: 'Official connection', EMAIL: 'Mailbox (read-only)', AGENT: 'Account pages (read-only)' };
const STATUS: Record<string, { label: string; tone: 'green' | 'amber' | 'red' | 'slate' }> = {
  ACTIVE: { label: 'Syncing', tone: 'green' },
  PENDING_CONSENT: { label: 'Waiting for your consent', tone: 'amber' },
  NEEDS_ATTENTION: { label: 'Needs you', tone: 'amber' },
  PAUSED: { label: 'Paused', tone: 'red' },
  DISABLED: { label: 'Off after repeated failures', tone: 'red' },
  REVOKED: { label: 'Disconnected', tone: 'slate' },
};
/** What a site's push-back means, after the program's name. */
const SIGNAL_TEXT: Record<string, string> = {
  ACCESS_DENIED: 'refused the automated sign-in',
  THROTTLED: 'asked for fewer requests',
  CAPTCHA: 'asked for a CAPTCHA',
  MFA_REQUIRED: 'asked for a verification code',
  RESTRICTED: 'reported the account as restricted',
  SESSION_EXPIRED: 'needs you to sign in again',
  LOGIN_FAILED: 'did not accept the sign-in',
  UNAVAILABLE: 'was not available',
};
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });

/**
 * The badge and the line under it. ACTIVE only means the connection exists: while the service backs off after a refusal
 * nothing is read, so that is "Waiting", with what the site did and when the next try is.
 */
export function linkState(l: SyncServiceStatus['links'][number], program: string): { label: string; tone: 'green' | 'amber' | 'red' | 'slate'; explain: string | null; detail: string | null } {
  const h = l.health;
  const base = STATUS[l.status] ?? { label: l.status, tone: 'slate' as const };
  if (l.status !== 'ACTIVE' || !h) return { ...base, explain: null, detail: null };
  const last = h.lastAttempt;
  const what = last && !last.ok ? `${program} ${(last.signal && SIGNAL_TEXT[last.signal]) || 'did not finish the last sync'}` : null;
  if (h.waitingUntil) return { label: 'Waiting', tone: 'amber', explain: `${what ?? `${program} pushed back`} on ${when(last?.at ?? h.waitingUntil)}. Next try after ${when(h.waitingUntil)}.`, detail: last?.detail ?? null };
  if (last && !last.ok) return { label: 'Last sync failed', tone: 'amber', explain: `${what} on ${when(last.at)}.${h.nextRunAt ? ` Next try ${when(h.nextRunAt)}.` : ''}`, detail: last.detail };
  if (!h.lastSuccessAt && !last) return { label: 'Connected, not read yet', tone: 'green', explain: h.nextRunAt ? `First sync ${new Date(h.nextRunAt) > new Date() ? when(h.nextRunAt) : 'soon'}.` : null, detail: null };
  return { ...base, explain: null, detail: null };
}

export function LoyaltySyncPanel() {
  return <SyncServicePanel service="loyaltysync" />;
}

export function BenefitSyncPanel() {
  return <SyncServicePanel service="benefitsync" />;
}

export function SyncServicePanel({ service }: { service: ServiceSpec['id'] }) {
  const spec = SERVICES[service];
  const base = `/integrations/${service}`;
  const KEY = [['integrations', service], ['integrations', service, 'prompts'], ['loyalty'], ['offer-automation']] as const;
  const q = useAuthedQuery<SyncServiceStatus>(['integrations', service], base);
  const accounts = useAuthedQuery<AccountView[]>(['loyalty', 'accounts'], '/loyalty/accounts');
  const members = useAuthedQuery<Array<Member & { isPrimary?: boolean }>>(['household', 'members'], '/household/members');
  const [form, setForm] = useState({ connector: '', profileId: '', accountId: '' });
  const [opened, setOpened] = useState<string | null>(null);
  const connect = useApiMutation<void, { connectUrl: string }>(() => {
    const [provider, tier] = (form.connector || '').split(':');
    // the member the connection is for; LoyaltySync also updates one of their accounts (an empty choice: made for them)
    return { path: `${base}/links`, method: 'POST', body: { provider, tier, profileId: memberId || undefined, ...(spec.needsAccount && tier !== 'EMAIL' && form.accountId ? { loyaltyAccountId: form.accountId } : {}) } };
  }, KEY);
  // override: the member confirmed a sync before the service's minimum gap (its other limits still apply)
  const sync = useApiMutation<{ id: string; override?: boolean }, { status: string; decision: string; changed?: boolean; overridable?: boolean }>(
    ({ id, override }) => ({ path: `${base}/links/${id}/sync`, method: 'POST', ...(override ? { body: { override: true } } : {}) }),
    KEY,
  );
  const resume = useApiMutation<string>((id) => ({ path: `${base}/links/${id}/resume`, method: 'POST' }), KEY);
  const remove = useApiMutation<string>((id) => ({ path: `${base}/links/${id}`, method: 'DELETE' }), KEY);
  const cards = useApiMutation<void, { pushed: number }>(() => ({ path: `${base}/cards/sync`, method: 'POST' }), KEY);

  if (q.isLoading) return <Spinner />;
  const s = q.data;
  if (!s?.enabled)
    return (
      <Panel title={spec.name} data-testid={`${service}-off`}>
        <p className="text-sm text-slate-700">{spec.name} is not set up on this PointWise. {spec.offWhere}</p>
        <p className="mt-2 text-sm text-slate-600">An administrator can connect a {spec.name} service (see the local development guide). PointWise itself never signs in to a bank or a loyalty program.</p>
      </Panel>
    );
  const accts = Array.isArray(accounts.data) ? accounts.data : [];
  const people = Array.isArray(members.data) ? members.data : [];
  const [provider, tier] = form.connector.split(':');
  const memberId = form.profileId || people.find((m) => m.isPrimary)?.id || people[0]?.id || '';
  // the member's accounts, this program's first
  const theirs = accts.filter((a) => a.profileId === memberId).sort((a, b) => Number(b.programCode === provider) - Number(a.programCode === provider) || a.programName.localeCompare(b.programName));
  const programName = s.connectors.find((c) => c.provider === provider)?.name ?? 'this program';
  const usable = s.connectors.filter((c) => c.enabled !== false);
  // read only in the member's own browser (the PointWise extension) or by hand: never turned on for automated runs
  const notAutomated = s.connectors.filter((c) => c.recipe?.method === 'extension' || c.recipe?.method === 'manual');
  const off = s.connectors.filter((c) => c.enabled === false && !notAutomated.includes(c));
  const nameOf = (id: string | null) => accts.find((a) => a.id === id);

  return (
    <div className="space-y-6">
      <LivePrompts service={service} />
      <Panel title={service === 'loyaltysync' ? 'Connected loyalty accounts (LoyaltySync)' : 'Connected card issuers (BenefitSync)'} data-testid={`${service}-links`}>
        {!s.links.length ? (
          <EmptyState title="No connections yet">Connect an account below. You give consent on {spec.name}&apos;s own page; PointWise never sees a password.</EmptyState>
        ) : (
          <ul className="divide-y divide-slate-100 text-sm">
            {s.links.map((l) => {
              const a = nameOf(l.loyaltyAccountId ?? null);
              const program = s.connectors.find((c) => c.provider === l.provider)?.name ?? a?.programName ?? l.provider;
              const st = linkState(l, program);
              return (
                <li key={l.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between" data-testid={`${service}-link`}>
                  <div>
                    <div className="font-medium">{a ? `${a.programName} · ${a.member}` : [program, l.member].filter(Boolean).join(' · ')}</div>
                    <div className="text-slate-600">
                      {TIER_LABEL[l.tier] ?? l.tier}
                      {l.username ? ` · ${l.username}` : ''}
                      {l.lastResultAt ? ` · changed ${shortDate(l.lastResultAt)}` : l.lastEventAt ? ` · last update ${shortDate(l.lastEventAt)}` : ''}
                      {l.lastCheckedAt && (!l.lastResultAt || new Date(l.lastCheckedAt) > new Date(l.lastResultAt)) ? ` · checked ${shortDate(l.lastCheckedAt)}, no changes` : ''}
                      {l.permissions?.includes('ADD_OFFERS') ? ' · adds offers you approve' : ''}
                    </div>
                    {l.notice ? <div className="mt-1 text-amber-800">{l.notice}</div> : null}
                    {st.explain ? (
                      <div className={`mt-1 ${st.tone === 'amber' ? 'text-amber-800' : 'text-slate-600'}`} data-testid={`${service}-link-health`}>
                        {st.explain}
                        {st.detail ? <span className="block text-xs text-slate-500">Details: {st.detail}</span> : null}
                      </div>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={st.tone}>{st.label}</Badge>
                    {l.actionUrl ? (
                      <a className="text-sm font-medium text-brand-700 underline" href={l.actionUrl} target="_blank" rel="noreferrer">
                        Act on it
                      </a>
                    ) : null}
                    {l.status === 'DISABLED' || l.status === 'PAUSED' ? (
                      <Button variant="secondary" onClick={() => resume.mutate(l.id)}>
                        Resume
                      </Button>
                    ) : (
                      <Button variant="secondary" onClick={() => sync.mutate({ id: l.id })} disabled={l.status !== 'ACTIVE'}>
                        Sync now
                      </Button>
                    )}
                    <Button variant="secondary" onClick={() => remove.mutate(l.id)}>
                      Disconnect
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {sync.data ? (
          <p className="mt-3 text-sm text-slate-700" role="status" data-testid={`${service}-sync-result`}>
            {sync.data.status === 'OK' || sync.data.status === 'PARTIAL'
              ? sync.data.changed === false
                ? 'Checked: nothing changed.'
                : 'Updated.'
              : sync.data.status === 'QUEUED'
                ? /own browser/.test(sync.data.decision)
                  ? 'Started in PointWise Sync on your computer. If its window asks, sign in there; the balance updates when it finishes.'
                  : 'Still running. If the program sends you a verification code, enter it above when PointWise asks.'
                : `Not now: ${sync.data.decision}.`}
            {sync.data.status === 'SKIPPED' && (sync.data.overridable || /\(minimum \d+ h\)/.test(sync.data.decision)) && sync.variables && !sync.variables.override ? (
              <span className="mt-2 block">
                <Button
                  variant="secondary"
                  onClick={() => {
                    const ok = window.confirm(
                      `Sync now anyway?\n\n${spec.name} said: not now, ${sync.data?.decision ?? ''}.\n\nIt paces syncs so the program sees ordinary use. Syncing more often makes it likelier that the program flags or locks the account. A block from the site, the daily limits and any verification code still apply.`,
                    );
                    if (ok && sync.variables) sync.mutate({ id: sync.variables.id, override: true });
                  }}
                >
                  Sync anyway
                </Button>
              </span>
            ) : null}
          </p>
        ) : null}
        <ErrorText error={sync.error ?? resume.error ?? remove.error} />
      </Panel>

      <Panel title={`Connect through ${spec.name}`} data-testid={`${service}-connect`}>
        <p className="mb-3 text-sm text-slate-600">{spec.name} reads {spec.what}. It puts account safety first: it syncs at a careful pace, reuses sessions instead of signing in, and stops to ask you about any CAPTCHA or verification code rather than working around it.</p>
        <form
          className="grid gap-3 sm:grid-cols-3"
          onSubmit={(e) => {
            e.preventDefault();
            connect.mutate(undefined, {
              onSuccess: (r) => {
                setOpened(r.connectUrl);
                window.open(r.connectUrl, '_blank', 'noopener');
              },
            });
          }}
        >
          <Field label="Connection" htmlFor={`${service}-connector`}>
            <Select id={`${service}-connector`} value={form.connector} onChange={(e) => setForm({ ...form, connector: e.target.value })} required>
              <option value="">Choose…</option>
              {usable.map((c) => (
                <option key={`${c.provider}:${c.tier}`} value={`${c.provider}:${c.tier}`}>
                  {c.name} — {TIER_LABEL[c.tier] ?? c.tier}
                  {c.engine === 'LOCAL' ? ' · in your browser' : ''}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Household member" htmlFor={`${service}-member`}>
            <Select id={`${service}-member`} value={memberId} onChange={(e) => setForm({ ...form, profileId: e.target.value, accountId: '' })} required>
              {!people.length ? <option value="">No household members yet</option> : null}
              {people.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.nickname}
                  {m.isPrimary ? ' (you)' : ''}
                </option>
              ))}
            </Select>
          </Field>
          {spec.needsAccount && tier !== 'EMAIL' ? (
            <Field label="Keeps this account up to date" htmlFor={`${service}-account`}>
              <Select id={`${service}-account`} value={form.accountId} onChange={(e) => setForm({ ...form, accountId: e.target.value })}>
                <option value="">{provider ? `A new ${programName} account (made now)` : 'A new account for the program (made now)'}</option>
                {theirs.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.programName}
                    {a.nickname ? ` · ${a.nickname}` : ''}
                    {a.accountLast4 ? ` ·••${a.accountLast4}` : ''}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          <div className="flex items-end">
            <Button type="submit" disabled={connect.isPending}>
              Continue to {spec.name}
            </Button>
          </div>
        </form>
        {opened ? (
          <p className="mt-3 text-sm" role="status" data-testid={`${service}-opened`}>
            {spec.name} opened in a new tab.{' '}
            <a className="font-medium text-brand-700 underline" href={opened} target="_blank" rel="noreferrer">
              Open it again
            </a>
          </p>
        ) : null}
        <ErrorText error={connect.error} />
        {!s.connectors.length ? <p className="mt-2 text-sm text-slate-600">No connectors are available on this {spec.name} yet.</p> : null}
        {s.connectors.find((c) => c.provider === form.connector.split(':')[0] && c.engine === 'LOCAL') ? (
          <p className="mt-2 text-sm text-slate-600" data-testid={`${service}-local-note`}>
            This one is read by PointWise Sync in your own browser on your computer. You sign in there yourself, or, if you allow it on the Connect page, PointWise Sync fills in your saved sign-in (kept encrypted by {spec.name} and handed only to your paired computer; untick it to delete it). Verification codes are always yours to enter.
          </p>
        ) : null}
        {off.length ? (
          <details className="mt-3 text-sm text-slate-600" data-testid={`${service}-not-on`}>
            <summary className="cursor-pointer">{off.length} more not turned on yet</summary>
            <p className="mt-2">
              Each program is turned on by the owner of this PointWise, one by one, after reading its terms note: <code className="rounded bg-slate-100 px-1">bash sync.sh setup</code> or{' '}
              <code className="rounded bg-slate-100 px-1">bash sync.sh enable &lt;CODE&gt;</code>.
            </p>
            <ul className="mt-1 list-disc pl-5">
              {off.map((c) => (
                <li key={`${c.provider}:${c.tier}`}>
                  {c.name} <code className="text-xs">{c.provider}</code>
                  {c.recipe && !c.recipe.verified ? ' (starter, not verified yet)' : ''}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        {notAutomated.length ? (
          <div className="mt-3 text-sm text-slate-600" data-testid={`${service}-not-automated`}>
            <p>These are never read automatically:</p>
            <ul className="mt-1 list-disc pl-5">
              {notAutomated.map((c) => (
                <li key={`${c.provider}:${c.tier}`}>
                  {c.name}:{' '}
                  {c.recipe?.method === 'extension'
                    ? 'the site refuses automated browsers. Use Refresh in the PointWise browser extension, in your own browser.'
                    : 'its terms forbid automated access. Open your account page and use Capture this page in the PointWise browser extension.'}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {s.recordable?.length ? (
          <details className="mt-3 text-sm text-slate-600" data-testid={`${service}-recordable`}>
            <summary className="cursor-pointer">
              {s.recordable.length} more {service === 'loyaltysync' ? 'programs' : 'banks and card issuers'} without a recipe yet
            </summary>
            <p className="mt-2">
              To connect one, record its recipe once on your computer: <code className="rounded bg-slate-100 px-1">bash sync.sh teach &lt;CODE&gt;</code>. It opens the
              program&apos;s sign-in page in your browser; you sign in and point at the values to read. Then turn it on with{' '}
              <code className="rounded bg-slate-100 px-1">bash sync.sh enable &lt;CODE&gt;</code> and it appears in Connection above.
            </p>
            <ul className="mt-1 grid gap-x-4 sm:grid-cols-2">
              {s.recordable.map((c) => (
                <li key={c.provider}>
                  {c.name} <code className="text-xs">{c.provider}</code>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        {service === 'benefitsync' ? (
          <p className="mt-3 text-sm">
            <Button variant="secondary" onClick={() => cards.mutate()} disabled={cards.isPending}>
              Send my wallet cards
            </Button>{' '}
            <span className="text-slate-600" role="status" data-testid="benefitsync-cards">
              {cards.data ? `${cards.data.pushed} card(s) sent: their credits are tracked even before an issuer is connected.` : 'So their credits are tracked even before an issuer is connected.'}
            </span>
          </p>
        ) : null}
      </Panel>
    </div>
  );
}
