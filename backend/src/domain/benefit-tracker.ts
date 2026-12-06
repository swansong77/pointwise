/**
 * An issuer's benefit tracker page (the visible text the Cards extension reads on the member's click) → credit
 * progress items. Pure, rule-based, no AI.
 *
 * Issuers show credit progress in a handful of shapes, all handled here generically:
 *   "$50 of $100 used", "$50.00 of $100.00 earned", "Earned $10 of $15", "$35 remaining", "$35 left of $100",
 *   "$65 available of $100", "Uber Cash: $15 available", "Used $20 / $50".
 * The credit's name is the words on the same line, else the nearest line above that has words and no amount.
 * Card numbers never appear in the output.
 */

export interface TrackerItem {
  name: string;
  /** used so far this period */
  usedCents: number | null;
  /** the period's total */
  totalCents: number | null;
  /** what is left this period */
  remainingCents: number | null;
  /** the line it was read from (masked: digits runs longer than 5 are removed) */
  line: string;
}

const MONEY = /\$\s?(\d{1,3}(?:,\d{3})*|\d+)(?:\.(\d{2}))?/g;
const USED = /\b(used|spent|earned|redeemed|applied|received)\b/i;
const LEFT = /\b(remaining|left|available|unused|to use)\b/i;
const OF = /\b(of|out of)\b|\//i;
/** words that are never the name of a credit */
const NOISE = /\b(used|spent|earned|redeemed|applied|received|remaining|left|available|unused|to use|of|out|this|period|year|month|quarter|so far|credit used|you('ve| have)?|statement credits?|total)\b/gi;

const toCents = (whole: string, frac?: string) => Number(whole.replace(/,/g, '')) * 100 + (frac ? Number(frac) : 0);
const mask = (s: string) => s.replace(/\d{6,}/g, '…').slice(0, 200);

function nameFrom(line: string): string {
  return line
    .replace(MONEY, ' ')
    .replace(NOISE, ' ')
    .replace(/[|:•·\-–—/()]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
const hasWords = (s: string) => (s.match(/[A-Za-z]/g) ?? []).length >= 3;

/** One line's amounts and what they mean, or null when the line is not credit progress. */
function readLine(line: string): Omit<TrackerItem, 'name' | 'line'> | null {
  const amounts = [...line.matchAll(MONEY)].map((m) => toCents(m[1], m[2]));
  if (!amounts.length || amounts.length > 3) return null;
  const used = USED.test(line);
  const left = LEFT.test(line);
  const of = OF.test(line) && amounts.length >= 2;
  if (!used && !left && !of) return null;
  if (of) {
    const [a, b] = amounts;
    if (b <= 0 || a > b) return null;
    if (left && !used) return { usedCents: b - a, totalCents: b, remainingCents: a };
    return { usedCents: a, totalCents: b, remainingCents: b - a };
  }
  if (used && !left) return { usedCents: amounts[0], totalCents: null, remainingCents: null };
  if (left && !used) return { usedCents: null, totalCents: null, remainingCents: amounts[0] };
  return null;
}

export function parseCreditTracker(text: string, max = 60): TrackerItem[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const out: TrackerItem[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < lines.length && out.length < max; i++) {
    const read = readLine(lines[i]);
    if (!read) continue;
    let name = nameFrom(lines[i]);
    if (!hasWords(name)) {
      name = '';
      for (let j = i - 1; j >= Math.max(0, i - 3); j--) {
        if ([...lines[j].matchAll(MONEY)].length) continue;
        const n = nameFrom(lines[j]);
        if (hasWords(n)) {
          name = n;
          break;
        }
      }
    }
    if (!hasWords(name)) continue;
    name = name.slice(0, 80);
    const key = `${name.toLowerCase()}|${read.usedCents}|${read.totalCents}|${read.remainingCents}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name, ...read, line: mask(lines[i]) });
  }
  return out;
}

/**
 * How much the member has used of a benefit worth `perPeriodCents` this period, from a tracker item: the used amount,
 * else the period total minus what is left. Null when the item says neither. Never more than the benefit's value.
 */
export function usedFromTracker(item: Pick<TrackerItem, 'usedCents' | 'totalCents' | 'remainingCents'>, perPeriodCents: number): number | null {
  let used = item.usedCents;
  if (used == null && item.remainingCents != null) {
    const total = item.totalCents ?? perPeriodCents;
    if (total > 0) used = Math.max(0, total - item.remainingCents);
  }
  if (used == null) return null;
  return perPeriodCents > 0 ? Math.min(used, perPeriodCents) : used;
}
