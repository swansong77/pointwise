'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import { Badge, PageHeader, Panel, Spinner } from '@/components/ui';
import { SECTIONS } from '@/lib/nav';

export interface HubStat {
  label: string;
  value: string;
  href?: string;
  /** one short line under the value */
  note?: string;
}

export interface HubHealth {
  label: string;
  ok: boolean;
  detail: string;
}

/**
 * The overview every section opens on: headline numbers, alerts, what to do next, shortcuts into the section's pages, health,
 * and recent activity. Each slot is optional; a hub passes only what it can fill from real data.
 */
export function SectionHub({
  section,
  title,
  subtitle,
  loading,
  stats,
  alerts,
  recommended,
  health,
  activity,
  children,
}: {
  section: string;
  title: string;
  subtitle: string;
  loading?: boolean;
  stats?: HubStat[];
  alerts?: ReactNode;
  recommended?: ReactNode;
  health?: HubHealth[];
  activity?: ReactNode;
  children?: ReactNode;
}) {
  const s = SECTIONS.find((x) => x.id === section);
  const quick = (s?.tabs ?? []).filter((t) => t.href !== s?.href && !t.adminOnly);
  return (
    <div className="space-y-6" data-testid={`hub-${section}`}>
      <PageHeader title={title} subtitle={subtitle} />
      {loading && <Spinner label={`Loading ${title}`} />}
      {stats && stats.length > 0 && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="hub-stats">
          {stats.map((x) => {
            const body = (
              <>
                <p className="text-xs uppercase tracking-wide text-slate-500">{x.label}</p>
                <p className="mt-1 text-2xl font-semibold text-slate-900">{x.value}</p>
                {x.note && <p className="mt-0.5 text-xs text-slate-500">{x.note}</p>}
              </>
            );
            return x.href ? (
              <Link key={x.label} href={x.href} className="rounded-2xl border border-slate-200 bg-white p-4 hover:border-brand-200">
                {body}
              </Link>
            ) : (
              <div key={x.label} className="rounded-2xl border border-slate-200 bg-white p-4">
                {body}
              </div>
            );
          })}
        </div>
      )}
      {alerts && (
        <Panel title="Important alerts" data-testid="hub-alerts">
          {alerts}
        </Panel>
      )}
      {recommended && (
        <Panel title="Recommended actions" data-testid="hub-recommended">
          {recommended}
        </Panel>
      )}
      {children}
      <Panel title="Quick actions" data-testid="hub-quick">
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {quick.map((t) => (
            <li key={t.href}>
              <Link href={t.href} className="flex items-center justify-between gap-2 rounded-xl border border-slate-100 p-3 text-sm hover:border-brand-200 hover:bg-brand-50/40">
                <span className="font-medium text-slate-900">{t.label}</span>
                {t.stub ? <Badge>Soon</Badge> : <span aria-hidden className="text-slate-500">→</span>}
              </Link>
            </li>
          ))}
        </ul>
      </Panel>
      {health && health.length > 0 && (
        <Panel title="Health" data-testid="hub-health">
          <ul className="space-y-2 text-sm">
            {health.map((h) => (
              <li key={h.label} className="flex items-center justify-between gap-3">
                <span>{h.label}</span>
                <span className="flex items-center gap-2 text-slate-600">
                  {h.detail} <Badge tone={h.ok ? 'green' : 'amber'}>{h.ok ? 'OK' : 'Check'}</Badge>
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {activity && (
        <Panel title="Recent activity" data-testid="hub-activity">
          {activity}
        </Panel>
      )}
    </div>
  );
}
