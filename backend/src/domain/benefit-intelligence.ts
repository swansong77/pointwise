import type { BenefitStatus } from './benefits';

export type BenefitLifecycleState =
  | 'AVAILABLE'
  | 'ENROLLED'
  | 'PARTIALLY_USED'
  | 'CONSUMED'
  | 'EXPIRED'
  | 'RENEWING'
  | 'PENDING'
  | 'INACTIVE';

export type BenefitGroup =
  | 'TRAVEL'
  | 'DINING'
  | 'SHOPPING'
  | 'HOTEL'
  | 'AIRLINE'
  | 'TRANSPORTATION'
  | 'ENTERTAINMENT'
  | 'WELLNESS'
  | 'INSURANCE'
  | 'MEMBERSHIPS'
  | 'LOUNGE_ACCESS'
  | 'STATUS_BENEFITS'
  | 'CERTIFICATES';

export type EnrollmentStatus = 'NOT_REQUIRED' | 'ACTION_NEEDED' | 'ENROLLED';

export interface BenefitRuleMeta {
  enrolled?: boolean;
  eligibilityRules?: string;
  termsSummary?: string;
  estimatedValueCents?: number;
  benefitGroup?: BenefitGroup;
  enrollmentUrl?: string;
}

export interface BenefitIntelligenceInput {
  id: string;
  name: string;
  kind: 'CREDIT' | 'CERTIFICATE' | 'MEMBERSHIP' | 'ACCESS';
  categorySlug: string | null;
  enabled: boolean;
  amountPerPeriodCents: number;
  annualValueCents: number;
  howIssued: string | null;
  actionNeeded: string | null;
  notes: string | null;
  autoRules: unknown;
  currentPeriod: {
    status: BenefitStatus;
    allocatedCents: number;
    usedCents: number;
    remainingCents: number;
    percentUsed: number;
    daysLeft: number;
    lastDay: Date | string;
  };
  year: {
    annualValueCents: number;
    usedThisYearCents: number;
    remainingThisYearCents: number;
    missedCents: number;
  };
  hasPendingUsage?: boolean;
}

export interface BenefitOpportunity {
  benefitId: string;
  name: string;
  group: BenefitGroup;
  lifecycleState: BenefitLifecycleState;
  enrollmentStatus: EnrollmentStatus;
  remainingCents: number;
  estimatedValueCents: number;
  daysLeft: number;
  score: number;
  headline: string;
  actionText: string;
}

export interface BenefitIntelligence {
  lifecycleState: BenefitLifecycleState;
  group: BenefitGroup;
  enrollmentRequired: boolean;
  enrollmentStatus: EnrollmentStatus;
  eligibilityRules: string;
  termsSummary: string;
  estimatedAnnualValueCents: number;
  recommendation: string;
  expirationLabel: string;
  opportunityScore: number;
}

const GROUP_BY_SLUG: Record<string, BenefitGroup> = {
  airline: 'AIRLINE',
  hotel: 'HOTEL',
  dining: 'DINING',
  rideshare: 'TRANSPORTATION',
  'trusted-traveler': 'TRAVEL',
  clear: 'TRAVEL',
  travel: 'TRAVEL',
  lounge: 'LOUNGE_ACCESS',
  'free-night': 'CERTIFICATES',
  entertainment: 'ENTERTAINMENT',
  membership: 'MEMBERSHIPS',
  shopping: 'SHOPPING',
  wellness: 'WELLNESS',
  insurance: 'INSURANCE',
  status: 'STATUS_BENEFITS',
};

export function readRuleMeta(autoRules: unknown): BenefitRuleMeta {
  if (!autoRules || typeof autoRules !== 'object' || Array.isArray(autoRules)) return {};
  const r = autoRules as Record<string, unknown>;
  return {
    enrolled: typeof r.enrolled === 'boolean' ? r.enrolled : undefined,
    eligibilityRules: typeof r.eligibilityRules === 'string' ? r.eligibilityRules : undefined,
    termsSummary: typeof r.termsSummary === 'string' ? r.termsSummary : undefined,
    estimatedValueCents: typeof r.estimatedValueCents === 'number' && Number.isFinite(r.estimatedValueCents) ? r.estimatedValueCents : undefined,
    benefitGroup: typeof r.benefitGroup === 'string' ? (r.benefitGroup as BenefitGroup) : undefined,
    enrollmentUrl: typeof r.enrollmentUrl === 'string' ? r.enrollmentUrl : undefined,
  };
}

export function classifyBenefitGroup(input: Pick<BenefitIntelligenceInput, 'name' | 'kind' | 'categorySlug' | 'autoRules'>): BenefitGroup {
  const meta = readRuleMeta(input.autoRules);
  if (meta.benefitGroup) return meta.benefitGroup;
  if (input.categorySlug && GROUP_BY_SLUG[input.categorySlug]) return GROUP_BY_SLUG[input.categorySlug];
  const n = input.name.toLowerCase();
  if (/lounge|priority pass|centurion|club pass/.test(n)) return 'LOUNGE_ACCESS';
  if (/elite|diamond|platinum|gold status|president's circle|status/.test(n)) return 'STATUS_BENEFITS';
  if (/free night|companion|certificate/.test(n) || input.kind === 'CERTIFICATE') return 'CERTIFICATES';
  if (/insurance|protection|baggage|delay|rental|cell phone/.test(n)) return 'INSURANCE';
  if (/airline|flight|united|delta|bag/.test(n)) return 'AIRLINE';
  if (/fhr|thc|hotel|resort|ihg|marriott|hilton|hyatt/.test(n)) return 'HOTEL';
  if (/dining|resy|dunkin|doordash|instacart|restaurant/.test(n)) return 'DINING';
  if (/uber|lyft|rideshare|transit/.test(n)) return 'TRANSPORTATION';
  if (/saks|shopping/.test(n)) return 'SHOPPING';
  if (/equinox|wellness|gym|fitness/.test(n)) return 'WELLNESS';
  if (/entertainment|streaming|disney|hulu|peacock/.test(n)) return 'ENTERTAINMENT';
  if (/walmart\+|dashpass|clear|global entry|tsa precheck/.test(n)) return 'MEMBERSHIPS';
  if (input.kind === 'ACCESS') return 'LOUNGE_ACCESS';
  if (input.kind === 'MEMBERSHIP') return 'MEMBERSHIPS';
  return 'TRAVEL';
}

export function deriveBenefitIntelligence(b: BenefitIntelligenceInput): BenefitIntelligence {
  const meta = readRuleMeta(b.autoRules);
  const group = classifyBenefitGroup(b);
  const needsEnroll = /\benroll|select|activate\b/i.test(b.actionNeeded ?? '') || meta.enrolled !== undefined;
  const enrollmentStatus: EnrollmentStatus = !needsEnroll
    ? 'NOT_REQUIRED'
    : meta.enrolled || b.currentPeriod.usedCents > 0
      ? 'ENROLLED'
      : 'ACTION_NEEDED';

  const st = b.currentPeriod.status;
  let lifecycleState: BenefitLifecycleState;
  if (!b.enabled) {
    lifecycleState = 'INACTIVE';
  } else if (st === 'EXPIRED') {
    lifecycleState = 'EXPIRED';
  } else if (st === 'COMPLETED') {
    lifecycleState = b.kind === 'CREDIT' && b.currentPeriod.daysLeft <= 14 ? 'RENEWING' : 'CONSUMED';
  } else if (b.hasPendingUsage) {
    lifecycleState = 'PENDING';
  } else if (st === 'PARTIAL') {
    lifecycleState = 'PARTIALLY_USED';
  } else if (enrollmentStatus === 'ENROLLED' && b.kind !== 'CREDIT') {
    lifecycleState = 'ENROLLED';
  } else {
    lifecycleState = 'AVAILABLE';
  }

  const estimatedAnnualValueCents =
    b.annualValueCents > 0 ? b.annualValueCents : (meta.estimatedValueCents ?? 0);
  const effectiveRemaining =
    b.currentPeriod.remainingCents > 0
      ? b.currentPeriod.remainingCents
      : lifecycleState === 'AVAILABLE' && b.currentPeriod.usedCents === 0
        ? (meta.estimatedValueCents ?? 0)
        : 0;

  const urgency =
    b.currentPeriod.daysLeft <= 7
      ? 2.2
      : b.currentPeriod.daysLeft <= 30
        ? 1.6
        : b.currentPeriod.daysLeft <= 90
          ? 1.2
          : 1.0;
  const actionBonus = enrollmentStatus === 'ACTION_NEEDED' ? 1500 : 0;
  const opportunityScore =
    b.enabled && effectiveRemaining > 0 && st !== 'EXPIRED'
      ? Math.round(effectiveRemaining * urgency + actionBonus)
      : enrollmentStatus === 'ACTION_NEEDED' && b.enabled
        ? 1200
        : 0;

  const eligibilityRules =
    meta.eligibilityRules ??
    b.notes ??
    b.howIssued ??
    'Pay with this card to qualify automatically under issuer terms.';
  const termsSummary =
    meta.termsSummary ??
    [b.howIssued, b.actionNeeded ? `Action: ${b.actionNeeded}` : null].filter(Boolean).join(' · ') ??
    'See issuer benefit guide for merchant & statement credit rules.';

  let recommendation = 'Benefit active — track purchases automatically or log usage.';
  if (!b.enabled) recommendation = 'Disabled on this card.';
  else if (enrollmentStatus === 'ACTION_NEEDED') recommendation = `Action needed: ${b.actionNeeded || 'Enroll'} before spending so credits track automatically.`;
  else if (lifecycleState === 'CONSUMED' || lifecycleState === 'RENEWING') recommendation = 'Fully utilized for the current period.';
  else if (effectiveRemaining > 0 && b.currentPeriod.daysLeft <= 7) recommendation = `Use ${fmtDollars(effectiveRemaining)} before period reset (${b.currentPeriod.daysLeft}d left).`;
  else if (effectiveRemaining > 0 && b.currentPeriod.daysLeft <= 30) recommendation = `${fmtDollars(effectiveRemaining)} remaining — schedule use within ${b.currentPeriod.daysLeft} days.`;
  else if (effectiveRemaining > 0) recommendation = `${fmtDollars(effectiveRemaining)} available this period.`;

  const expirationLabel =
    st === 'COMPLETED'
      ? `Resets in ${b.currentPeriod.daysLeft}d`
      : b.currentPeriod.daysLeft <= 0
        ? 'Expired'
        : b.currentPeriod.daysLeft === 1
          ? 'Expires tomorrow'
          : `${b.currentPeriod.daysLeft} days left`;

  return {
    lifecycleState,
    group,
    enrollmentRequired: needsEnroll,
    enrollmentStatus,
    eligibilityRules,
    termsSummary,
    estimatedAnnualValueCents,
    recommendation,
    expirationLabel,
    opportunityScore,
  };
}

function fmtDollars(cents: number): string {
  return `$${(cents / 100).toLocaleString('en-US', { maximumFractionDigits: cents % 100 === 0 ? 0 : 2 })}`;
}

/**
 * Evaluates a single card's complete benefit health, net value against its annual fee,
 * utilization rate, and prioritized Value Recovery Opportunities.
 */
export function evaluateCardBenefits(params: {
  annualFeeCents: number;
  benefits: BenefitIntelligenceInput[];
}) {
  const enriched = params.benefits.map((b) => ({
    benefit: b,
    intel: deriveBenefitIntelligence(b),
  }));

  const enabled = enriched.filter((x) => x.benefit.enabled);
  const annualValueCents = enabled.reduce((s, x) => s + x.intel.estimatedAnnualValueCents, 0);
  const usedValueCents = enabled.reduce((s, x) => s + x.benefit.year.usedThisYearCents, 0);
  const missedValueCents = enabled.reduce((s, x) => s + x.benefit.year.missedCents, 0);
  const remainingValueCents = enabled.reduce((s, x) => {
    if (x.benefit.year.remainingThisYearCents > 0) return s + x.benefit.year.remainingThisYearCents;
    if (x.benefit.annualValueCents === 0 && x.intel.lifecycleState === 'AVAILABLE') {
      return s + x.intel.estimatedAnnualValueCents;
    }
    return s;
  }, 0);
  const currentPeriodRemainingCents = enabled.reduce((s, x) => s + x.benefit.currentPeriod.remainingCents, 0);
  const utilizationRatePct = annualValueCents > 0 ? Math.min(100, Math.round((usedValueCents / annualValueCents) * 100)) : 0;

  const opportunities: BenefitOpportunity[] = enabled
    .filter((x) => x.intel.opportunityScore > 0)
    .map((x) => ({
      benefitId: x.benefit.id,
      name: x.benefit.name,
      group: x.intel.group,
      lifecycleState: x.intel.lifecycleState,
      enrollmentStatus: x.intel.enrollmentStatus,
      remainingCents: x.benefit.currentPeriod.remainingCents,
      estimatedValueCents: x.benefit.currentPeriod.remainingCents > 0 ? x.benefit.currentPeriod.remainingCents : x.intel.estimatedAnnualValueCents,
      daysLeft: x.benefit.currentPeriod.daysLeft,
      score: x.intel.opportunityScore,
      headline:
        x.benefit.currentPeriod.remainingCents > 0
          ? `${fmtDollars(x.benefit.currentPeriod.remainingCents)} ${x.benefit.name}`
          : x.benefit.name,
      actionText: x.intel.recommendation,
    }))
    .sort((a, b) => b.score - a.score || a.daysLeft - b.daysLeft);

  return {
    totals: {
      annualFeeCents: params.annualFeeCents,
      annualValueCents,
      usedValueCents,
      remainingValueCents,
      currentPeriodRemainingCents,
      missedValueCents,
      utilizationRatePct,
      netRealizedValueCents: usedValueCents - params.annualFeeCents,
      projectedTotalValueCents: usedValueCents + remainingValueCents - params.annualFeeCents,
      benefitCount: enabled.length,
      enrollmentNeededCount: enabled.filter((x) => x.intel.enrollmentStatus === 'ACTION_NEEDED').length,
      expiringSoonCount: enabled.filter((x) => x.benefit.currentPeriod.status === 'EXPIRING_SOON').length,
    },
    opportunities,
    byId: new Map(enriched.map((x) => [x.benefit.id, x.intel])),
  };
}
