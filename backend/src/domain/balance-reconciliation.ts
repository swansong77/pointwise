/**
 * Pure multi-card / sub-account balance aggregation, reconciliation, and wallet-card matching.
 * Generic across card-reward ecosystems (Chase UR, Capital One Miles, Citi ThankYou, Wells Fargo,
 * Amex MR, Bilt Rewards) with no hardcoded card names.
 */
import type { BalanceVerificationStatus, LoyaltyDataSource, SubAccountStatus, SubAccountType } from '@prisma/client';

export type SubAccountStrategy = 'NONE' | 'ADDITIVE_CARDS' | 'SHARED_POOL_ASSOCIATED';

const ADDITIVE_PROGRAMS = new Set(['CHASE_UR', 'C1_MILES', 'CITI_TYP', 'WF_REWARDS']);
const SHARED_POOL_PROGRAMS = new Set(['AMEX_MR', 'BILT_POINTS', 'BOA_POINTS', 'USB_REWARDS']);

const REWARD_LABEL_PATTERNS: Array<{ re: RegExp; programCode: string; unit: 'points' | 'miles' }> = [
  { re: /\baadvantage®?\s*(?:miles?)?\b/i, programCode: 'AA_AADVANTAGE', unit: 'miles' },
  { re: /\bthank\s*you®?\s*(?:points?|pts|rewards)?\b/i, programCode: 'CITI_TYP', unit: 'points' },
  { re: /\bultimate\s+rewards®?\s*(?:points?|pts)?\b/i, programCode: 'CHASE_UR', unit: 'points' },
  { re: /\bmembership\s+rewards®?\s*(?:points?|pts)?\b/i, programCode: 'AMEX_MR', unit: 'points' },
  { re: /\bskymiles®?\b/i, programCode: 'DL_SKYMILES', unit: 'miles' },
  { re: /\bmileageplus®?\b/i, programCode: 'UA_MILEAGEPLUS', unit: 'miles' },
  { re: /\brapid\s+rewards®?\b/i, programCode: 'WN_RAPIDREWARDS', unit: 'points' },
  { re: /\bmileage\s+plan®?|atmos®?\s+rewards/i, programCode: 'AS_MILEAGEPLAN', unit: 'miles' },
  { re: /\btrueblue®?\b/i, programCode: 'B6_TRUEBLUE', unit: 'points' },
  { re: /\baeroplan®?\b/i, programCode: 'AC_AEROPLAN', unit: 'points' },
  { re: /\bmarriott\s+bonvoy®?|\bbonvoy®?\s*(?:points?)?\b/i, programCode: 'MAR_BONVOY', unit: 'points' },
  { re: /\bhilton\s+honors®?\b/i, programCode: 'HH_HONORS', unit: 'points' },
  { re: /\bworld\s+of\s+hyatt®?\b/i, programCode: 'WOH_HYATT', unit: 'points' },
  { re: /\bihg®?\s+one\s+rewards|\bihg\s+rewards/i, programCode: 'IHG_ONE', unit: 'points' },
  { re: /\bcapital\s+one\s+miles\b/i, programCode: 'C1_MILES', unit: 'miles' },
  { re: /\bwells\s+fargo\s+rewards\b/i, programCode: 'WF_REWARDS', unit: 'points' },
  { re: /\bbilt\s+points\b/i, programCode: 'BILT_POINTS', unit: 'points' },
];

export function canonicalProgramCode(code: string | null | undefined, aliases: Record<string, string>): string {
  const c = (code ?? '').trim().toUpperCase();
  if (!c) return '';
  return aliases[c] ?? c;
}

export function inferProgramCodeFromLabel(text: string | null | undefined): { programCode?: string; unit?: 'points' | 'miles' } {
  if (!text) return {};
  for (const p of REWARD_LABEL_PATTERNS) {
    if (p.re.test(text)) return { programCode: p.programCode, unit: p.unit };
  }
  if (/\bmiles?\b/i.test(text)) return { unit: 'miles' };
  if (/\b(?:pts|points?)\b/i.test(text)) return { unit: 'points' };
  return {};
}

/**
 * Resolves which loyalty ecosystem a captured card balance belongs to.
 * Explicit on-page reward labels (e.g. "ThankYou Points" vs "AAdvantage Miles") take precedence so
 * co-brand, upgraded, or unmapped cards route accurately without issuer-specific special cases.
 */
export function resolveCardEcosystem(params: {
  inferredProgramCode?: string | null;
  walletCurrencyCode?: string | null;
  fallbackProgramCode: string;
  aliases: Record<string, string>;
}): string {
  const inferred = canonicalProgramCode(params.inferredProgramCode, params.aliases);
  if (inferred) return inferred;
  const walletCode = canonicalProgramCode(params.walletCurrencyCode, params.aliases);
  if (walletCode) return walletCode;
  return canonicalProgramCode(params.fallbackProgramCode, params.aliases) || params.fallbackProgramCode.toUpperCase();
}

export function programSubAccountStrategy(programCode: string | null | undefined): SubAccountStrategy {
  const c = (programCode ?? '').toUpperCase();
  if (ADDITIVE_PROGRAMS.has(c)) return 'ADDITIVE_CARDS';
  if (SHARED_POOL_PROGRAMS.has(c)) return 'SHARED_POOL_ASSOCIATED';
  return 'NONE';
}

export function sanitizePoints(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return null;
  const n = Math.round(v);
  if (n < 0 || n > 2_000_000_000) return null;
  return n;
}

export function normalizeLast4(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const m = raw.match(/(\d{4,5})$/);
  return m ? m[1] : null;
}

export function slugCardName(name: string): string {
  return name
    .toLowerCase()
    .replace(/®|™|℠/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, '-');
}

export function cardExternalKey(cardName: string, last4: string | null | undefined): string {
  const d = normalizeLast4(last4);
  if (d) return `card:${d}`;
  const slug = slugCardName(cardName) || 'unknown';
  return `name:${slug}`.slice(0, 120);
}

export interface WalletCardCandidate {
  id: string;
  profileId: string | null;
  lastFour: string | null;
  nickname: string | null;
  cardholder: string;
  cardName: string;
}

/**
 * Matches a captured card reading against the user's wallet cards without hardcoding card names.
 * Exact last-4 digits take precedence; when omitted or ambiguous, falls back to normalized product tokens.
 */
export function matchWalletCard(
  walletCards: WalletCardCandidate[],
  cardName: string,
  last4: string | null | undefined,
  profileId?: string | null,
): WalletCardCandidate | null {
  const scoped = profileId
    ? walletCards.filter((w) => w.profileId === profileId || (w.profileId == null && walletCards.length === 1))
    : walletCards;
  const pool = scoped.length ? scoped : walletCards;
  const d = normalizeLast4(last4);
  if (d) {
    const byDigits = pool.filter((w) => normalizeLast4(w.lastFour) === d);
    if (byDigits.length === 1) return byDigits[0];
    if (byDigits.length > 1) {
      const target = slugCardName(cardName);
      const exact = byDigits.find((w) => slugCardName(w.nickname ?? w.cardName) === target);
      if (exact) return exact;
      return byDigits[0];
    }
  }
  const tokens = slugCardName(cardName).split('-').filter((t) => t.length > 2 && !['chase', 'card', 'citi', 'amex', 'capital', 'one', 'wells', 'fargo'].includes(t));
  if (!tokens.length) return null;
  const matches = pool.filter((w) => {
    const cand = slugCardName(w.nickname ?? w.cardName);
    return tokens.every((t) => cand.includes(t));
  });
  return matches.length === 1 ? matches[0] : null;
}

export interface ReconcileCardInput {
  id?: string;
  externalKey: string;
  subType: SubAccountType;
  status: SubAccountStatus;
  active: boolean;
  balance: number;
  capturedAt: Date | null;
  captureSource?: LoyaltyDataSource | null;
}

export interface ReconciliationResult {
  calculatedBalance: number | null;
  reportedBalance: number | null;
  reconciliationDelta: number | null;
  verificationStatus: BalanceVerificationStatus;
  /** Primary balance to show on the parent LoyaltyAccount (always >= 0). */
  effectiveBalance: number;
  activeCardCount: number;
  capturedCardCount: number;
  expectedCardCount: number;
}

export function reconcileAccountBalance(params: {
  strategy: SubAccountStrategy;
  currentBalance: number;
  reportedBalance: number | null;
  subAccounts: ReconcileCardInput[];
  expectedCardCount?: number;
  now?: Date;
  freshnessDays?: number;
}): ReconciliationResult {
  const safeCurrent = Math.max(0, Math.round(params.currentBalance || 0));
  const safeReported = sanitizePoints(params.reportedBalance);
  const cards = params.subAccounts.filter((s) => s.active && s.subType === 'CARD' && s.status !== 'ARCHIVED');

  if (!cards.length || params.strategy === 'NONE') {
    const effective = safeReported ?? safeCurrent;
    return {
      calculatedBalance: null,
      reportedBalance: safeReported,
      reconciliationDelta: null,
      verificationStatus: 'UNVERIFIED',
      effectiveBalance: effective,
      activeCardCount: cards.length,
      capturedCardCount: cards.filter((c) => c.capturedAt != null).length,
      expectedCardCount: Math.max(params.expectedCardCount ?? 0, cards.length),
    };
  }

  if (params.strategy === 'SHARED_POOL_ASSOCIATED') {
    const effective = safeReported ?? safeCurrent;
    return {
      calculatedBalance: null,
      reportedBalance: safeReported,
      reconciliationDelta: null,
      verificationStatus: safeReported != null ? 'MATCHED' : 'UNVERIFIED',
      effectiveBalance: effective,
      activeCardCount: cards.length,
      capturedCardCount: cards.filter((c) => c.capturedAt != null).length,
      expectedCardCount: Math.max(params.expectedCardCount ?? 0, cards.length),
    };
  }

  const nowMs = (params.now ?? new Date()).getTime();
  const staleWindowMs = (params.freshnessDays ?? 30) * 86_400_000;
  const captured = cards.filter((c) => c.capturedAt != null && c.status !== 'UNAVAILABLE');
  const calculatedBalance = cards.reduce((sum, c) => sum + Math.max(0, Math.round(c.balance || 0)), 0);
  const expectedCardCount = Math.max(params.expectedCardCount ?? 0, cards.length);
  const anyStale = captured.some((c) => c.capturedAt && nowMs - c.capturedAt.getTime() > staleWindowMs);

  // If any active wallet card in this ecosystem has not been captured yet (or failed/is stale), mark PARTIAL
  if (captured.length < expectedCardCount || captured.length === 0 || anyStale) {
    const delta = safeReported != null ? calculatedBalance - safeReported : null;
    // Never downgrade a verified higher portal total downward from a partial subset capture; use calculated when higher or no portal total exists.
    const effectiveBalance = safeReported != null && safeReported > calculatedBalance ? safeReported : calculatedBalance;
    return {
      calculatedBalance,
      reportedBalance: safeReported,
      reconciliationDelta: delta,
      verificationStatus: 'PARTIAL',
      effectiveBalance,
      activeCardCount: cards.length,
      capturedCardCount: captured.length,
      expectedCardCount,
    };
  }

  if (safeReported == null) {
    return {
      calculatedBalance,
      reportedBalance: null,
      reconciliationDelta: null,
      verificationStatus: 'MATCHED',
      effectiveBalance: calculatedBalance,
      activeCardCount: cards.length,
      capturedCardCount: captured.length,
      expectedCardCount,
    };
  }

  const reconciliationDelta = calculatedBalance - safeReported;
  const verificationStatus: BalanceVerificationStatus = reconciliationDelta === 0 ? 'MATCHED' : 'MISMATCH';
  // Per OPP-CHASE-UR-001 policy: show calculated total as primary parent balance when mismatched,
  // while exposing reportedBalance and reconciliationDelta for full user transparency.
  return {
    calculatedBalance,
    reportedBalance: safeReported,
    reconciliationDelta,
    verificationStatus,
    effectiveBalance: calculatedBalance,
    activeCardCount: cards.length,
    capturedCardCount: captured.length,
    expectedCardCount,
  };
}
