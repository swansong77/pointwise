/**
 * An issuer's benefit tracker page (the visible text the Cards extension reads on the member's click) → credit
 * progress items. Pure, rule-based, no AI.
 *
 * Two layers:
 *  1. blocks (page-blocks.ts): a credit's title line, then its amount and description lines until the next title or
 *     section header. This is how American Express shows credits today:
 *        "$300 Digital Entertainment Credit" · "Earned this Year: $275" · "$0 Earned Dec" · "$25 To Go" ·
 *        "Receive up to $25 back each month…"; "Congratulations, you've received $200 of your Airline Fee credit
 *        benefit this year!"; "Spend Progress": "$3,150 spent" · "$71,850 To Go"; "10 of 10 Visits available…".
 *  2. single lines, for banks that put a credit on one line: "$50 of $100 used", "$50.00 of $100.00 earned",
 *     "Earned $10 of $15", "$35 remaining", "$35 left of $100", "$65 available of $100", "Uber Cash: $15 available",
 *     "Used $20 / $50".
 * Spend thresholds, lounge visits and elite status are reported (kind) but are not credits: nothing is saved for them.
 * Card numbers never appear in the output.
 */
import { pageHintsFor, type PageHints } from './issuer-page-hints';
import { amountsIn, hasWords, headerOf, isNoise, isSentence, maskLine, MONEY, pageLines, toCents } from './page-blocks';
import { parseOfferDate } from './offer-import';
import { parseOfferPage } from './offer-page';

export type TrackerKind = 'CREDIT' | 'SPEND_THRESHOLD' | 'VISITS' | 'STATUS';
export type PeriodUnit = 'MONTH' | 'QUARTER' | 'HALF' | 'YEAR';

export interface TrackerItem {
  name: string;
  kind: TrackerKind;
  status: 'IN_PROGRESS' | 'COMPLETED';
  /** used so far: this year when the page says so, else this period (a spend tracker: spent so far) */
  usedCents: number | null;
  /** the largest total the page shows (the yearly cap when known) */
  totalCents: number | null;
  /** what is left ("$25 To Go") */
  remainingCents: number | null;
  /** used in the current period ("$0 Earned Dec") and its label ("Dec", "Oct - Dec"); label null = the whole cycle */
  periodUsedCents: number | null;
  periodLabel: string | null;
  periodUnit: PeriodUnit | null;
  /** "Earned this Year: $275" */
  yearUsedCents: number | null;
  /** the cap per period ("up to $25 back each month") and per year ("$300 … Credit") */
  periodCapCents: number | null;
  annualCapCents: number | null;
  /** lounge visits: "10 of 10 Visits available" */
  visitsLeft?: number | null;
  visitsTotal?: number | null;
  /** visits or spend: "through Jan 31, 2027" / "by Dec 31, 2026" (YYYY-MM-DD) */
  untilDate?: string | null;
  /** spend threshold: "Spend $75,000.00 … by …" */
  spendTargetCents?: number | null;
  /** status: "Marriott Bonvoy Gold Elite Status" → program "Marriott Bonvoy", level "Gold Elite" */
  statusProgram?: string | null;
  statusLevel?: string | null;
  /** the page section it was under ("credit earned", "completed benefits") */
  section: string | null;
  /** the line it was read from (masked: digits runs longer than 5 are removed) */
  line: string;
}

export interface TrackerDiagnostics {
  textLength: number;
  lines: number;
  /** section headers seen, in page order */
  sections: string[];
  /** titled blocks seen (whether or not they held progress) */
  blocks: number;
  /** lines with an amount that were not understood (masked, at most 5) */
  unread: string[];
  /** looks like an offers page rather than credits */
  offersPage: boolean;
}

// ── single-line shapes (layer 2) ────────────────────────────────────────────────────────────────────────────────
const USED = /\b(used|spent|earned|redeemed|applied|received)\b/i;
const LEFT = /\b(remaining|left|available|unused|to use|to go)\b/i;
const OF = /\b(of|out of)\b|\//i;
/** words that are never the name of a credit */
const NOISE_WORDS = /\b(used|spent|earned|redeemed|applied|received|remaining|left|available|unused|to use|to go|of|out|this|period|year|month|quarter|so far|credit used|you('ve| have)?|statement credits?|total)\b/gi;

function nameFrom(line: string): string {
  return line
    .replace(MONEY, ' ')
    .replace(NOISE_WORDS, ' ')
    .replace(/[|:•·\-–—/()]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

interface LineRead {
  usedCents: number | null;
  totalCents: number | null;
  remainingCents: number | null;
}

/** One line's amounts and what they mean, or null when the line is not credit progress. */
/** merchant-offer terms ("Spend $20 or more, earn $20 back, up to 10 times (total of $200)") are not credit progress */
const OFFER_TERMS = /^(?:spend|earn|get|receive)\b.*\b(?:back|off|cash ?back)\b|%\s*(?:back|cash ?back|off)\b/i;

function readLine(line: string): LineRead | null {
  if (OFFER_TERMS.test(line)) return null;
  const amounts = amountsIn(line);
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

// ── block shapes (layer 1) ──────────────────────────────────────────────────────────────────────────────────────
const AMT = String.raw`\$\s?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2})?)`;
const cents = (s: string) => Math.round(Number(s.replace(/,/g, '')) * 100);
const RX = {
  year: new RegExp(String.raw`^earned this year:?\s*${AMT}`, 'i'),
  period: new RegExp(String.raw`^${AMT}\s+earned\b\s*(.*)$`, 'i'),
  toGo: new RegExp(String.raw`^${AMT}\s+(?:to go|remaining|left)\b`, 'i'),
  spent: new RegExp(String.raw`^${AMT}\s+spent\b`, 'i'),
  visits: /^(\d{1,3})\s+of\s+(\d{1,3})\s+visits?\b/i,
  congrats: new RegExp(String.raw`received\s+${AMT}\s+of\s+your\s+(.+?)\s+benefit(?:\s+this\s+(year|half of the year|half|quarter|month))?`, 'i'),
};
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function unitOfWords(s: string): PeriodUnit | null {
  if (/\b(month|monthly)\b/i.test(s)) return 'MONTH';
  if (/\b(quarter|quarterly)\b/i.test(s)) return 'QUARTER';
  if (/\b(half|semi-?annual(?:ly)?|six months)\b/i.test(s)) return 'HALF';
  if (/\b(year|yearly|annual(?:ly)?|calendar year|membership year)\b/i.test(s)) return 'YEAR';
  return null;
}

/** "Dec" → MONTH, "Oct - Dec" → QUARTER, "Jul - Dec" → HALF; else from words ("this Year"). */
function unitOfLabel(label: string): PeriodUnit | null {
  const m = /^([A-Za-z]{3})[a-z]*\.?(?:\s*[-–]\s*([A-Za-z]{3})[a-z]*\.?)?$/.exec(label.trim());
  if (m) {
    const a = MONTHS.indexOf(m[1].toLowerCase());
    const b = m[2] ? MONTHS.indexOf(m[2].toLowerCase()) : a;
    if (a >= 0 && b >= 0) {
      const n = ((b - a + 12) % 12) + 1;
      return n === 1 ? 'MONTH' : n <= 3 ? 'QUARTER' : n <= 6 ? 'HALF' : 'YEAR';
    }
  }
  return unitOfWords(label);
}

/** The cap a description states: "up to $25 back each month", "$100 back quarterly", "a monthly statement credit of $12.95". */
function capFromText(line: string): { cents: number; unit: PeriodUnit | null } | null {
  const m = new RegExp(String.raw`(?:up to|credit of|credits? of|receive|get)\s+(?:a\s+)?${AMT}`, 'i').exec(line);
  if (!m) return null;
  return { cents: cents(m[1]), unit: unitOfWords(line) };
}

/** "$300 Digital Entertainment Credit" → "Digital Entertainment Credit"; "(formerly known as …)" and marks dropped. */
function cleanName(title: string): string {
  return title
    .replace(/\((?:formerly|previously)[^)]*\)/gi, ' ')
    .replace(MONEY, ' ')
    .replace(/[®™℠]/g, '')
    .replace(/^[\s:–—-]+|[\s:–—-]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

interface Block {
  title: string;
  titleIdx: number;
  section: string | null;
  lines: string[];
  idx: number[];
}

const MON = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
/** "$0 Earned Dec", "Earned", "spent", "$25 To Go": progress pieces, never a credit's title or name */
const FRAGMENT = new RegExp(`^(?:\\$\\s?[\\d,.]+\\s*)?(?:earned|spent|used|to\\s?go|remaining|left|available)\\b(?:\\s*(?:this\\s+year|${MON}(?:\\s*[-–]\\s*${MON})?))?[.:!]?$`, 'i');
const FRAGMENT_NAME = new RegExp(`^(?:\\s|[-–?]|earned|spent|used|to|go|remaining|left|available|this|year|${MON})*$`, 'i');
export const isFragmentName = (n: string) => !n.trim() || FRAGMENT_NAME.test(n.trim());

/** Elite status levels, longest first, for "<program> <level> Status". */
const LEVELS = ["president's circle", 'five star', 'gold elite', 'platinum elite', 'silver elite', 'titanium elite', 'ambassador elite', 'diamond elite', 'platinum medallion', 'gold medallion', 'silver medallion', 'diamond medallion', 'executive platinum', 'globalist', 'explorist', 'discoverist', 'diamond', 'platinum', 'titanium', 'gold', 'silver', 'elite', 'emerald', 'sapphire', 'ruby'];
export function statusParts(title: string): { program: string; level: string } | null {
  const t = title.replace(/[®™℠]/g, '').replace(/[’`]/g, "'").replace(/\s+status\s*$/i, '').replace(/\s+/g, ' ').trim();
  const low = t.toLowerCase();
  for (const lv of LEVELS) {
    if (low.endsWith(' ' + lv)) {
      const program = t.slice(0, t.length - lv.length).trim();
      if (hasWords(program)) return { program: program.slice(0, 60), level: t.slice(t.length - lv.length).trim() };
    }
  }
  return null;
}

const isProgressLine = (l: string) => RX.year.test(l) || RX.period.test(l) || RX.toGo.test(l) || RX.spent.test(l) || RX.visits.test(l) || RX.congrats.test(l);

function readBlock(b: Block): TrackerItem | null {
  let year: number | null = null;
  let period: number | null = null;
  let label: string | null = null;
  let toGo: number | null = null;
  let spent: number | null = null;
  let visits: [number, number] | null = null;
  let congrats: { cents: number; unit: PeriodUnit | null } | null = null;
  let legacy: LineRead | null = null;
  let descCap: { cents: number; unit: PeriodUnit | null } | null = null;
  let firstProgress = '';
  let until: Date | null = null;
  let spendTarget: number | null = null;
  for (const l of b.lines) {
    const by = /\b(?:through|by|until)\s+([A-Za-z]{3}[a-z]*\.?\s+\d{1,2},?\s+\d{4}|\d{1,2}\/\d{1,2}\/\d{2,4})/i.exec(l);
    if (by && !until) until = parseOfferDate(by[1]);
    const target = /^spend\s+\$\s?([\d,]+(?:\.\d{2})?)/i.exec(l);
    if (target && spendTarget == null) spendTarget = cents(target[1]);
    let m: RegExpExecArray | null;
    let hit = true;
    if ((m = RX.year.exec(l))) year = cents(m[1]);
    else if ((m = RX.period.exec(l))) {
      period = cents(m[1]);
      const rest = m[2].replace(/[.!]+$/, '').trim();
      label = rest && !/^(so far|to date|this (?:period|cycle))$/i.test(rest) ? rest.slice(0, 24) : null;
    } else if ((m = RX.toGo.exec(l))) toGo = cents(m[1]);
    else if ((m = RX.spent.exec(l))) spent = cents(m[1]);
    else if ((m = RX.visits.exec(l))) visits = [Number(m[1]), Number(m[2])];
    else if ((m = RX.congrats.exec(l))) congrats = { cents: cents(m[1]), unit: m[3] ? unitOfWords(m[3]) : null };
    else if (!legacy && readLine(l) && !hasWords(nameFrom(l))) legacy = readLine(l);
    else {
      hit = false;
      if (!descCap && isSentence(l)) descCap = capFromText(l);
    }
    if (hit && !firstProgress) firstProgress = l;
  }
  const statusTitle = /\b(elite\s+)?status\b/i.test(b.title) && !amountsIn(b.title).length;
  const any = year != null || period != null || toGo != null || spent != null || visits || congrats || legacy;
  if (!any && !statusTitle) return null;

  const name = cleanName(b.title) || (congrats ? cleanName(RX.congrats.exec(b.lines.find((l) => RX.congrats.test(l))!)![2]) : '');
  if (!hasWords(name) || isFragmentName(name)) return null;
  const untilDate = until ? until.toISOString().slice(0, 10) : null;
  const completed = !!congrats || /\bcompleted?\b/.test(b.section ?? '');
  const base = { name, section: b.section, line: maskLine(firstProgress || b.title), visitsLeft: null as number | null, visitsTotal: null as number | null };
  const blank = { usedCents: null, totalCents: null, remainingCents: null, periodUsedCents: null, periodLabel: null, periodUnit: null, yearUsedCents: null, periodCapCents: null, annualCapCents: null };

  if (visits) return { ...base, ...blank, kind: 'VISITS', status: visits[0] === 0 ? 'COMPLETED' : 'IN_PROGRESS', visitsLeft: visits[0], visitsTotal: visits[1], usedCents: spent, remainingCents: toGo, untilDate };
  if (spent != null && year == null && period == null)
    return { ...base, ...blank, kind: 'SPEND_THRESHOLD', status: toGo === 0 ? 'COMPLETED' : 'IN_PROGRESS', usedCents: spent, remainingCents: toGo, totalCents: spendTarget ?? (toGo != null ? spent + toGo : null), spendTargetCents: spendTarget ?? (toGo != null ? spent + toGo : null), untilDate };
  if (!any) {
    const sp = statusParts(b.title);
    return { ...base, ...blank, kind: 'STATUS', status: completed ? 'COMPLETED' : 'IN_PROGRESS', statusProgram: sp?.program ?? null, statusLevel: sp?.level ?? null };
  }

  const titleCap = amountsIn(b.title)[0] ?? null;
  const unit: PeriodUnit | null = label ? unitOfLabel(label) : (congrats?.unit ?? descCap?.unit ?? null);
  // the cap per period: stated in the description for a non-yearly credit, else what was earned plus what is left
  let periodCap: number | null = descCap && descCap.unit && descCap.unit !== 'YEAR' ? descCap.cents : null;
  if (periodCap == null && label && period != null && toGo != null) periodCap = period + toGo;
  if (periodCap == null && label && completed && period != null) periodCap = period;
  let annualCap: number | null = titleCap ?? (descCap?.unit === 'YEAR' ? descCap.cents : null);
  if (annualCap == null && !label && period != null && toGo != null) annualCap = period + toGo;
  if (annualCap == null && legacy?.totalCents != null) annualCap = legacy.totalCents;
  if (annualCap == null && completed && congrats && (congrats.unit === 'YEAR' || !congrats.unit)) annualCap = congrats.cents;

  const used = congrats && congrats.unit === 'YEAR' ? congrats.cents : (year ?? (!label ? period : null) ?? congrats?.cents ?? legacy?.usedCents ?? period);
  return {
    ...base,
    kind: 'CREDIT',
    status: completed ? 'COMPLETED' : 'IN_PROGRESS',
    usedCents: used,
    totalCents: annualCap ?? periodCap,
    remainingCents: toGo ?? legacy?.remainingCents ?? null,
    periodUsedCents: period ?? (label == null && congrats && congrats.unit && congrats.unit !== 'YEAR' ? congrats.cents : null),
    periodLabel: label,
    periodUnit: unit ?? (label == null && (titleCap != null || annualCap != null) && period != null ? 'YEAR' : null),
    yearUsedCents: year ?? (congrats?.unit === 'YEAR' ? congrats.cents : null),
    periodCapCents: periodCap,
    annualCapCents: annualCap,
  };
}

/** The whole page: block items first, then single-line items from the lines no block used. */
export function parseCreditPage(text: string, opts: { hints?: PageHints; issuerCode?: string | null; max?: number } = {}): { items: TrackerItem[]; diagnostics: TrackerDiagnostics } {
  const hints = opts.hints ?? pageHintsFor(opts.issuerCode);
  const max = opts.max ?? 60;
  const lines = pageLines(text);
  const sections: string[] = [];
  const blocks: Block[] = [];
  let section: string | null = null;
  let cur: Block | null = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const h = headerOf(l, hints);
    if (h) {
      section = h;
      if (!sections.includes(h)) sections.push(h);
      cur = null;
      continue;
    }
    if (isNoise(l, hints)) continue;
    const legacy = readLine(l);
    const named = legacy && hasWords(nameFrom(l)) && !isFragmentName(nameFrom(l)) && !isProgressLine(l);
    if (isProgressLine(l) || FRAGMENT.test(l) || (legacy && !named)) {
      if (cur) {
        cur.lines.push(l);
        cur.idx.push(i);
      }
      continue;
    }
    if (named) {
      cur = null; // its own item, read on its own below
      continue;
    }
    if (isSentence(l) || (/:\s/.test(l) && !/^\$/.test(l) && l.length < 60)) {
      if (cur) {
        cur.lines.push(l);
        cur.idx.push(i);
      }
      continue;
    }
    cur = { title: l, titleIdx: i, section, lines: [], idx: [] };
    blocks.push(cur);
  }

  const out: TrackerItem[] = [];
  const used = new Set<number>();
  const seen = new Set<string>();
  const push = (it: TrackerItem) => {
    const key = `${it.kind}|${it.name.toLowerCase()}|${it.usedCents}|${it.totalCents}|${it.remainingCents}`;
    if (seen.has(key) || out.length >= max) return;
    seen.add(key);
    out.push(it);
  };
  for (const b of blocks) {
    const it = readBlock(b);
    if (!it) continue;
    push(it);
    used.add(b.titleIdx);
    b.idx.forEach((i) => used.add(i));
  }

  // single lines no block took: the credit's name is on the line, else the nearest line above with words and no amount
  for (let i = 0; i < lines.length && out.length < max; i++) {
    if (used.has(i) || isNoise(lines[i], hints)) continue;
    const read = readLine(lines[i]);
    if (!read) continue;
    let name = nameFrom(lines[i]);
    if (!hasWords(name)) {
      name = '';
      for (let j = i - 1; j >= Math.max(0, i - 3); j--) {
        if (amountsIn(lines[j]).length || headerOf(lines[j], hints)) continue;
        const n = nameFrom(lines[j]);
        if (hasWords(n)) {
          name = n;
          break;
        }
      }
    }
    if (!hasWords(name) || isFragmentName(name) || FRAGMENT.test(lines[i])) continue;
    used.add(i);
    push({ name: name.slice(0, 80), kind: 'CREDIT', status: 'IN_PROGRESS', ...read, periodUsedCents: null, periodLabel: null, periodUnit: null, yearUsedCents: null, periodCapCents: null, annualCapCents: read.totalCents, section, line: maskLine(lines[i]) });
  }

  const unread = lines
    .map((l, i) => ({ l, i }))
    .filter(({ l, i }) => !used.has(i) && amountsIn(l).length && !isNoise(l, hints) && !headerOf(l, hints))
    .slice(0, 5)
    .map(({ l }) => maskLine(l).slice(0, 100));
  // an offers list, not a page that merely carries an offers carousel or a "Pending" list (a Chase dashboard): no credit
  // progress, and at least 3 offers with an expiry date
  const offersPage = !out.some((i) => i.kind === 'CREDIT') && parseOfferPage(text, { issuerCode: opts.issuerCode, hints }).offers.filter((o) => o.endsAt).length >= 3;
  return { items: out, diagnostics: { textLength: text.length, lines: lines.length, sections, blocks: blocks.length, unread, offersPage } };
}

/** The items only (kept for callers that need no diagnostics). */
export function parseCreditTracker(text: string, max = 60, issuerCode?: string | null): TrackerItem[] {
  return parseCreditPage(text, { max, issuerCode }).items;
}

type UsedInput = Pick<TrackerItem, 'usedCents' | 'totalCents' | 'remainingCents'> & Partial<Pick<TrackerItem, 'periodUsedCents' | 'periodLabel' | 'periodUnit' | 'yearUsedCents' | 'periodCapCents' | 'annualCapCents'>>;
type BenefitPeriodName = 'MONTHLY' | 'QUARTERLY' | 'SEMIANNUAL' | 'ANNUAL' | 'MULTI_YEAR' | 'ONE_TIME' | 'CUSTOM';
const UNIT_OF_PERIOD: Partial<Record<BenefitPeriodName, PeriodUnit>> = { MONTHLY: 'MONTH', QUARTERLY: 'QUARTER', SEMIANNUAL: 'HALF', ANNUAL: 'YEAR' };

/**
 * How much the member has used of a benefit worth `perPeriodCents` per `period` this period, from a tracker item.
 * A monthly/quarterly/half-yearly benefit takes the page's figure for the current period ("$0 Earned Dec") when the
 * page's period is the same length; a yearly one takes "Earned this Year" (or the whole-cycle figure). Otherwise the
 * used amount, else the total (or the benefit's value) less what is left. Null when nothing fits. Never more than the
 * benefit's value.
 */
export function usedFromTracker(item: UsedInput, perPeriodCents: number, period?: BenefitPeriodName | null): number | null {
  const cap = (n: number | null) => (n == null ? null : perPeriodCents > 0 ? Math.min(n, perPeriodCents) : n);
  const want = period ? UNIT_OF_PERIOD[period] : undefined;
  const hasPeriods = item.periodUsedCents != null || item.yearUsedCents != null;
  if (want && hasPeriods) {
    if (want === 'YEAR') {
      const y = item.yearUsedCents ?? (item.periodLabel == null ? item.periodUsedCents : null);
      if (y != null) return cap(y);
    } else if (item.periodUnit === want && item.periodUsedCents != null) return cap(item.periodUsedCents);
    else if (item.periodUnit === want && item.remainingCents != null && item.periodCapCents != null) return cap(Math.max(0, item.periodCapCents - item.remainingCents));
    else return null; // the page counts a different period: do not guess
  }
  let used = item.usedCents;
  if (used == null && item.remainingCents != null) {
    const total = item.totalCents ?? perPeriodCents;
    if (total > 0) used = Math.max(0, total - item.remainingCents);
  }
  return cap(used);
}

/** The smallest cap the page states, for matching against a benefit's per-period value. */
export const smallestCap = (it: Pick<TrackerItem, 'periodCapCents' | 'annualCapCents' | 'totalCents'>) => {
  const caps = [it.periodCapCents, it.annualCapCents, it.totalCents].filter((n): n is number => n != null && n > 0);
  return caps.length ? Math.min(...caps) : 0;
};

export { toCents };
