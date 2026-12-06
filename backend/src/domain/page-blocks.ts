/**
 * The first layer of reading a bank's credits or offers page (the visible text the Cards extension reads on the
 * member's click): lines, classified. Banks put one thing per element, so a credit or an offer spans several lines
 * (title, amounts, description, expiry); the parsers group them using what this file tells them. Pure, no AI.
 */
import type { PageHints } from './issuer-page-hints';

export const MONEY = /\$\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{2}))?/g;
export const toCents = (whole: string, frac?: string) => Number(whole.replace(/,/g, '')) * 100 + (frac ? Number(frac) : 0);
export const amountsIn = (s: string) => [...s.matchAll(MONEY)].map((m) => toCents(m[1], m[2]));

/** Lines of the page: one per element; "a | b" separators split too; whitespace collapsed; empty lines dropped. */
export function pageLines(text: string): string[] {
  return text
    .split(/\r?\n|\s\|\s/)
    .map((l) => unglue(l.replace(/[   ]/g, ' ').replace(/\s+/g, ' ').trim()))
    .filter(Boolean);
}

const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
const PROGRESS_WORD = '(?:earned|spent|used|remaining|left|available|to\\s?go)';
/**
 * Banks render "$0", "Earned" and "Dec" as separate inline elements with no space between them, so a page's text can
 * read "$0EarnedDec", "$25To Go", "$3,150spent" or "Earned this Year:$250". This puts the spaces back, only around
 * amounts and the progress words, so names such as "DoorDash" stay as they are.
 */
export function unglue(line: string): string {
  return line
    .replace(new RegExp(`(\\$\\s?\\d[\\d,]*(?:\\.\\d{1,2})?)(?=${PROGRESS_WORD})`, 'gi'), '$1 ')
    .replace(new RegExp(`\\b(earned|spent|used)(?=${MONTH}(?:\\s*[-–]\\s*${MONTH})?(?:[^a-z]|$)|this\\b|to\\b)`, 'gi'), '$1 ')
    .replace(/\bto(?=go\b)/gi, 'to ')
    .replace(/:(?=\$)/g, ': ')
    .replace(/(\d)(of\s+\d+\s+visits?)/gi, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Digit runs longer than 5 are removed (no card or account number ever leaves a parser); at most 200 characters. */
export const maskLine = (s: string) => s.replace(/\d[\d -]{4,}\d/g, (m) => (m.replace(/\D/g, '').length > 5 ? '…' : m)).slice(0, 200);

const norm = (s: string) => s.toLowerCase().replace(/[®™℠*]/g, '').replace(/\s+/g, ' ').trim();

/** "Credit Earned (6)" → "credit earned"; any short line ending in "(N)" is a header too. Null when not a header. */
export function headerOf(line: string, hints: PageHints): string | null {
  const l = norm(line);
  if (l.length > 48) return null;
  const counted = /^(.+?)\s*\(\d{1,3}\)$/.exec(l);
  const base = counted ? counted[1] : l;
  if (hints.headers.includes(base) || ((hints.added.includes(base) || hints.available.includes(base)) && !hints.noise.includes(base))) return base;
  // "Spend Progress (2)": a few words and a count, no amount
  if (counted && !/\$|\d{2,}/.test(base) && base.split(' ').length <= 5) return base;
  return null;
}

/** Buttons, badges, the card's own header (product + masked digits) and similar lines that are never content. */
export function isNoise(line: string, hints: PageHints): boolean {
  const l = norm(line).replace(/[›»>✓✔+]+$/g, '').replace(/^[✓✔+]\s*/, '').trim();
  if (!l || l.length < 2) return true;
  if (hints.noise.includes(l)) return true;
  // the card selector, e.g. "Platinum Card ••••31009", and points balances
  if (/[•·*]{2,}\s?\d{4,5}\b/.test(line) || /(?:x{2,}|X{2,})[\s-]?\d{4,5}\b/.test(line)) return true;
  if (/^(membership rewards|ultimate rewards|thankyou|points balance|available credit|current balance|statement balance|payment due|minimum payment)\b/i.test(l)) return true;
  if (/^saved from offers\b/i.test(l)) return true;
  return false;
}

/** Which kind of offer section a header is: on the card already, or available to add. */
export function sectionKind(header: string | null, hints: PageHints): 'added' | 'available' | null {
  if (!header) return null;
  if (hints.added.includes(header)) return 'added';
  if (hints.available.includes(header)) return 'available';
  return null;
}

/** A sentence (description, terms) rather than a name: long, ends with a full stop, or starts like one. */
export const isSentence = (line: string) => line.length > 90 || /[.!]$/.test(line) || /^(receive|get|spend|earn|enjoy|you|your|use|pay|book|enroll|make|congratulations|eligible|terms|offer|valid|limit|plus|and|or|with|when|each|up to|this|the)\b/i.test(line);

export const hasWords = (s: string) => (s.match(/[A-Za-z]/g) ?? []).length >= 3;
