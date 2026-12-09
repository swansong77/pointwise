/**
 * An issuer's offers page (the visible text the Cards extension reads on the member's click) → merchant offers.
 * Pure, rule-based, no AI. Pasted and emailed offers (one per line) keep using offer-import.ts parseOfferText; this
 * reads a page, where one offer spans several lines:
 *
 *   American Express:  [NEW] · "Nordstrom - Special Amex Offer" · "Spend $200 or more, earn $50 back" · "Expires 12/31/26"
 *                      "Added to Card (20)": "Ooma - Internet Phone Service" · "Expires 12/11/26" (no terms shown)
 *   other banks:       merchant · terms (· expiry), or terms first then the merchant, or "Merchant: terms" on one line
 *
 * Whether an offer is already on the card comes from the section it is under ("Added to Card", "Enrolled",
 * "Activated", "Selected"…) or an "Added" badge in its block. Cross-sell banners for the bank's own products (a new
 * card, checking, savings, loans, "Add an Additional Card Member") are dropped and counted.
 */
import { pageHintsFor, type PageHints } from './issuer-page-hints';
import { parseOfferDate, parseOfferLine, type ParsedOffer } from './offer-import';
import { headerOf, isNoise, maskLine, pageLines, sectionKind } from './page-blocks';

export interface PageOffer extends ParsedOffer {
  /** on the card already (its section or badge says so) */
  enrolled: boolean;
  section: string | null;
  /** "up to 10 times (total of $200)" */
  maxRedemptions: number | null;
  maxTotalCents: number | null;
  /** false when the page showed only the merchant and expiry (collapsed "Added to Card" items) */
  termsShown: boolean;
  /** masked raw offer terms text preserved for display & review */
  terms: string | null;
}

export interface OfferDiagnostics {
  textLength: number;
  lines: number;
  sections: string[];
  /** offer-shaped groups of lines seen */
  blocks: number;
  /** the bank's own product banners dropped */
  crossSells: number;
  /** terms that did not end up in an offer (masked, at most 5) */
  unread: string[];
  /** looks like a benefits/credits page rather than offers */
  creditsPage: boolean;
}

const EXPIRY = /^(?:expires?|exp\.?|ends?|offer ends|valid (?:through|thru|until)|use by|enroll by)\b[:\s]*(.*)$/i;
/** "4d left", "12 days left" (Chase) */
const DAYS_LEFT = /^(\d{1,3}\s*d(?:ays?)?\s+left)$/i;
const ADDED_BADGE = /^[✓✔]?\s*(added|added to card|enrolled|activated|selected|saved to card)\s*[✓✔]?$/i;
const TERMS = [
  /\b(spend|earn|get|receive|save|enjoy)\b[^.]*?(\$\s?\d|\d+(?:\.\d+)?\s*%|\d[\d,]*\s*(?:bonus\s+)?(?:points|miles|pts)\b)/i,
  /\d+(?:\.\d+)?\s*%\s*(?:back|cash ?back|off)\b/i,
  /\$\s?\d[\d,]*(?:\.\d{2})?\s*(?:back|off|cash ?back|statement credit)\b/i,
];
const isTerms = (l: string) => TERMS.some((r) => r.test(l));
/** the bank's own products, not a merchant offer */
const PRODUCT = /\b(card ?members?|additional card|credit card|charge card|(?:plus|gold|platinum|green|blue|cash|business|rewards|travel)\s+card|checking|savings|loans?|line of credit|pre-?approved|welcome offer|apply (?:now|today)|annual fee|refer a friend|travel more confidently|insurance|mortgage|personal loan)\b/i;
const POINTS_ONLY = /\b\d[\d,]*\s*(?:bonus\s+)?(?:points|miles)\b/i;

function cleanMerchant(s: string): string {
  return s
    .replace(/\s*[-–—]\s*special (?:amex |american express |card ?member )?offer\b.*$/i, '')
    .replace(/[®™℠]/g, '')
    .replace(/^[✓✔•·\s]+|[\s:–—-]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

function expiryOf(rest: string, now: Date): Date | null {
  const d = parseOfferDate(rest);
  if (d) return d;
  const day = (n: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + n));
  const m = /\bin\s+(\d{1,3})\s+days?\b/i.exec(rest) ?? /^(\d{1,3})\s*d(?:ays?)?\s+left\b/i.exec(rest);
  if (m) return day(Number(m[1]));
  if (/\btoday\b/i.test(rest)) return day(0);
  if (/\btomorrow\b/i.test(rest)) return day(1);
  return null;
}

interface Group {
  entries: Array<{ kind: 'cand' | 'terms'; text: string }>;
  expiry: Date | null;
  sawExpiry: boolean;
  added: boolean;
  section: string | null;
}

export function parseOfferPage(text: string, opts: { issuerCode?: string | null; hints?: PageHints; now?: Date; max?: number } = {}): { offers: PageOffer[]; diagnostics: OfferDiagnostics } {
  const hints = opts.hints ?? pageHintsFor(opts.issuerCode);
  const now = opts.now ?? new Date();
  const max = opts.max ?? 300;
  const lines = pageLines(text);
  // a benefits page ("$25 To Go", "Earned this Year") also has "Receive up to $25 back…" lines: there, only an offer with
  // an expiry counts
  const progressLines = lines.filter((l) => /\bto go\b|^earned this year|\bearned (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(l)).length;
  const sections: string[] = [];
  const offers: PageOffer[] = [];
  const unread: string[] = [];
  let crossSells = 0;
  let blocks = 0;
  let section: string | null = null;
  let cur: Group | null = null;
  /** the previous line closed an offer (its expiry), so a badge now belongs to it */
  let justEmitted = false;
  const fresh = (): Group => ({ entries: [], expiry: null, sawExpiry: false, added: false, section });

  const emit = (o: PageOffer) => {
    if (offers.length < max) offers.push(o);
  };

  const flush = () => {
    const g = cur;
    cur = null;
    if (!g || !g.entries.length) return;
    blocks++;
    const firstTerms = g.entries.findIndex((e) => e.kind === 'terms');
    const cands = g.entries.map((e, i) => ({ ...e, i })).filter((e) => e.kind === 'cand');
    let merchantAt = -1;
    if (firstTerms < 0) merchantAt = cands.length ? cands[cands.length - 1].i : -1;
    else {
      const before = cands.filter((c) => c.i < firstTerms);
      merchantAt = before.length ? before[before.length - 1].i : (cands.find((c) => c.i > firstTerms)?.i ?? -1);
    }
    // lines before the merchant that never got terms or an expiry: banners
    const orphans = cands.filter((c) => c.i < merchantAt && (firstTerms < 0 || c.i < firstTerms));
    crossSells += orphans.length;
    const terms = g.entries.filter((e) => e.kind === 'terms').map((e) => e.text);
    const merchantRaw = merchantAt >= 0 ? g.entries[merchantAt].text : '';
    const merchant = cleanMerchant(merchantRaw);
    const all = [merchantRaw, ...terms].join(' ');
    const termsText = terms.join(' ');
    const parsed = terms.length ? parseOfferLine(`X: ${termsText}`) : null;
    const reward = !!parsed && !parsed.issues.includes('reward not found');
    const productish = PRODUCT.test(all);
    const pointsBanner = reward && parsed!.offerType === 'POINTS_BONUS' && parsed!.minSpendCents == null && POINTS_ONLY.test(termsText);
    if (!merchant || merchant.length < 2) {
      if (terms.length) unread.push(...terms.map((t) => maskLine(t).slice(0, 100)));
      return;
    }
    if (!g.sawExpiry && (productish || pointsBanner || !reward || progressLines >= 2)) {
      crossSells++;
      return;
    }
    const enrolled = g.added || sectionKind(g.section, hints) === 'added';
    const redemptions = /\bup to\s+(\d{1,3})\s+times\b/i.exec(termsText);
    const total = /\btotal of\s+\$\s?([\d,]+(?:\.\d{2})?)/i.exec(termsText);
    const base = parsed ?? parseOfferLine('X: none')!;
    emit({
      ...base,
      merchantText: merchant,
      offerType: reward ? base.offerType : 'STATEMENT_CREDIT',
      valueCents: reward ? base.valueCents : 0,
      percent: reward ? base.percent : null,
      maxRewardCents: reward ? base.maxRewardCents : null,
      points: reward ? base.points : null,
      minSpendCents: reward ? base.minSpendCents : null,
      endsAt: g.expiry,
      raw: maskLine(terms.length ? `${merchant}: ${termsText}` : merchant),
      issues: reward ? [] : ['terms not shown'],
      enrolled,
      section: g.section,
      maxRedemptions: redemptions ? Number(redemptions[1]) : null,
      maxTotalCents: total ? Math.round(Number(total[1].replace(/,/g, '')) * 100) : null,
      termsShown: reward,
      terms: terms.length ? maskLine(termsText).slice(0, 600) : null,
    });
  };

  for (const l of lines) {
    // a bare "Added" / "Enrolled" (no count) is the badge of the offer it sits in, or of the one that just ended
    if (ADDED_BADGE.test(l) && !/\(\d+\)/.test(l)) {
      if (cur?.entries.length) cur.added = true;
      else if (justEmitted && offers.length) offers[offers.length - 1].enrolled = true;
      continue;
    }
    justEmitted = false;
    const h = headerOf(l, hints);
    if (h) {
      flush();
      section = h;
      if (!sections.includes(h)) sections.push(h);
      continue;
    }
    if (isNoise(l, hints)) continue;
    const exp = EXPIRY.exec(l) ?? DAYS_LEFT.exec(l);
    if (exp && l.length < 60) {
      if (cur) {
        cur.expiry = expiryOf(exp[1], now);
        cur.sawExpiry = true;
        const n = offers.length;
        flush();
        justEmitted = offers.length > n;
      }
      continue;
    }
    // "Merchant: terms" on one line (and not a terms sentence that merely holds a colon)
    if (!isTerms(l.split(/:|\s[-–—]\s/)[0])) {
      const one = parseOfferLine(l);
      if (one && one.merchantText && !one.issues.some((x) => x !== 'no expiry date') && !PRODUCT.test(l)) {
        flush();
        blocks++;
        emit({ ...one, merchantText: cleanMerchant(one.merchantText), raw: maskLine(one.raw), enrolled: sectionKind(section, hints) === 'added', section, maxRedemptions: null, maxTotalCents: null, termsShown: true, terms: maskLine(one.raw).slice(0, 600) });
        continue;
      }
    }
    if (isTerms(l)) {
      if (cur && cur.entries.some((e) => e.kind === 'terms') && cur.entries.some((e) => e.kind === 'cand')) flush();
      cur ??= fresh();
      cur.entries.push({ kind: 'terms', text: l });
      continue;
    }
    if (l.length > 120) continue; // a paragraph of fine print
    if (cur && cur.entries.some((e) => e.kind === 'terms') && cur.entries.some((e) => e.kind === 'cand')) flush();
    cur ??= fresh();
    cur.entries.push({ kind: 'cand', text: l });
  }
  flush();

  const creditsPage = progressLines >= 2 || sections.some((s) => /credit|spend progress|completed benefits/.test(s));
  return { offers, diagnostics: { textLength: text.length, lines: lines.length, sections, blocks, crossSells, unread: unread.slice(0, 5), creditsPage } };
}
