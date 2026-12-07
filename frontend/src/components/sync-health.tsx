'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Badge, Button, EmptyState, ErrorText, Panel, Spinner } from '@/components/ui';
import { EXTENSIONS_HREF } from '@/components/extension-setup';
import { shortDate } from '@/lib/format';
import { json, useApi } from '@/lib/api';
import { useApiMutation, useAuthedQuery } from '@/lib/queries';
import { detectExtensions, refreshInExtension, type ExtensionName } from '@/lib/extension-bridge';

export interface SyncTargetRow {
  id: string;
  kind: 'LOYALTY_ACCOUNT' | 'CARD_CREDITS' | 'CARD_OFFERS' | 'CARD_STATEMENT';
  label: string;
  code: string | null;
  profileId: string | null;
  status: 'OK' | 'DUE' | 'QUEUED' | 'RUNNING' | 'NEEDS_USER' | 'CONFLICT' | 'FAILED';
  channel: 'SYNC_SERVICE' | 'MAILBOX' | 'BANK' | 'EXTENSION' | 'MANUAL';
  automatic: boolean;
  lastSyncedAt: string | null;
  lastSource: string | null;
  nextSyncAt: string | null;
  action: { kind: string; text: string | null; url: string | null } | null;
  attempts: number;
  lastError: string | null;
}

export interface SyncStatusResponse {
  generatedAt: string;
  summary: { total: number; ok: number; due: number; queued: number; needsYou: number; conflicts: number; failed: number };
  members: Array<{ id: string; name: string }>;
  targets: SyncTargetRow[];
}

export const STATUS_LABEL: Record<SyncTargetRow['status'], { label: string; tone: 'green' | 'amber' | 'red' | 'slate' | 'brand' }> = {
  OK: { label: 'Up to date', tone: 'green' },
  DUE: { label: 'Due', tone: 'amber' },
  QUEUED: { label: 'Waiting to retry', tone: 'slate' },
  RUNNING: { label: 'Refreshing', tone: 'brand' },
  NEEDS_USER: { label: 'Needs you', tone: 'amber' },
  CONFLICT: { label: 'Conflict', tone: 'red' },
  FAILED: { label: 'Failed', tone: 'red' },
};
export const KIND_LABEL: Record<SyncTargetRow['kind'], string> = { LOYALTY_ACCOUNT: 'Points', CARD_CREDITS: 'Credits', CARD_OFFERS: 'Offers', CARD_STATEMENT: 'Transactions' };
export const CHANNEL_LABEL: Record<SyncTargetRow['channel'], string> = { SYNC_SERVICE: 'PointWise Sync', MAILBOX: 'Mailbox', BANK: 'Bank connection', EXTENSION: 'Browser extension', MANUAL: 'By hand' };
const SOURCE_LABEL: Record<string, string> = { OFFICIAL_API: 'API', AGGREGATOR: 'PointWise Sync', EMAIL: 'e-mail', STATEMENT: 'statement', EXTENSION: 'extension', MANUAL: 'by hand', BENEFITSYNC: 'PointWise Sync', AUTO_CREDIT: 'statement credit', BANK: 'bank', MAILBOX: 'e-mail', SYNC_SERVICE: 'PointWise Sync' };
const EXT_KIND: Record<SyncTargetRow['kind'], ExtensionName> = { LOYALTY_ACCOUNT: 'loyalty', CARD_CREDITS: 'cards', CARD_OFFERS: 'cards', CARD_STATEMENT: 'cards' };

/** Groups rows by member (the household's order), unassigned last. */
export function byMember(s: SyncStatusResponse): Array<{ id: string; name: string; rows: SyncTargetRow[] }> {
  const out = s.members.map((m) => ({ id: m.id, name: m.name, rows: s.targets.filter((t) => t.profileId === m.id) }));
  const rest = s.targets.filter((t) => !s.members.some((m) => m.id === t.profileId));
  if (rest.length) out.push({ id: '-', name: 'Household', rows: rest });
  return out.filter((g) => g.rows.length);
}

/**
 * Sync & Imports → Refresh health: every loyalty account, card's credits, offers account and card's transactions, when
 * each was last current and from where, what keeps it current, and what to do when nothing can unattended.
 */
export function SyncHealth() {
  // every 5 seconds while something is being refreshed, else every minute
  const q = useAuthedQuery<SyncStatusResponse>(['sync-status'], '/sync-status', { refetchInterval: (d) => (d?.targets.some((t) => t.status === 'RUNNING' || t.status === 'QUEUED') ? 5_000 : 60_000) });
  const retry = useApiMutation<string>((id) => ({ path: `/sync-status/${id}/retry`, method: 'POST' }), [['sync-status'], ['loyalty']]);
  const api = useApi();
  const [note, setNote] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const s = q.data;

  async function refreshStale() {
    setBusy(true);
    setErr(null);
    setNote([]);
    try {
      const r = await api<{ dispatched: number; extension: Array<{ id: string; kind: SyncTargetRow['kind']; label: string; profileId: string | null }> }>('/sync-status/refresh-stale', { method: 'POST', ...json({}) });
      const lines = [r.dispatched ? `${r.dispatched} sent to your mailbox, bank connection or PointWise Sync.` : 'Nothing could be refreshed without you.'];
      if (r.extension.length) {
        const exts = await detectExtensions();
        const groups = new Map<string, { to: ExtensionName; memberId: string; ids: string[] }>();
        for (const t of r.extension) {
          const to = EXT_KIND[t.kind];
          const memberId = t.profileId ?? '';
          const k = `${to}:${memberId}`;
          groups.set(k, { to, memberId, ids: [...(groups.get(k)?.ids ?? []), t.id] });
        }
        for (const g of groups.values()) {
          const name = s?.members.find((m) => m.id === g.memberId)?.name ?? 'this member';
          if (!exts.some((e) => e.extension === g.to)) {
            lines.push(`${g.ids.length} for ${name} need the ${g.to === 'loyalty' ? 'PointWise loyalty' : 'PointWise Cards'} extension: install it and add this address in its Settings.`);
            continue;
          }
          const reply = await refreshInExtension(g.to, g.memberId, g.ids);
          if (!reply) lines.push(`The ${g.to === 'loyalty' ? 'loyalty' : 'Cards'} extension did not answer.`);
          else {
            if (reply.started.length) lines.push(`Refreshing in your browser for ${name}: ${reply.started.join(', ')}.`);
            for (const x of reply.skipped) lines.push(`${x.label}: ${x.reason}`);
          }
        }
      }
      setNote(lines);
      await q.refetch();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel
      title="Refresh health"
      data-testid="sync-health"
      action={
        <Button variant="secondary" className="px-2 py-1 text-xs" onClick={() => void refreshStale()} loading={busy} disabled={!s} data-testid="refresh-stale">
          Refresh stale accounts
        </Button>
      }
    >
      <p className="mb-3 text-sm text-slate-600">
        PointWise never signs in to your banks or programs. What you connected (a mailbox, a bank connection, PointWise Sync) is nudged automatically every 15 minutes; the rest is refreshed in your own browser by the{' '}
        <Link className="text-brand-700 underline" href={EXTENSIONS_HREF}>
          PointWise extensions
        </Link>
        , or shows what to do.
      </p>
      <ErrorText error={err ?? retry.error} />
      {note.length > 0 && (
        <ul className="mb-3 list-disc space-y-0.5 pl-5 text-sm text-slate-700" data-testid="refresh-stale-result" aria-live="polite">
          {note.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
      {q.isLoading && <Spinner />}
      {!q.isLoading && !s && <ErrorText error={q.error} />}
      {s && (
        <>
          <dl className="mb-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-6" data-testid="sync-summary">
            {(
              [
                ['Up to date', s.summary.ok],
                ['Due', s.summary.due],
                ['Retrying', s.summary.queued],
                ['Needs you', s.summary.needsYou],
                ['Conflicts', s.summary.conflicts],
                ['Failed', s.summary.failed],
              ] as const
            ).map(([k, v]) => (
              <div key={k} className="rounded-lg border border-slate-200 p-2">
                <dt className="text-xs text-slate-600">{k}</dt>
                <dd className="text-lg font-semibold">{v}</dd>
              </div>
            ))}
          </dl>
          {s.targets.length === 0 ? (
            <EmptyState title="Nothing to keep current yet">Add loyalty accounts or cards and they appear here.</EmptyState>
          ) : (
            byMember(s).map((g) => (
              <section key={g.id} className="mt-3" aria-label={g.name}>
                <h3 className="text-sm font-semibold text-slate-900">{g.name}</h3>
                <ul className="divide-y divide-slate-100 text-sm" data-testid="sync-rows">
                  {g.rows.map((t) => (
                    <li key={t.id} className="py-2" data-testid="sync-row">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="min-w-0 flex-1 break-words font-medium">{t.label}</span>
                        <Badge tone="slate">{KIND_LABEL[t.kind]}</Badge>
                        <Badge tone={STATUS_LABEL[t.status].tone}>{STATUS_LABEL[t.status].label}</Badge>
                      </div>
                      <p className="text-xs text-slate-600">
                        {t.lastSyncedAt ? `Updated ${shortDate(t.lastSyncedAt)}${t.lastSource ? ` from ${SOURCE_LABEL[t.lastSource] ?? t.lastSource.toLowerCase()}` : ''}` : 'Never updated'} · {CHANNEL_LABEL[t.channel]}
                        {t.automatic ? ' (automatic)' : ''}
                        {t.nextSyncAt && t.status !== 'FAILED' ? ` · next ${shortDate(t.nextSyncAt)}` : ''}
                      </p>
                      {(t.action || t.status === 'FAILED' || t.status === 'QUEUED') && (
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                          {t.action?.text && <span className="text-slate-700">{t.action.text}</span>}
                          {t.action?.kind === 'RESOLVE_CONFLICT' ? (
                            <a className="text-brand-700 underline" href="#conflicts">
                              Resolve
                            </a>
                          ) : t.action?.url ? (
                            <a className="text-brand-700 underline" href={t.action.url} target={t.action.url.startsWith('/') ? undefined : '_blank'} rel="noreferrer">
                              {t.action.kind === 'SIGN_IN' || t.action.kind === 'TWO_FACTOR' ? 'Sign in' : 'Open'}
                            </a>
                          ) : null}
                          {(t.status === 'FAILED' || t.status === 'QUEUED' || (t.status === 'DUE' && t.automatic)) && (
                            <Button variant="ghost" className="px-2 py-0.5 text-xs" onClick={() => retry.mutate(t.id)} loading={retry.isPending && retry.variables === t.id} aria-label={`Retry ${t.label}`}>
                              Retry
                            </Button>
                          )}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            ))
          )}
        </>
      )}
    </Panel>
  );
}
