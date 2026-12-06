/**
 * Bank pages without a credit tracker (Chase, Citi, Capital One and most others): the credits a member can see are the
 * statement credits in the page's activity and pending lists ("UBER ONE CREDIT  −$9.99"). This reads them, and picks
 * which card a page is about from the card numbers it shows. Pure, rule-based, no AI. Card numbers never leave it.
 */
import { parseOfferDate } from './offer-import';
import { hasWords, maskLine, pageLines } from './page-blocks';

export interface SeenCredit {
  /** the line describing it, masked ("UBER ONE CREDIT") */
  description: string;
  amountCents: number;
  /** YYYY-MM-DD when the page shows a date near it */
  date: string | null;
  pending: boolean;
}

const AMT = String.raw`\$\s?((?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2})`;
/** "-$9.99", "−$9.99", "– $9.99", "($9.99)", "$9.99 CR", "$9.99 credit" at the end of a line (or alone on it) */
const CREDIT_AMOUNT = new RegExp(String.raw`(?:^|\s)(?:[-−–]\s?${AMT}|\(${AMT}\)|${AMT}\s*(?:cr|credit)\b)\s*$`, 'i');
const DATE = /\b(?:[A-Z][a-z]{2}\.? \d{1,2},? \d{4}|\d{1,2}\/\d{1,2}\/\d{2,4})\b/;
/** activity lines that are never a benefit's statement credit */
const NOT_CREDIT = /\b(payment|thank you|autopay|transfer|interest|balance|available credit|credit limit|total|minimum|reward redemption|points? redeemed|cash back redeemed|deposit)\b/i;
const NOISE = /^(pending|posted|date|description|amount|category|details|see all|view all|show more|recent activity|activity|transactions?)$/i;

const cents = (s: string) => Math.round(Number(s.replace(/,/g, '')) * 100);
const dateOf = (s: string) => {
  const m = DATE.exec(s);
  const d = m ? parseOfferDate(m[0]) : null;
  return d ? d.toISOString().slice(0, 10) : null;
};

/** The statement credits a page's activity shows, newest first as on the page (at most 40). */
export function seenCredits(text: string): SeenCredit[] {
  const lines = pageLines(text);
  const out: SeenCredit[] = [];
  let pendingSection = false;
  for (let i = 0; i < lines.length && out.length < 40; i++) {
    const l = lines[i];
    if (/^pending\b/i.test(l) && l.length < 30) pendingSection = true;
    if (/^(posted|recent activity|activity)\b/i.test(l) && l.length < 30) pendingSection = false;
    const m = CREDIT_AMOUNT.exec(l);
    if (!m) continue;
    const amountCents = cents(m[1] ?? m[2] ?? m[3]);
    // the description: the rest of this line, else the nearest line above with words (not a date, a label or an amount)
    let desc = l.slice(0, m.index).replace(DATE, ' ').replace(/\s+/g, ' ').trim();
    let date = dateOf(l);
    for (let j = i - 1; j >= Math.max(0, i - 4) && (!hasWords(desc) || !date); j--) {
      const up = lines[j];
      if (CREDIT_AMOUNT.test(up)) break;
      if (!date) date = dateOf(up);
      const words = up.replace(DATE, ' ').trim();
      if (!hasWords(desc) && hasWords(words) && !NOISE.test(words) && !/\$\s?\d/.test(words)) desc = words;
    }
    if (!hasWords(desc) || NOT_CREDIT.test(desc)) continue;
    out.push({ description: maskLine(desc).slice(0, 80), amountCents, date, pending: pendingSection || /\bpending\b/i.test(l) });
  }
  return out;
}

/**
 * Which of the member's cards a page is about, from every card number it shows (pageDigits): the only card any of
 * them matches; else, when several match (a dashboard listing every account), the first one shown after a heading
 * for what is being read (offers, benefits); else none. Compared on the last 4 digits.
 */
export function cardFromDigits<T extends { id: string; lastFour: string | null }>(cards: readonly T[], found: Array<{ digits: string; line: number }>, lines: string[], heading: RegExp): T | null {
  const match = (d: string) => cards.filter((c) => !!c.lastFour && (c.lastFour.endsWith(d.slice(-4)) || d.endsWith(c.lastFour.slice(-4))));
  const hits = found.map((f) => ({ ...f, cards: match(f.digits) })).filter((f) => f.cards.length === 1);
  const distinct = [...new Set(hits.map((h) => h.cards[0].id))];
  if (distinct.length === 1) return hits[0].cards[0];
  if (!distinct.length) return null;
  const at = lines.findIndex((l) => heading.test(l));
  if (at < 0) return null;
  return hits.find((h) => h.line >= at)?.cards[0] ?? null;
}
