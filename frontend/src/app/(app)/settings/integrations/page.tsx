'use client';

import Link from 'next/link';
import { ExtensionsSection } from '@/components/extension-setup';
import { BenefitSyncPanel, LoyaltySyncPanel } from '@/components/sync-service-panel';
import { PageHeader, Panel } from '@/components/ui';

export default function IntegrationsPage() {
  return (
    <div className="space-y-6">
      <PageHeader title="Integrations" subtitle="Where your data comes from, and how it stays up to date. PointWise never signs in to a bank or a loyalty program: the sync services do, under their safety rules." />
      <ExtensionsSection />
      <LoyaltySyncPanel />
      <BenefitSyncPanel />
      <Panel title="Other sources">
        <ul className="list-inside list-disc space-y-1 text-sm text-slate-700">
          <li>
            <Link className="text-brand-700 underline" href="/import">
              Import
            </Link>{' '}
            — card spreadsheets and the Loyalty Membership Tracker
          </li>
          <li>
            <Link className="text-brand-700 underline" href="/offers/automation?tab=sync">
              Sync status
            </Link>{' '}
            — offer sources and mailboxes
          </li>
          <li>
            <Link className="text-brand-700 underline" href="/loyalty?tab=sync">
              Loyalty refresh
            </Link>{' '}
            — forwarded emails, statements and the Loyalty extension
          </li>
        </ul>
      </Panel>
    </div>
  );
}
