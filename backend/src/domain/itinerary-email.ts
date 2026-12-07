/**
 * Reads a booking confirmation e-mail (flight, hotel, car, train, cruise) into one itinerary segment: what it is,
 * the provider, dates, places, points and cash paid, and the last 4 characters of the confirmation code. Pure and
 * heuristic; anything it is unsure of is left empty. Never keeps a full confirmation code or the e-mail text.
 */
import { programForDomain } from './loyalty-email';

export type ItineraryKind = 'FLIGHT' | 'HOTEL' | 'CAR' | 'TRAIN' | 'CRUISE' | 'OTHER';

export interface ParsedItinerary {
  kind: ItineraryKind;
  provider: string;
  programCode: string | null;
  title: string;
  confirmationLast4: string | null;
  startAt: Date;
  endAt: Date | null;
  origin: string | null;
  destination: string | null;
  pointsUsed: number | null;
  cashCents: number | null;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const DATE_RES: Array<{ re: RegExp; pick: (m: RegExpExecArray, now: Date) => Date | null }> = [
  // 2027-01-05
  { re: /\b(20\d{2})-(\d{2})-(\d{2})\b/g, pick: (m) => utc(+m[1], +m[2] - 1, +m[3]) },
  // January 5, 2027 / Jan 5 2027 / Jan 5 (the next one)
  { re: new RegExp(`\\b${MONTH}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(20\\d{2}))?\\b`, 'gi'), pick: (m, now) => withYear(MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()), +m[2], m[3] ? +m[3] : null, now) },
  // 5 January 2027
  { re: new RegExp(`\\b(\\d{1,2})\\s+${MONTH}\\.?,?\\s+(20\\d{2})\\b`, 'gi'), pick: (m) => utc(+m[3], MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()), +m[1]) },
  // 01/05/2027 (US order)
  { re: /\b(\d{1,2})\/(\d{1,2})\/(20\d{2})\b/g, pick: (m) => utc(+m[3], +m[1] - 1, +m[2]) },
];

function utc(y: number, mo: number, d: number): Date | null {
  if (mo < 0 || mo > 11 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, mo, d));
  return dt.getUTCMonth() === mo ? dt : null;
}

/** A date without a year is the next such date (a confirmation is for a trip ahead). */
function withYear(mo: number, d: number, y: number | null, now: Date): Date | null {
  if (y) return utc(y, mo, d);
  const thisYear = utc(now.getUTCFullYear(), mo, d);
  if (!thisYear) return null;
  return thisYear.getTime() < now.getTime() - 86_400_000 ? utc(now.getUTCFullYear() + 1, mo, d) : thisYear;
}

/** Every date in the text, in order of appearance. */
export function findDates(text: string, now: Date): Array<{ at: number; date: Date }> {
  const out: Array<{ at: number; date: Date }> = [];
  for (const { re, pick } of DATE_RES) {
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const d = pick(m, now);
      if (d && !out.some((o) => o.at === m!.index)) out.push({ at: m.index, date: d });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

/** The first date after one of the labels ("Check-in: Jan 5, 2027"), within 60 characters. */
function dateAfter(text: string, labels: RegExp, now: Date): Date | null {
  const dates = findDates(text, now);
  labels.lastIndex = 0;
  const re = new RegExp(labels.source, 'gi');
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const end = m.index + m[0].length;
    const d = dates.find((x) => x.at >= end && x.at - end <= 60);
    if (d) return d.date;
  }
  return null;
}

export function kindOf(subject: string, text: string): ItineraryKind | null {
  const s = `${subject}\n${text}`;
  if (/\bcheck[- ]?in\b/i.test(s) && /\bcheck[- ]?out\b/i.test(s) && /\b(hotel|stay|room|night|resort|inn|suites?)\b/i.test(s)) return 'HOTEL';
  if (/\bpick[- ]?up\b/i.test(s) && /\b(drop[- ]?off|return)\b/i.test(s) && /\b(car|rental|vehicle)\b/i.test(s)) return 'CAR';
  if (/\b(cruise|sail(?:ing|s)? (?:on|date)|embark)/i.test(s)) return 'CRUISE';
  if (/\b(train|amtrak|eurostar|rail)\b/i.test(s) && /\b(depart|departure|ticket|coach|seat)/i.test(s)) return 'TRAIN';
  if (/\b(flight|boarding|e-?ticket|depart(?:ure|s)?|airline)\b/i.test(s) && (IATA_PAIR.test(s) || FLIGHT_NO.test(s))) return 'FLIGHT';
  return null;
}

const IATA_PAIR = /\b([A-Z]{3})\s*(?:-|–|→|->|to)\s*([A-Z]{3})\b/;
const FLIGHT_NO = /\b(?:flight\s*#?\s*)?([A-Z]{2}|[A-Z]\d|\d[A-Z])\s?(\d{1,4})\b/;
const NOT_AIRPORTS = new Set(['THE', 'AND', 'FOR', 'YOU', 'USD', 'PDF', 'NOT', 'ALL', 'TAX', 'FEE']);

export function confirmationLast4(text: string): string | null {
  const m = /(?:confirmation|record locator|booking reference|reservation|itinerary|pnr)\s*(?:number|code|no\.?|#)?\s*(?:is)?\s*[:#]?\s*([A-Z0-9]{5,14})\b/i.exec(text);
  if (!m || !/\d|[A-Z]{5}/.test(m[1])) return null;
  return m[1].toUpperCase().slice(-4);
}

function money(text: string): number | null {
  const total = /\b(?:total|amount paid|grand total|you paid|charged)\b[^$\n]{0,40}\$\s?([\d,]+(?:\.\d{2})?)/i.exec(text) ?? /\$\s?([\d,]+\.\d{2})/.exec(text);
  if (!total) return null;
  const n = Math.round(Number(total[1].replace(/,/g, '')) * 100);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function points(text: string): number | null {
  const m = /\b([\d]{1,3}(?:,\d{3})+|\d{3,7})\s*(points|miles|avios|pts)\b/i.exec(text);
  return m ? Number(m[1].replace(/,/g, '')) : null;
}

function providerOf(fromDomain: string): { provider: string; programCode: string | null } {
  const rule = programForDomain(fromDomain);
  if (rule) return { provider: rule.name, programCode: rule.programCode };
  const parts = fromDomain.toLowerCase().replace(/^(mail|email|e|info|news|reply|noreply|no-reply|reservations?|booking)\./, '').split('.');
  const root = parts.length >= 2 ? parts[parts.length - 2] : parts[0];
  return { provider: root ? root.charAt(0).toUpperCase() + root.slice(1) : 'Unknown', programCode: null };
}

function line(text: string, label: RegExp): string | null {
  const m = new RegExp(`${label.source}\\s*[:\\-]\\s*([^\\n]{2,80})`, 'i').exec(text);
  return m ? m[1].trim().replace(/\s+/g, ' ') : null;
}

export function parseItinerary(fromDomain: string, subject: string, body: string, now: Date): ParsedItinerary | null {
  const text = body.replace(/\r/g, '');
  const kind = kindOf(subject, text);
  if (!kind) return null;
  const { provider, programCode } = providerOf(fromDomain);
  const firstDate = findDates(`${subject}\n${text}`, now)[0]?.date ?? null;
  let startAt: Date | null = null;
  let endAt: Date | null = null;
  let origin: string | null = null;
  let destination: string | null = null;
  let title = subject.trim().slice(0, 160);
  if (kind === 'HOTEL') {
    startAt = dateAfter(text, /check[- ]?in(?: date)?/, now);
    endAt = dateAfter(text, /check[- ]?out(?: date)?/, now);
    const hotel = line(text, /(?:hotel|property)(?: name)?/) ?? provider;
    destination = line(text, /(?:address|location|city)/);
    title = `Stay: ${hotel}`;
  } else if (kind === 'CAR') {
    startAt = dateAfter(text, /pick[- ]?up(?: date)?/, now);
    endAt = dateAfter(text, /(?:drop[- ]?off|return)(?: date)?/, now);
    origin = line(text, /pick[- ]?up (?:location|at)/);
    title = `Car rental: ${provider}`;
  } else {
    startAt = dateAfter(text, /(?:depart(?:ure|s)?|departing|sail(?:ing)? date|embark(?:ation)?)(?: date)?/, now);
    endAt = dateAfter(text, /(?:return(?:ing)?|arriv(?:al|es|ing)|disembark(?:ation)?)(?: date)?/, now);
    const pair = IATA_PAIR.exec(`${subject}\n${text}`);
    if (pair && !NOT_AIRPORTS.has(pair[1]) && !NOT_AIRPORTS.has(pair[2])) {
      origin = pair[1];
      destination = pair[2];
    } else {
      origin = line(text, /(?:from|origin|departing from)/);
      destination = line(text, /(?:to|destination|arriving (?:in|at))/);
    }
    const label = kind === 'FLIGHT' ? 'Flight' : kind === 'TRAIN' ? 'Train' : 'Cruise';
    title = origin && destination ? `${label} ${origin} → ${destination}` : `${label}: ${provider}`;
  }
  startAt = startAt ?? firstDate;
  if (!startAt) return null;
  if (endAt && endAt.getTime() < startAt.getTime()) endAt = null;
  return {
    kind,
    provider: provider.slice(0, 80),
    programCode,
    title: title.slice(0, 160),
    confirmationLast4: confirmationLast4(text) ?? confirmationLast4(subject),
    startAt,
    endAt,
    origin: origin?.slice(0, 80) ?? null,
    destination: destination?.slice(0, 80) ?? null,
    pointsUsed: points(text),
    cashCents: money(text),
  };
}
