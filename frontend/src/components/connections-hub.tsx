'use client';

import Link from 'next/link';
import { ExtensionsSection } from '@/components/extension-setup';
import { MailboxPanel } from '@/components/mailbox-panel';
import { SyncHealth } from '@/components/sync-health';
import { BenefitSyncPanel, LoyaltySyncPanel } from '@/components/sync-service-panel';
import { PageHeader, Panel } from '@/components/ui';

/**
 * Unified Connections & Sync Hub (/settings/connections and /settings/integrations alias):
 * brings SyncHealth, Browser Extensions, LoyaltySync, BenefitSync, Read-Only Mailboxes,
 * and Bank/File Import links together in one place.
 */
export function ConnectionsHub() {
  return (
    <div className="space-y-6" data-testid="connections-hub">
      <PageHeader
        title="Connections & Sync Hub"
        subtitle="All of your extensions, sync services, mailboxes, and data imports in one place. PointWise never signs in to a bank or loyalty program directly."
      />
      <SyncHealth />
      <ExtensionsSection />
      <LoyaltySyncPanel />
      <BenefitSyncPanel />
      <MailboxPanel assignable />
      <Panel title="Bank links, spreadsheets & statements">
        <div className="grid gap-3 sm:grid-cols-3 text-sm">
          <Link href="/import" className="rounded-lg border border-slate-200 bg-white p-3 hover:border-brand-300">
            <p className="font-medium text-slate-900">Import & Plaid bank links</p>
            <p className="mt-1 text-xs text-slate-600">CSV, Excel workbooks, credit reports, and Plaid connections.</p>
          </Link>
          <Link href="/spending" className="rounded-lg border border-slate-200 bg-white p-3 hover:border-brand-300">
            <p className="font-medium text-slate-900">Statements & forwarding email</p>
            <p className="mt-1 text-xs text-slate-600">Upload PDF/CSV statements or view your private alert address.</p>
          </Link>
          <Link href="/offers/automation" className="rounded-lg border border-slate-200 bg-white p-3 hover:border-brand-300">
            <p className="font-medium text-slate-900">Offer automation rules</p>
            <p className="mt-1 text-xs text-slate-600">Configure offer enrollment modes, rules, and batch history.</p>
          </Link>
        </div>
      </Panel>
    </div>
  );
}
