/**
 * Getting the latest statement into PointWise (pure; unit-tested in Node: backend/test/unit/card-extension).
 *
 *  1. Watch my download: the member arms a watch in the panel and clicks the bank's own Download button. A download
 *     from the bank's site that is a statement file (PDF, CSV, OFX, QFX) is fetched again from the member's tab and sent.
 *  2. Import latest statement: on a bank whose terms do not forbid scripts, the links on the open statements page that
 *     look like statements are ranked newest first; the member confirms the top one, which is fetched the same way.
 *  3. A file the member drops onto the panel, from any bank.
 */
import { hostMatches } from './common/net.js';
import type { IssuerInfo, LinkCandidate } from './cards-capture.js';

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
/** how long an armed download watch lasts */
export const WATCH_MS = 3 * 60_000;

export type StatementFormat = 'pdf' | 'csv' | 'ofx';

const EXT: Record<string, StatementFormat> = { pdf: 'pdf', csv: 'csv', ofx: 'ofx', qfx: 'ofx' };
const MIME: Record<string, StatementFormat> = {
  'application/pdf': 'pdf',
  'text/csv': 'csv',
  'application/csv': 'csv',
  'application/vnd.ms-excel': 'csv',
  'application/x-ofx': 'ofx',
  'application/ofx': 'ofx',
  'application/vnd.intu.qfx': 'ofx',
  'application/x-qfx': 'ofx',
};

const extOf = (name: string | undefined) => /\.([a-z0-9]{2,4})(?:$|[?#])/i.exec(name ?? '')?.[1]?.toLowerCase();

/** The statement format a file is, by its name, address or type; null for anything else. */
export function statementFormat(f: { name?: string; url?: string; mime?: string }): StatementFormat | null {
  const byName = EXT[extOf(f.name?.split(/[\\/]/).pop()) ?? ''];
  if (byName) return byName;
  const mime = (f.mime ?? '').toLowerCase().split(';')[0].trim();
  if (MIME[mime]) return MIME[mime];
  try {
    return EXT[extOf(new URL(f.url ?? '').pathname) ?? ''] ?? null;
  } catch {
    return null;
  }
}

/** A download Chrome reports (chrome.downloads.DownloadItem, the fields used here). */
export interface DownloadSeen {
  url: string;
  finalUrl?: string;
  referrer?: string;
  filename?: string;
  mime?: string;
  fileSize?: number;
}

/**
 * Whether a download is a statement from this bank: its address or the page it came from is on the bank's own site,
 * and it is a PDF, CSV, OFX or QFX file. Anything else is left alone.
 */
export function isStatementDownload(d: DownloadSeen, issuer: Pick<IssuerInfo, 'domains'>): boolean {
  const host = (u?: string) => {
    try {
      return u ? new URL(u).hostname : '';
    } catch {
      return '';
    }
  };
  const fromBank = [d.finalUrl, d.url, d.referrer].some((u) => !!host(u) && hostMatches(host(u), issuer.domains));
  return fromBank && !!statementFormat({ name: d.filename, url: d.finalUrl ?? d.url, mime: d.mime });
}

/** Only an https address can be fetched again from the page (a blob: or data: download cannot). */
export const canRefetch = (url: string | undefined) => !!url && /^https:\/\//i.test(url);

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** The newest date a link label or address names (statement dates), as a UTC time; null when it names none. */
export function newestDate(s: string): number | null {
  const found: number[] = [];
  const add = (y: number, m: number, d = 1) => {
    if (y < 100) y += 2000;
    if (y >= 2000 && y <= 2100 && m >= 0 && m <= 11 && d >= 1 && d <= 31) found.push(Date.UTC(y, m, d));
  };
  for (const m of s.matchAll(/\b(\d{4})[-_/.]?(\d{2})[-_/.]?(\d{2})\b/g)) add(+m[1], +m[2] - 1, +m[3]);
  for (const m of s.matchAll(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})\b/g)) add(+m[3], +m[1] - 1, +m[2]);
  for (const m of s.matchAll(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(?:(\d{1,2}),?\s+)?(\d{4})\b/gi)) add(+m[3], MONTHS.indexOf(m[1].toLowerCase().slice(0, 3)), m[2] ? +m[2] : 28);
  for (const m of s.matchAll(/\b(\d{4})[-_](\d{2})\b(?![-_]\d)/g)) add(+m[1], +m[2] - 1, 28);
  return found.length ? Math.max(...found) : null;
}

export interface RankedLink extends LinkCandidate {
  date: number | null;
  format: StatementFormat | null;
  score: number;
}

/**
 * The statement links worth offering, best first: dated ones newest first, then by how clearly they say "statement".
 * Links to settings, paperless enrolment or help pages are dropped. At most five.
 */
export function rankStatementLinks(links: LinkCandidate[], now = new Date()): RankedLink[] {
  const noise = /paperless|settings|preferences|help|faq|enroll|sign ?up|terms|privacy|learn more|go paperless|tax form|1099/i;
  const ranked = links
    .filter((l) => !noise.test(l.label))
    .map((l) => {
      const both = `${l.label} ${decodeURIComponent(l.href)}`;
      const date = newestDate(both);
      const format = statementFormat({ url: l.href });
      let score = 0;
      if (/statement/i.test(both)) score += 4;
      if (format) score += 3;
      if (/download|view|pdf/i.test(l.label)) score += 1;
      if (date !== null) score += 2;
      // a date in the future is not a past statement
      return { ...l, date: date !== null && date <= now.getTime() + 31 * 86_400_000 ? date : null, format, score };
    })
    .filter((l) => l.score >= 4);
  ranked.sort((a, b) => (b.date ?? -1) - (a.date ?? -1) || b.score - a.score);
  return ranked.slice(0, 5);
}

/** A file name to send with fetched bytes: the name the bank gave, else one from the link, with the right extension. */
export function fileNameFor(fetchedName: string | undefined, url: string, format: StatementFormat | null): string {
  const clean = (s: string) => s.replace(/[^\w.() -]+/g, '_').slice(-120);
  if (fetchedName && statementFormat({ name: fetchedName })) return clean(fetchedName);
  let base = 'statement';
  try {
    base = new URL(url).pathname.split('/').filter(Boolean).pop() || base;
  } catch {
    // keep the default
  }
  const ext = format === 'ofx' ? 'ofx' : (format ?? 'pdf');
  return clean(statementFormat({ name: base }) ? base : `${base}.${ext}`);
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Where a member's in-progress statement or capture is kept: per member and bank, so switching member never shows,
 * sends or replaces another member's preview.
 */
export const pendingKey = (memberId: string | null | undefined, issuerCode: string) => `${memberId ?? '-'}:${issuerCode}`;

/** An armed download watch, as stored for the background worker. */
export interface Watch {
  memberId: string | null;
  issuerCode: string;
  tabId: number;
  until: number;
}

/** The download a watch caught, as stored for the panel. */
export interface Caught {
  memberId: string | null;
  issuerCode: string;
  tabId: number;
  url: string;
  filename: string;
  mime: string;
  at: number;
}

export const watchActive = (w: Watch | null | undefined, now: number) => !!w && w.until > now;
