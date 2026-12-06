/**
 * Which of a card's PointWise benefits a credit read from the issuer's page is (Cards extension). Pure.
 *
 * Banks and PointWise name the same credit differently: "Lodging Credit" is PointWise's "Hotel credit (Fine Hotels +
 * Resorts / Hotel Collection)", "Airline Fee credit" is "Airline incidental fee credit", "Walmart+ Monthly Membership
 * Credit" is "Walmart+ membership credit". Names are compared after dropping filler words and parenthetical text and
 * applying a few synonyms; every significant word of the shorter name must be in the longer one, so "Uber One" never
 * matches "Uber Cash". Values are compared per year (monthly ×12, quarterly ×4, half-yearly ×2) within 35%, so a
 * $25-a-month credit matches a page that says "$300 … Credit".
 */

export type BenefitPeriodName = 'MONTHLY' | 'QUARTERLY' | 'SEMIANNUAL' | 'ANNUAL' | 'MULTI_YEAR' | 'ONE_TIME' | 'CUSTOM';

export const PER_YEAR: Record<BenefitPeriodName, number> = { MONTHLY: 12, QUARTERLY: 4, SEMIANNUAL: 2, ANNUAL: 1, MULTI_YEAR: 1, ONE_TIME: 1, CUSTOM: 1 };
const UNIT_PER_YEAR = { MONTH: 12, QUARTER: 4, HALF: 2, YEAR: 1 } as const;

/** filler words that never tell two credits apart */
const FILLER = new Set(['credit', 'credits', 'benefit', 'benefits', 'incidental', 'membership', 'memberships', 'statement', 'the', 'and', 'for', 'of', 'your', 'card', 'annual', 'monthly', 'quarterly', 'yearly', 'semiannual', 'semi', 'back', 'up', 'to', 'with', 'a', 'an', 'program', 'purchase', 'purchases']);

/** synonyms, applied to the lower-cased name before splitting into words */
const SYNONYMS: Array<[RegExp, string]> = [
  [/\blodging\b|\bfine hotels?\s*(?:\+|and|&)?\s*resorts?\b|\bfhr\b|\bhotel collection\b|\bthc\b/g, 'hotel'],
  [/\bclear\s*plus\b/g, 'clear+'],
  [/\bairline fee\b/g, 'airline'],
  [/\bairline incidental fee\b/g, 'airline'],
  [/\bstreaming\b/g, 'entertainment'],
  [/\bsaks fifth avenue\b/g, 'saks'],
  [/\bglobal entry\s*(?:\/|or)\s*tsa\s*pre-?check\b|\bglobal entry\b|\btsa\s*pre-?check\b/g, 'trusted traveler'],
  [/\bdoordash\b|\bdash ?pass\b/g, 'doordash'],
  [/\bcapital one travel\b/g, 'travel'],
];

/** "Hotel credit (Fine Hotels + Resorts / Hotel Collection)" → {hotel}; "$300 Digital Entertainment Credit" → {digital, entertainment}. */
export function nameWords(name: string): Set<string> {
  let s = name
    .toLowerCase()
    .replace(/\((?:formerly|previously|until|platinum)[^)]*\)/g, ' ')
    .replace(/[®™℠’']/g, '')
    .replace(/\$\s?[\d,]+(?:\.\d{2})?/g, ' ');
  // a parenthetical that only explains (the program behind a hotel credit) adds no words
  s = s.replace(/\([^)]*\)/g, (m) => (/hotel|resort|collection/.test(m) ? ' ' : m));
  for (const [re, to] of SYNONYMS) s = s.replace(re, to);
  return new Set(
    s
      .replace(/[^a-z0-9+ ]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 1 && !FILLER.has(w)),
  );
}

/** 0 when the names are different credits; higher is closer (100 = the same words). */
export function nameScore(a: string, b: string): number {
  const x = nameWords(a);
  const y = nameWords(b);
  if (!x.size || !y.size) return 0;
  const [small, big] = x.size <= y.size ? [x, y] : [y, x];
  for (const w of small) if (!big.has(w)) return 0;
  return small.size === big.size ? 100 : 50 + small.size * 5 - (big.size - small.size);
}

export interface PageCaps {
  periodCapCents?: number | null;
  annualCapCents?: number | null;
  periodUnit?: 'MONTH' | 'QUARTER' | 'HALF' | 'YEAR' | null;
  totalCents?: number | null;
}

/** What the page says the credit is worth a year, or null when it shows no cap. */
export function pageYearCents(c: PageCaps): number | null {
  if (c.annualCapCents) return c.annualCapCents;
  if (c.periodCapCents && c.periodUnit) return c.periodCapCents * UNIT_PER_YEAR[c.periodUnit];
  return null;
}

/** Same credit by value: per year within 35% (a benefit worth nothing, or a page without a cap, always passes). */
export function valuesAgree(c: PageCaps, b: { amountPerPeriodCents: number; period: BenefitPeriodName }): boolean {
  const page = pageYearCents(c);
  const mine = b.amountPerPeriodCents * PER_YEAR[b.period];
  if (!page || !mine) return true;
  return Math.abs(page - mine) <= 0.35 * Math.max(page, mine);
}

/** The best benefit for a page credit: same name (with synonyms) and a value that agrees; null when none does. */
export function matchBenefit<T extends { id: string; name: string; amountPerPeriodCents: number; period: BenefitPeriodName }>(item: { name: string } & PageCaps, benefits: readonly T[]): T | null {
  let best: { b: T; s: number } | null = null;
  for (const b of benefits) {
    const s = nameScore(item.name, b.name);
    if (!s || !valuesAgree(item, b)) continue;
    if (!best || s > best.s) best = { b, s };
  }
  return best?.b ?? null;
}
