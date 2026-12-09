'use client';

import Link from 'next/link';
import { useState } from 'react';
import { BrandLogo } from '@/components/brand-logo';
import { CardArt } from '@/components/card-bits';
import { Badge, Button, ErrorText, Field, Input, Panel, Select, Spinner } from '@/components/ui';
import { cleanName, type CatalogEntry, type CatalogResponse } from '@/lib/loyalty-catalog';
import { RELATIONSHIP_LABEL } from '@/lib/portfolio';
import type { Member, Relationship } from '@/lib/portfolio-types';
import { qk, useApiMutation, useAuthedQuery, useCardSearch } from '@/lib/queries';

type Step = 1 | 2 | 3;

export function OnboardingWizard({ onClose }: { onClose: () => void }) {
  const [step, setStep] = useState<Step>(1);
  const [cardQuery, setCardQuery] = useState('');
  const [addedCards, setAddedCards] = useState<string[]>([]);
  const [addedPrograms, setAddedPrograms] = useState<string[]>([]);
  const [owner, setOwner] = useState('');
  const [p2Name, setP2Name] = useState('');
  const [p2Rel, setP2Rel] = useState<Relationship>('SPOUSE');
  const [programQuery, setProgramQuery] = useState('');

  const members = useAuthedQuery<Member[]>(['household', 'members'], '/household/members');
  const cards = useCardSearch(cardQuery);
  const catalogPath = `/loyalty/catalog?limit=12${programQuery ? `&q=${encodeURIComponent(programQuery)}` : ''}`;
  const loyaltyCatalog = useAuthedQuery<CatalogResponse>(['loyalty', 'catalog', 'onboarding', programQuery], catalogPath);

  const addCard = useApiMutation<{ id: string; name: string }>(
    ({ id }) => ({ path: '/wallet/cards', method: 'POST', body: { cardId: id, profileId: owner || undefined } }),
    [qk.wallet, qk.dashboard],
  );
  const addMember = useApiMutation<void>(
    () => ({ path: '/household/members', method: 'POST', body: { nickname: p2Name.trim(), relationship: p2Rel } }),
    [['household', 'members'], ['household']],
  );
  const addProgram = useApiMutation<{ entry: CatalogEntry; profileId: string }>(
    ({ entry, profileId }) => ({
      path: '/loyalty/accounts',
      method: 'POST',
      body: {
        profileId,
        balance: 0,
        [entry.type === 'currency' ? 'currencyCode' : 'programCode']: entry.code,
      },
    }),
    [['loyalty'], ['sync-status']],
  );

  const memberList = members.data ?? [];
  const primaryId = memberList.find((m) => m.isPrimary)?.id ?? '';
  const targetProfileId = owner || primaryId;
  const programChoices = programQuery ? loyaltyCatalog.data?.results ?? [] : loyaltyCatalog.data?.popular ?? [];

  return (
    <Panel
      title="Welcome to PointWise — 60-second setup"
      action={
        <Button variant="ghost" onClick={onClose} data-testid="onboarding-close">
          Skip setup
        </Button>
      }
      data-testid="onboarding-wizard"
    >
      <div className="mb-4 flex flex-wrap items-center gap-2 text-xs">
        {(
          [
            [1, '1. Cards & household'],
            [2, '2. Loyalty programs'],
            [3, '3. Sync & recommendations'],
          ] as const
        ).map(([n, label]) => (
          <button
            key={n}
            type="button"
            onClick={() => setStep(n)}
            data-testid={`onboarding-step-${n}`}
            className={
              step === n
                ? 'rounded-full bg-brand-600 px-3 py-1 font-semibold text-white'
                : 'rounded-full bg-slate-100 px-3 py-1 text-slate-700 hover:bg-slate-200'
            }
          >
            {label}
          </button>
        ))}
        <span className="ml-auto text-slate-500">
          {addedCards.length} card{addedCards.length === 1 ? '' : 's'} · {addedPrograms.length} program{addedPrograms.length === 1 ? '' : 's'}
        </span>
      </div>

      {step === 1 && (
        <div className="space-y-4">
          <p className="text-sm text-slate-600">
            Pick the cards you hold to unlock Best Card by Category, 5/24 tracking, and benefit reminders right away.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Search cards" htmlFor="ob-card-q">
              <Input
                id="ob-card-q"
                placeholder="Sapphire, Platinum, Venture, Gold…"
                value={cardQuery}
                onChange={(e) => setCardQuery(e.target.value)}
                data-testid="onboarding-card-search"
              />
            </Field>
            {memberList.length > 0 && (
              <Field label="Add cards for" htmlFor="ob-card-owner">
                <Select id="ob-card-owner" value={owner} onChange={(e) => setOwner(e.target.value)}>
                  {memberList.map((m) => (
                    <option key={m.id} value={m.isPrimary ? '' : m.id}>
                      {m.nickname}
                      {m.isPrimary ? ' (you)' : ''}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
          </div>
          <ErrorText error={addCard.error} />
          {cards.isLoading ? (
            <Spinner />
          ) : (
            <ul className="grid gap-2 sm:grid-cols-2" data-testid="onboarding-card-list">
              {(cards.data?.items ?? []).slice(0, 8).map((c) => {
                const added = addedCards.includes(c.id);
                return (
                  <li key={c.id} className="flex items-center gap-3 rounded-lg border border-slate-200 bg-white p-2.5">
                    <CardArt name={c.name} color={c.color} issuer={c.issuer.name} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-slate-900">{c.name}</p>
                      <p className="truncate text-xs text-slate-500">{c.issuer.name}</p>
                    </div>
                    <Button
                      variant={added ? 'ghost' : 'secondary'}
                      disabled={added}
                      loading={addCard.isPending && addCard.variables?.id === c.id}
                      onClick={() => addCard.mutate({ id: c.id, name: c.name }, { onSuccess: () => setAddedCards((xs) => [...xs, c.id]) })}
                    >
                      {added ? 'Added' : '+ Add'}
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
          <details className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
            <summary className="cursor-pointer font-medium text-slate-800">Optional: add a P2 / household member</summary>
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <Field label="Name" htmlFor="ob-p2-name">
                <Input id="ob-p2-name" value={p2Name} maxLength={40} onChange={(e) => setP2Name(e.target.value)} placeholder="Partner / Spouse" />
              </Field>
              <Field label="Relationship" htmlFor="ob-p2-rel">
                <Select id="ob-p2-rel" value={p2Rel} onChange={(e) => setP2Rel(e.target.value as Relationship)}>
                  {(['SPOUSE', 'PARTNER', 'BUSINESS_PARTNER', 'OTHER'] as Relationship[]).map((r) => (
                    <option key={r} value={r}>
                      {RELATIONSHIP_LABEL[r]}
                    </option>
                  ))}
                </Select>
              </Field>
              <Button
                variant="secondary"
                disabled={!p2Name.trim()}
                loading={addMember.isPending}
                onClick={() => addMember.mutate(undefined, { onSuccess: () => setP2Name('') })}
              >
                Add person
              </Button>
            </div>
            <ErrorText error={addMember.error} />
          </details>
          <div className="flex justify-end gap-2">
            <Button onClick={() => setStep(2)} data-testid="onboarding-next-2">
              Next: Loyalty programs →
            </Button>
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="space-y-4">
          <p className="text-sm text-slate-600">
            Select airlines, hotels, or bank programs you want to track for balances, certificates, and expirations.
          </p>
          <Field label="Search loyalty programs" htmlFor="ob-prog-q">
            <Input
              id="ob-prog-q"
              value={programQuery}
              onChange={(e) => setProgramQuery(e.target.value)}
              placeholder="United, Hyatt, Chase, Marriott…"
              data-testid="onboarding-program-search"
            />
          </Field>
          <ErrorText error={addProgram.error} />
          {loyaltyCatalog.isLoading ? (
            <Spinner />
          ) : (
            <ul className="grid gap-2 sm:grid-cols-3" data-testid="onboarding-program-list">
              {programChoices.slice(0, 9).map((e) => {
                const key = `${e.type}:${e.code}`;
                const added = addedPrograms.includes(key);
                return (
                  <li key={key} className="flex items-center gap-2.5 rounded-lg border border-slate-200 bg-white p-2.5">
                    <BrandLogo brand={{ code: e.code, name: e.name }} name={e.name} size="sm" decorative />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-slate-900">{cleanName(e.shortName ?? e.name)}</p>
                      <p className="truncate text-xs text-slate-500">{e.centsPerPoint.toFixed(2)}¢/pt</p>
                    </div>
                    <Button
                      variant={added ? 'ghost' : 'secondary'}
                      disabled={added || !targetProfileId}
                      loading={addProgram.isPending && addProgram.variables?.entry.code === e.code}
                      onClick={() =>
                        addProgram.mutate(
                          { entry: e, profileId: targetProfileId },
                          { onSuccess: () => setAddedPrograms((xs) => [...xs, key]) },
                        )
                      }
                    >
                      {added ? 'Added' : '+ Add'}
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="flex justify-between gap-2">
            <Button variant="ghost" onClick={() => setStep(1)}>
              ← Back
            </Button>
            <Button onClick={() => setStep(3)} data-testid="onboarding-next-3">
              Next: Connect & finish →
            </Button>
          </div>
        </div>
      )}

      {step === 3 && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="green">Ready</Badge>
            <p className="text-sm text-slate-700">
              Your wallet is ready with {addedCards.length} card{addedCards.length === 1 ? '' : 's'} and {addedPrograms.length} loyalty program
              {addedPrograms.length === 1 ? '' : 's'}.
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Link href="/dashboard" className="rounded-xl border border-brand-200 bg-brand-50 p-4 hover:border-brand-400">
              <p className="font-semibold text-brand-900">See Today’s Best Cards →</p>
              <p className="mt-1 text-xs text-brand-800">Category recommendations, expiring credits, and 5/24 status.</p>
            </Link>
            <Link href="/settings/connections" className="rounded-xl border border-slate-200 bg-white p-4 hover:border-slate-300">
              <p className="font-semibold text-slate-900">Connect Extensions & Email →</p>
              <p className="mt-1 text-xs text-slate-600">Sync offers, statements, and loyalty balances automatically.</p>
            </Link>
            <Link href="/action-center" className="rounded-xl border border-slate-200 bg-white p-4 hover:border-slate-300">
              <p className="font-semibold text-slate-900">Open Action Center →</p>
              <p className="mt-1 text-xs text-slate-600">Review prioritized next actions across your household.</p>
            </Link>
          </div>
          <div className="flex justify-between gap-2">
            <Button variant="ghost" onClick={() => setStep(2)}>
              ← Back
            </Button>
            <Button onClick={onClose} data-testid="onboarding-finish">
              Done — view my wallet
            </Button>
          </div>
        </div>
      )}
    </Panel>
  );
}
