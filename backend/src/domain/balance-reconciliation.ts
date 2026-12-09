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
  rewardUnit?: string | null;
  fallbackProgramCode: string;
  aliases: Record<string, string>;
}): string {
  const inferred = canonicalProgramCode(params.inferredProgramCode, params.aliases);
  if (inferred) return inferred;
  const walletCode = canonicalProgramCode(params.walletCurrencyCode, params.aliases);
  if (walletCode) return walletCode;
  const fallback = canonicalProgramCode(params.fallbackProgramCode, params.aliases) || params.fallbackProgramCode.toUpperCase();
  // Guard: never merge a Citi "Total Available Miles" co-brand card balance into Citi ThankYou Points
  if (fallback === 'CITI_TYP' && params.rewardUnit?.toLowerCase() === 'miles') {
    return 'AA_AADVANTAGE';
  }
  return fallback;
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
  sourceRef?: string | null;
  holderName?: string | null;
}

export type CardIdentityFailureReason =
  | 'GENERIC_LABEL'
  | 'MERCHANT_OR_TRANSACTION'
  | 'HOLDER_NAME'
  | 'INVALID_FORMAT';

const GENERIC_NON_CARD_RE = /^(?:total|combined|all|hi|hello|welcome|mr\.?|ms\.?|mrs\.?|account|balance|available|rewards|points|miles|summary|statement|payment|minimum due|activity|transactions?|recent activity)$/i;
const MERCHANT_TOKEN_RE = /\b(?:wal[-\s]?mart|sam'?s\s*club|costco|amazon(?:\.com)?|amzn|target|shell|exxon|chevron|mobil|sunoco|bp|starbucks|dunkin|mcdonald'?s|chipotle|home\s*depot|lowe'?s|best\s*buy|whole\s*foods|trader\s*joe'?s|kroger|publix|safeway|albertsons|cvs|walgreens|rite\s*aid|uber(?:\s*eats)?|lyft|doordash|grubhub|instacart|netflix|spotify|hulu|disney\+?|apple\.com|google\s*\*|paypal\s*\*|sq\s*\*|tst\*|sp\s+[a-z]|pos\s+|ach\s+|purchase|merchant|earning\s+on)\b/i;
const CARD_PRODUCT_KEYWORD_RE = /\b(?:card|visa|mastercard|amex|american\s+express|chase|sapphire|freedom|ink|citi|strata|diamond|simplicity|costco\s+anywhere|custom\s+cash|double\s+cash|thankyou|aadvantage|capital\s+one|venture|quicksilver|savor|spark|wells\s+fargo|autograph|active\s+cash|reflect|attune|bilt|bank\s+of\s+america|customized\s+cash|unlimited\s+cash|premium\s+rewards|us\s+bank|altitude|discover|reserve|preferred|unlimited|flex|select|elite|premier|business|world|explorer|quest|club|united|delta|skymiles|bonvoy|honors|hyatt|ihg|one\s+rewards|southwest|alaska|jetblue|aeroplan)\b/i;
const TX_ROW_DATE_OR_MONEY_RE = /(?:\$\s*\d[\d,]*\.\d{2}|\b(?:0?[1-9]|1[0-2])\/(?:0?[1-9]|[12]\d|3[01])(?:\/\d{2,4})?\b|\+\s*\d[\d,]*\s*(?:pts|points?|miles?)\b)/i;

/**
 * Validates whether a captured card name looks like a real card product rather than a merchant,
 * transaction row, generic label, or household/account-holder surname.
 */
export function validateCardIdentityCandidate(
  rawCardName: string | null | undefined,
  opts: { holderNames?: Array<string | null | undefined>; rawContext?: string | null } = {},
): { ok: true } | { ok: false; reason: CardIdentityFailureReason } {
  const name = (rawCardName ?? '').replace(/\s+/g, ' ').trim();
  if (name.length < 3) return { ok: false, reason: 'INVALID_FORMAT' };
  if (/^card\s+(?:••|\.\.\.|ending\s+in\s+)\d{4,5}$/i.test(name)) return { ok: true };
  if (GENERIC_NON_CARD_RE.test(name)) return { ok: false, reason: 'GENERIC_LABEL' };

  const hasCardKeyword = CARD_PRODUCT_KEYWORD_RE.test(name);
  if (MERCHANT_TOKEN_RE.test(name) && !/costco\s+anywhere|amazon\s+prime\s+(?:visa|rewards|store)|target\s+circle\s+card|walmart\s+(?:rewards|onepay)/i.test(name)) {
    return { ok: false, reason: 'MERCHANT_OR_TRANSACTION' };
  }
  if (opts.rawContext && TX_ROW_DATE_OR_MONEY_RE.test(opts.rawContext) && !hasCardKeyword) {
    return { ok: false, reason: 'MERCHANT_OR_TRANSACTION' };
  }

  const normalizedName = name.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!hasCardKeyword) {
    const holderTokens = new Set<string>();
    for (const h of opts.holderNames ?? []) {
      const clean = (h ?? '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
      if (!clean) continue;
      if (clean.length >= 3) holderTokens.add(clean);
      for (const part of clean.split(' ')) {
        if (part.length >= 3) holderTokens.add(part);
      }
    }
    if (holderTokens.has(normalizedName)) return { ok: false, reason: 'HOLDER_NAME' };
    // Bare single-token uppercase strings (e.g. "JANG", "SMITH") without card keywords are not card product names
    const words = normalizedName.split(' ').filter(Boolean);
    if (words.length <= 1) return { ok: false, reason: 'HOLDER_NAME' };
  }

  return { ok: true };
}

/**
 * Matches a captured card reading against the user's wallet cards without hardcoding card names.
 * Priority 1: issuer/provider account ID (`sourceRef`)
 * Priority 2: exact last-4 digits (disambiguated by profile + normalized product title)
 * Priority 3: authoritative card product name (rejected if candidate fails identity validation)
 */
export function matchWalletCard(
  walletCards: WalletCardCandidate[],
  cardName: string,
  last4: string | null | undefined,
  profileId?: string | null,
  providerAccountId?: string | null,
): WalletCardCandidate | null {
  const scoped = profileId
    ? walletCards.filter((w) => w.profileId === profileId || (w.profileId == null && walletCards.length === 1))
    : walletCards;
  const pool = scoped.length ? scoped : walletCards;

  // Priority 1: Internal provider / issuer account ID
  const pid = (providerAccountId ?? '').trim();
  if (pid) {
    const byPid = pool.filter((w) => w.sourceRef && w.sourceRef.trim() === pid);
    if (byPid.length === 1) return byPid[0];
  }

  // Priority 2: Last 4/5 digits
  const d = normalizeLast4(last4);
  if (d) {
    const byDigits = pool.filter((w) => normalizeLast4(w.lastFour) === d);
    if (byDigits.length === 1) return byDigits[0];
    if (byDigits.length > 1) {
      const target = slugCardName(cardName);
      const exact = byDigits.find((w) => slugCardName(w.cardName) === target || slugCardName(w.nickname ?? '') === target);
      if (exact) return exact;
      return byDigits[0];
    }
  }

  // Priority 3: Normalized product tokens (never match merchants or holder names by name)
  if (!validateCardIdentityCandidate(cardName).ok) return null;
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
    // Never downgrade an existing higher verified total or portal total downward from a partial switcher capture.
    const effectiveBalance = Math.max(safeReported ?? 0, calculatedBalance, safeCurrent);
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
