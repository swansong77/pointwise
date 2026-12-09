'use client';

import { useState } from 'react';
import { StatTiles, Tabs } from '@/components/charts';
import { Badge, Button, EmptyState, Field, Input, Panel, ProgressBar } from '@/components/ui';
import { money, shortDate } from '@/lib/format';
import { parseAmount, periodLabel } from '@/lib/portfolio';
import type {
  BenefitCardTotals,
  BenefitGroup,
  BenefitLifecycleState,
  BenefitOpportunity,
  BenefitView,
} from '@/lib/portfolio-types';
import { useApiMutation } from '@/lib/queries';

type GroupFilter = 'all' | 'credits' | 'certificates' | 'lounges_status' | 'insurance_travel';

const LIFECYCLE_META: Record<BenefitLifecycleState, { label: string; tone: 'slate' | 'green' | 'amber' | 'red' | 'brand' }> = {
  AVAILABLE: { label: 'Available', tone: 'brand' },
  ENROLLED: { label: 'Enrolled', tone: 'green' },
  PARTIALLY_USED: { label: 'Partially used', tone: 'amber' },
  CONSUMED: { label: 'Consumed', tone: 'green' },
  EXPIRED: { label: 'Expired', tone: 'red' },
  RENEWING: { label: 'Renewing', tone: 'brand' },
  PENDING: { label: 'Pending', tone: 'amber' },
  INACTIVE: { label: 'Inactive', tone: 'slate' },
};

const GROUP_LABEL: Record<BenefitGroup, string> = {
  TRAVEL: 'Travel',
  DINING: 'Dining',
  SHOPPING: 'Shopping',
  HOTEL: 'Hotel',
  AIRLINE: 'Airline',
  TRANSPORTATION: 'Transportation',
  ENTERTAINMENT: 'Entertainment',
  WELLNESS: 'Wellness',
  INSURANCE: 'Insurance',
  MEMBERSHIPS: 'Memberships',
  LOUNGE_ACCESS: 'Lounge access',
  STATUS_BENEFITS: 'Status benefits',
  CERTIFICATES: 'Certificates',
};

function matchesGroupFilter(b: BenefitView, filter: GroupFilter): boolean {
  if (filter === 'all') return true;
  const g = b.intelligence?.group;
  if (filter === 'credits') return b.kind === 'CREDIT';
  if (filter === 'certificates') return b.kind === 'CERTIFICATE' || g === 'CERTIFICATES';
  if (filter === 'lounges_status') return g === 'LOUNGE_ACCESS' || g === 'STATUS_BENEFITS' || b.kind === 'MEMBERSHIP';
  return g === 'INSURANCE' || g === 'TRAVEL' || g === 'AIRLINE' || g === 'HOTEL';
}

export function CardBenefitHome(props: {
  walletCardId: string;
  cardName: string;
  annualFeeCents: number;
  benefits: BenefitView[];
  availableCatalogCount?: number;
  intelligence?: { totals: BenefitCardTotals; opportunities: BenefitOpportunity[] };
  history?: Array<{
    usageId: string;
    benefitId: string;
    benefitName: string;
    amountCents: number;
    usedOn: string;
    note: string | null;
    source: string;
    status: string;
  }>;
}) {
  const [filter, setFilter] = useState<GroupFilter>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [loggingId, setLoggingId] = useState<string | null>(null);
  const [amountText, setAmountText] = useState('');
  const [noteText, setNoteText] = useState('');

  const keys = [['wallet', 'detail', props.walletCardId], ['benefits'], ['portfolio']] as const;
  const applyTemplates = useApiMutation<void>(
    () => ({ path: `/benefits/apply-templates/${props.walletCardId}`, method: 'POST' }),
    keys,
  );
  const toggleEnrolled = useApiMutation<unknown>(
    (v) => {
      const vars = v as { id: string; enrolled: boolean };
      return { path: `/benefits/${vars.id}`, method: 'PATCH', body: { enrolled: vars.enrolled } };
    },
    keys,
  );
  const logUsage = useApiMutation<unknown>(
    (v) => {
      const vars = v as { id: string; amountCents: number; note?: string };
      return { path: `/benefits/${vars.id}/usage`, method: 'POST', body: { amountCents: vars.amountCents, note: vars.note } };
    },
    keys,
  );

  const t = props.intelligence?.totals;
  const opps = props.intelligence?.opportunities ?? [];
  const filtered = props.benefits.filter((b) => matchesGroupFilter(b, filter));

  return (
    <div className="space-y-6" data-testid="card-benefit-home">
      {t && (
        <StatTiles
          testId="benefit-home-totals"
          items={[
            ['Annual benefit value', money(t.annualValueCents), `${t.benefitCount} benefits · ${money(props.annualFeeCents)} fee`],
            ['Value realized', money(t.usedValueCents), `${t.utilizationRatePct}% utilization`],
            ['Remaining value', money(t.remainingValueCents), `${money(t.currentPeriodRemainingCents)} this period`],
            [
              'Net card value',
              `${t.netRealizedValueCents >= 0 ? '+' : '-'}${money(Math.abs(t.netRealizedValueCents))}`,
              t.projectedTotalValueCents >= 0 ? `Up to +${money(t.projectedTotalValueCents)} projected` : `${money(Math.abs(t.projectedTotalValueCents))} to break even`,
            ],
          ]}
        />
      )}

      {(props.availableCatalogCount ?? 0) > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-brand-200 bg-brand-50 px-4 py-3 text-sm" data-testid="activate-catalog-benefits">
          <div>
            <p className="font-semibold text-slate-900">
              {props.availableCatalogCount} catalog benefit{props.availableCatalogCount === 1 ? '' : 's'} ready for {props.cardName}
            </p>
            <p className="text-xs text-slate-600">Load issuer statement credits, travel perks, lounge access, and protections automatically.</p>
          </div>
          <Button
            type="button"
            onClick={() => applyTemplates.mutate()}
            loading={applyTemplates.isPending}
          >
            Activate card benefits
          </Button>
        </div>
      )}

      {opps.length > 0 && (
        <Panel title="Value recovery opportunities" data-testid="benefit-opportunities">
          <ul className="divide-y divide-slate-100 text-sm">
            {opps.slice(0, 5).map((o) => (
              <li key={o.benefitId} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-slate-900">
                    {o.headline}{' '}
                    {o.enrollmentStatus === 'ACTION_NEEDED' && <Badge tone="amber">Enrollment needed</Badge>}
                    {o.daysLeft <= 14 && o.remainingCents > 0 && <Badge tone="red">{o.daysLeft}d left</Badge>}
                  </p>
                  <p className="text-xs text-slate-600">{o.actionText}</p>
                </div>
                <span className="text-xs font-semibold text-slate-800">{money(o.estimatedValueCents)}</span>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      <Panel
        title="All card benefits"
        data-testid="card-benefits"
        action={
          <Tabs<GroupFilter>
            label="Filter benefits"
            value={filter}
            onChange={setFilter}
            options={[
              ['all', `All (${props.benefits.length})`],
              ['credits', 'Credits'],
              ['certificates', 'Certificates'],
              ['lounges_status', 'Lounges & status'],
              ['insurance_travel', 'Travel & insurance'],
            ]}
          />
        }
      >
        {filtered.length === 0 ? (
          <EmptyState title="No benefits in this view">
            {(props.availableCatalogCount ?? 0) > 0
              ? 'Click "Activate card benefits" above to populate this card.'
              : 'Add a custom benefit on the Benefits page.'}
          </EmptyState>
        ) : (
          <ul className="divide-y divide-slate-100 text-sm">
            {filtered.map((b) => {
              const intel = b.intelligence;
              const lc = intel ? LIFECYCLE_META[intel.lifecycleState] : { label: b.currentPeriod.status, tone: 'slate' as const };
              const isExpanded = expandedId === b.id;
              const isLogging = loggingId === b.id;
              const hasMonetaryCap = b.amountPerPeriodCents > 0;
              return (
                <li key={b.id} className="py-4" data-testid="benefit-detail-row">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-semibold text-slate-900">{b.name}</p>
                        <Badge tone={lc.tone}>{lc.label}</Badge>
                        {intel && <span className="text-xs text-slate-500">{GROUP_LABEL[intel.group]}</span>}
                        {intel?.enrollmentRequired && (
                          <Badge tone={intel.enrollmentStatus === 'ENROLLED' ? 'green' : 'amber'}>
                            {intel.enrollmentStatus === 'ENROLLED' ? 'Enrolled' : 'Enroll required'}
                          </Badge>
                        )}
                      </div>
                      <p className="mt-0.5 text-xs text-slate-600">
                        {periodLabel(b.period, b.periodMonths, b.basis)}
                        {intel && ` · ${intel.expirationLabel} (resets ${shortDate(b.currentPeriod.lastDay)})`}
                        {b.howIssued ? ` · ${b.howIssued}` : ''}
                      </p>
                      {intel && <p className="mt-1 text-xs font-medium text-slate-700">{intel.recommendation}</p>}
                      {hasMonetaryCap && (
                        <div className="mt-2 max-w-md">
                          <ProgressBar
                            value={b.currentPeriod.percentUsed}
                            tone={b.currentPeriod.status === 'EXPIRING_SOON' ? 'amber' : 'brand'}
                            label={`${b.name} usage`}
                          />
                          <p className="mt-1 text-xs text-slate-600">
                            Used {money(b.currentPeriod.usedCents)} of {money(b.currentPeriod.allocatedCents)} · Remaining{' '}
                            <strong>{money(b.currentPeriod.remainingCents)}</strong>
                          </p>
                        </div>
                      )}
                    </div>

                    <div className="flex shrink-0 flex-col items-end gap-1.5 text-xs">
                      <span className="font-semibold text-slate-900">
                        {intel ? `${money(intel.estimatedAnnualValueCents)}/yr` : `${money(b.annualValueCents)}/yr`}
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {intel?.enrollmentStatus === 'ACTION_NEEDED' && (
                          <Button
                            type="button"
                            variant="secondary"
                            className="px-2 py-1 text-xs"
                            loading={toggleEnrolled.isPending && (toggleEnrolled.variables as { id?: string } | undefined)?.id === b.id}
                            onClick={() => toggleEnrolled.mutate({ id: b.id, enrolled: true })}
                          >
                            Mark enrolled
                          </Button>
                        )}
                        {hasMonetaryCap && b.currentPeriod.remainingCents > 0 && (
                          <Button
                            type="button"
                            variant="secondary"
                            className="px-2 py-1 text-xs"
                            onClick={() => {
                              setLoggingId(isLogging ? null : b.id);
                              setAmountText(String(b.currentPeriod.remainingCents / 100));
                              setNoteText('');
                            }}
                          >
                            Log usage
                          </Button>
                        )}
                        <Button
                          type="button"
                          variant="ghost"
                          className="px-2 py-1 text-xs"
                          onClick={() => setExpandedId(isExpanded ? null : b.id)}
                        >
                          {isExpanded ? 'Hide terms' : 'Terms & history'}
                        </Button>
                      </div>
                    </div>
                  </div>

                  {isLogging && (
                    <form
                      className="mt-3 flex flex-wrap items-end gap-2 rounded-lg bg-slate-50 p-3"
                      onSubmit={(e) => {
                        e.preventDefault();
                        const cents = parseAmount(amountText);
                        if (!cents) return;
                        logUsage.mutate(
                          { id: b.id, amountCents: cents, note: noteText || undefined },
                          { onSuccess: () => setLoggingId(null) },
                        );
                      }}
                    >
                      <Field label="Amount ($)" htmlFor={`amt-${b.id}`}>
                        <Input id={`amt-${b.id}`} value={amountText} onChange={(e) => setAmountText(e.target.value)} className="w-24" />
                      </Field>
                      <Field label="Note (optional)" htmlFor={`note-${b.id}`}>
                        <Input id={`note-${b.id}`} value={noteText} onChange={(e) => setNoteText(e.target.value)} placeholder="e.g. Airline fee credit" />
                      </Field>
                      <Button type="submit" loading={logUsage.isPending}>
                        Save
                      </Button>
                    </form>
                  )}

                  {isExpanded && intel && (
                    <div className="mt-3 grid gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700 sm:grid-cols-2">
                      <div>
                        <p className="font-semibold text-slate-900">Eligibility rules</p>
                        <p className="mt-0.5">{intel.eligibilityRules}</p>
                      </div>
                      <div>
                        <p className="font-semibold text-slate-900">Terms & reset schedule</p>
                        <p className="mt-0.5">{intel.termsSummary}</p>
                      </div>
                      {b.usages.length > 0 && (
                        <div className="sm:col-span-2">
                          <p className="font-semibold text-slate-900">Recent usages</p>
                          <ul className="mt-1 space-y-0.5">
                            {b.usages.slice(0, 5).map((u) => (
                              <li key={u.id} className="flex justify-between">
                                <span>
                                  {shortDate(u.usedOn)} · {u.note ?? u.transaction?.description ?? 'Credit applied'}
                                </span>
                                <span className="font-medium">{money(u.amountCents)}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      {props.history && props.history.length > 0 && (
        <Panel title="Benefit utilization history" data-testid="benefit-history">
          <ul className="divide-y divide-slate-100 text-xs">
            {props.history.slice(0, 15).map((h) => (
              <li key={h.usageId} className="flex items-center justify-between gap-2 py-2">
                <span>
                  <strong>{h.benefitName}</strong> · {shortDate(h.usedOn)}
                  {h.note ? ` · ${h.note}` : ''}
                </span>
                <span className="font-semibold text-emerald-700">{money(h.amountCents)}</span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  );
}
