'use client';

/**
 * Setup for the two PointWise browser extensions, in one place (Settings → Integrations → Browser extensions):
 *  - PointWise Loyalty (extension/): loyalty balances, token scope loyalty;
 *  - PointWise Cards (extension-offers/): offers, benefit credits and statements, scopes offers:ingest + cards:ingest.
 * Each extension needs its own token. Other pages link here (EXTENSIONS_HREF).
 */
import Link from 'next/link';
import { useState } from 'react';
import { Button, ErrorText, Field, Input, Panel } from '@/components/ui';
import { shortDate } from '@/lib/format';
import type { ExtensionToken } from '@/lib/loyalty';
import { useApiMutation, useAuthedQuery } from '@/lib/queries';

export const EXTENSIONS_HREF = '/settings/integrations#extensions';

interface Token {
  id: string;
  name: string;
  prefix: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
}

function TokenList({ tokens, onRevoke, testId }: { tokens: Token[]; onRevoke: (id: string) => void; testId: string }) {
  if (!tokens.length) return <p className="mt-3 text-xs text-slate-500">No tokens yet.</p>;
  return (
    <ul className="mt-3 divide-y divide-slate-100 text-sm" data-testid={testId}>
      {tokens.map((t) => (
        <li key={t.id} className="flex flex-wrap items-center gap-2 py-2">
          <span className="font-medium">{t.name}</span>
          <code className="text-xs">{t.prefix}…</code>
          <span className="text-xs text-slate-600">
            {t.lastUsedAt ? `last used ${shortDate(t.lastUsedAt)}` : 'never used'}
            {t.expiresAt ? ` · expires ${shortDate(t.expiresAt)}` : ''}
          </span>
          <Button variant="ghost" className="ml-auto px-2 py-1 text-xs" onClick={() => onRevoke(t.id)}>
            Revoke
          </Button>
        </li>
      ))}
    </ul>
  );
}

function Install({ folder, doc }: { folder: string; doc: string }) {
  return (
    <p className="mt-2 text-xs text-slate-600">
      Install: build it with <code>bash {folder}/build.sh</code>, load <code>{folder}/dist</code> at <code>chrome://extensions</code> (Developer mode → Load unpacked), then paste a token below into the extension’s Settings. Details: <code>{doc}</code>.
    </p>
  );
}

const ONCE = 'mt-2 break-all rounded bg-amber-50 p-2 text-sm';

export function LoyaltyExtensionSetup() {
  const tokens = useAuthedQuery<ExtensionToken[]>(['loyalty', 'tokens'], '/loyalty/tokens');
  const [name, setName] = useState('My browser');
  const [shown, setShown] = useState<string | null>(null);
  const create = useApiMutation<void, { token: string }>(() => ({ path: '/loyalty/tokens', method: 'POST', body: { name } }), [['loyalty', 'tokens']]);
  const revoke = useApiMutation<string>((id) => ({ path: `/loyalty/tokens/${id}`, method: 'DELETE' }), [['loyalty', 'tokens']]);
  return (
    <Panel title="PointWise Loyalty extension" data-testid="extension-setup">
      <p className="text-sm text-slate-600">
        For loyalty programs (airlines, hotels, bank points). “Capture this page” reads the balance on a loyalty page you are viewing; “Refresh balances” opens your chosen programs’ account pages in your own browser and reads them when you are signed in. It never reads passwords or form fields, never types for you and never runs on a schedule.
      </p>
      <p className="mt-2 text-sm text-slate-600" data-testid="extension-refresh-methods">
        Bank points: American Express and Citi can be refreshed this way. Chase and Capital One are by hand only (their terms forbid scripts): open the page yourself and click “Capture this page”. Why: <code>docs/balance-refresh-research.md</code>.
      </p>
      <Install folder="extension" doc="docs/loyalty-extension.md" />
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <Field label="Token name" htmlFor="tk-name">
          <Input id="tk-name" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Button onClick={() => create.mutate(undefined, { onSuccess: (r) => setShown(r.token) })} loading={create.isPending} disabled={!name.trim()} data-testid="create-token">
          Create Loyalty token
        </Button>
      </div>
      <ErrorText error={create.error ?? revoke.error} />
      {shown && (
        <p className={ONCE} role="status" data-testid="new-token">
          Copy this token now; it is shown once: <code>{shown}</code>
        </p>
      )}
      <TokenList tokens={tokens.data ?? []} onRevoke={(id) => revoke.mutate(id)} testId="token-list" />
    </Panel>
  );
}

export function CardsExtensionSetup() {
  const KEY = [['offer-automation']] as const;
  const tokens = useAuthedQuery<Token[]>(['offer-automation', 'tokens'], '/offer-automation/tokens');
  const create = useApiMutation<void, { token: string }>(() => ({ path: '/offer-automation/tokens', method: 'POST' }), KEY);
  const revoke = useApiMutation<string>((id) => ({ path: `/offer-automation/tokens/${id}`, method: 'DELETE' }), KEY);
  return (
    <Panel title="PointWise Cards extension" data-testid="cards-extension-setup">
      <p className="text-sm text-slate-600">
        For credit cards and banks. In the bank tab you have open, and only when you click, it reads the offers and benefit credits pages, adds the offers you select, and imports the statement you download or drop in. It never sees your password. The token can only send offers, credits and statements, and read your household’s card list (last digits only). Tokens made before the Cards extension work for offers only.
      </p>
      <Install folder="extension-offers" doc="docs/cards-extension.md" />
      <div className="mt-3">
        <Button onClick={() => create.mutate()} loading={create.isPending} data-testid="cards-create-token">
          Create Cards token
        </Button>
      </div>
      <ErrorText error={create.error ?? revoke.error} />
      {create.data && (
        <p className={ONCE} role="status" data-testid="token-once">
          Copy this token now; it is shown once: <code>{create.data.token}</code>
        </p>
      )}
      <TokenList tokens={tokens.data ?? []} onRevoke={(id) => revoke.mutate(id)} testId="cards-token-list" />
    </Panel>
  );
}

export function CompanionExtensionSetup() {
  const KEY = [['companion']] as const;
  const tokens = useAuthedQuery<Token[]>(['companion', 'tokens'], '/companion/tokens');
  const create = useApiMutation<void, { token: string }>(() => ({ path: '/companion/tokens', method: 'POST' }), KEY);
  const revoke = useApiMutation<string>((id) => ({ path: `/companion/tokens/${id}`, method: 'DELETE' }), KEY);
  return (
    <Panel title="PointWise Companion (Unified — Chrome, Edge, Firefox, Safari)" data-testid="companion-extension-setup">
      <p className="text-sm text-slate-600">
        One extension combining real-time Checkout Advisor (Best Card, Offers, Portal &amp; Stack Value), card offers, benefit credits, bank statements, and loyalty balances across Chrome, Edge, Firefox, and Safari.
      </p>
      <Install folder="extension-companion" doc="docs/v2/POINTWISE_COMPANION.md" />
      <div className="mt-3">
        <Button onClick={() => create.mutate()} loading={create.isPending} data-testid="companion-create-token">
          Create Companion token
        </Button>
      </div>
      <ErrorText error={create.error ?? revoke.error} />
      {create.data && (
        <p className={ONCE} role="status" data-testid="companion-token-once">
          Copy this token now; it is shown once: <code>{create.data.token}</code>
        </p>
      )}
      <TokenList tokens={tokens.data ?? []} onRevoke={(id) => revoke.mutate(id)} testId="companion-token-list" />
    </Panel>
  );
}

/** Unified PointWise Companion + legacy single-purpose extensions. */
export function ExtensionsSection() {
  return (
    <section id="extensions" className="scroll-mt-20 space-y-3" aria-labelledby="extensions-title">
      <div>
        <h2 id="extensions-title" className="text-lg font-semibold text-slate-900">Browser extensions</h2>
        <p className="text-sm text-slate-600">Install PointWise Companion for Checkout Advisor + Cards + Loyalty in one extension, or keep using the legacy extensions.</p>
      </div>
      <CompanionExtensionSetup />
      <div className="grid gap-4 lg:grid-cols-2">
        <LoyaltyExtensionSetup />
        <CardsExtensionSetup />
      </div>
    </section>
  );
}

/** A pointer left where the setup used to be. */
export function ExtensionsLink({ which }: { which: 'Loyalty' | 'Cards' }) {
  return (
    <Panel title="Browser extension">
      <p className="text-sm text-slate-700">
        Install the PointWise {which} extension and create its token in{' '}
        <Link className="text-brand-700 underline" href={EXTENSIONS_HREF} data-testid="extensions-link">
          Settings → Integrations → Browser extensions
        </Link>
        .
      </p>
    </Panel>
  );
}
