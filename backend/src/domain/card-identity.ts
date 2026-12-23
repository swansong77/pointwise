/**
 * Whether a name on a rewards page is a card, and which program a reward label belongs to (pure, no imports: LoyaltySync
 * uses a copy of this file through loyaltysync/scripts/sync-core.js).
 */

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

export function inferProgramCodeFromLabel(text: string | null | undefined): { programCode?: string; unit?: 'points' | 'miles' } {
  if (!text) return {};
  for (const p of REWARD_LABEL_PATTERNS) {
    if (p.re.test(text)) return { programCode: p.programCode, unit: p.unit };
  }
  if (/\bmiles?\b/i.test(text)) return { unit: 'miles' };
  if (/\b(?:pts|points?)\b/i.test(text)) return { unit: 'points' };
  return {};
}

export type CardIdentityFailureReason =
  | 'GENERIC_LABEL'
  | 'MERCHANT_OR_TRANSACTION'
  | 'HOLDER_NAME'
  | 'INVALID_FORMAT';

/** Whether a name carries a word that card products use. */
export const looksLikeCardProduct = (name: string): boolean => CARD_PRODUCT_KEYWORD_RE.test(tidyCardLabel(name)) || /^card\s+(?:••|\.\.\.|ending\s+in\s+)\d{4,5}$/i.test(name.trim());

const GENERIC_NON_CARD_RE = /^(?:total|combined|all|hi|hello|welcome|mr\.?|ms\.?|mrs\.?|account|balance|available|rewards|points|miles|summary|statement|payment|minimum due|activity|transactions?|recent activity)$/i;
const MERCHANT_TOKEN_RE = /\b(?:wal[-\s]?mart|sam'?s\s*club|costco|amazon(?:\.com)?|amzn|target|shell|exxon|chevron|mobil|sunoco|bp|starbucks|dunkin|mcdonald'?s|chipotle|home\s*depot|lowe'?s|best\s*buy|whole\s*foods|trader\s*joe'?s|kroger|publix|safeway|albertsons|cvs|walgreens|rite\s*aid|uber(?:\s*eats)?|lyft|doordash|grubhub|instacart|netflix|spotify|hulu|disney\+?|apple\.com|google\s*\*|paypal\s*\*|sq\s*\*|tst\*|sp\s+[a-z]|pos\s+|ach\s+|purchase|merchant|earning\s+on)\b/i;
const CARD_PRODUCT_KEYWORD_RE = /\b(?:card|visa|mastercard|amex|american\s+express|chase|sapphire|freedom|ink|citi|strata|diamond|simplicity|costco\s+anywhere|custom\s+cash|double\s+cash|thankyou|aadvantage|capital\s+one|venture|quicksilver|savor|spark|wells\s+fargo|autograph|active\s+cash|reflect|attune|bilt|bank\s+of\s+america|customized\s+cash|unlimited\s+cash|premium\s+rewards|us\s+bank|altitude|discover|reserve|preferred|unlimited|flex|select|elite|premier|business|world|explorer|quest|united|delta|skymiles|bonvoy|honors|hyatt|ihg|one\s+rewards|southwest|alaska|jetblue|aeroplan)\b/i;
/** Page wording around a purchase in an activity list; screen-reader text is often glued to the merchant ("detailsWAL-MART"). */
const ACTIVITY_COPY_RE = /\b(?:show|hide|view|see)\s+(?:more|less|all)\b|transaction\s+details|(?:recent|points?)\s+(?:points?\s+)?activity/i;

/** Places that share a brand with a card: "DELTA AIR LINES" and "HYATT REGENCY" are purchases, "Delta SkyMiles Gold Card" is not. */
const PLACE_RE = /\b(?:air|air\s?lines?|airways|hotels?|resorts?|inn|suites?|regency|place|rentals?|market|stores?|pharmacy|restaurant|grill|cafe|coffee|pizza|foods?|gas|fuel|parking|online|\.com)\b/i;
const CARD_WORD_RE = /\b(?:card|visa|mastercard|amex|american\s+express|aadvantage|aviator|skymiles|mileageplus|aeroplan|bonvoy|honors|signature|infinite)\b/i;

/** The name without a card picker's own label, and with glued words apart. */
export function tidyCardLabel(raw: string): string {
  return raw
    .replace(/([a-z])([A-Z]{2,})/g, '$1 $2')
    .replace(/^\s*(?:choose|select|switch)\s+(?:an?\s+|your\s+)?(?:account|card)s?\s*:?\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}
const TX_ROW_DATE_OR_MONEY_RE = /(?:\$\s*\d[\d,]*\.\d{2}|\b(?:0?[1-9]|1[0-2])\/(?:0?[1-9]|[12]\d|3[01])(?:\/\d{2,4})?\b|\+\s*\d[\d,]*\s*(?:pts|points?|miles?)\b)/i;

/**
 * Validates whether a captured card name looks like a real card product rather than a merchant,
 * transaction row, generic label, or household/account-holder surname.
 */
export function validateCardIdentityCandidate(
  rawCardName: string | null | undefined,
  opts: { holderNames?: Array<string | null | undefined>; rawContext?: string | null } = {},
): { ok: true } | { ok: false; reason: CardIdentityFailureReason } {
  const name = tidyCardLabel(rawCardName ?? '');
  if (ACTIVITY_COPY_RE.test(name) || (PLACE_RE.test(name) && !CARD_WORD_RE.test(name))) return { ok: false, reason: 'MERCHANT_OR_TRANSACTION' };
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
    // Bare single-token uppercase strings (e.g. "DOE", "SMITH") without card keywords are not card product names
    const words = normalizedName.split(' ').filter(Boolean);
    if (words.length <= 1) return { ok: false, reason: 'HOLDER_NAME' };
  }

  return { ok: true };
}
