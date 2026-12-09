/**
 * What a visit to a supported site does, for both extensions (pure; unit-tested in Node:
 * backend/test/unit/sync/extension-visit.spec.ts). Decided from the tab's address only: no page is read here.
 *
 *  - Badge: a dot when the open tab is a program's or bank's own site you already gave the extension access to; "!"
 *    when PointWise says that account or card is due (stale, never read, or failed) for the chosen member.
 *  - Auto-capture (off unless you turned it on, per program or bank): the page is read without a click only when every
 *    rule below holds. Anything less leaves the badge for a one-click read. It never signs in, types, clicks, runs on a
 *    timer, or retries a refusal; the server's member checks (member number, greeting, card digits) still apply, and a
 *    mismatch saves nothing.
 */

export interface DueTarget {
  id: string;
  /** catalog program or issuer code */
  code: string | null;
  profileId: string | null;
  due: boolean;
  kind: string;
}

export interface AutoCaptureSettings {
  /** the master switch (Settings → Read automatically when I visit) */
  enabled: boolean;
  /** the programs or banks it is on for */
  codes: string[];
}

export interface VisitInput {
  protocol: string;
  /** the catalog code the tab's host belongs to (the caller matches it with its own catalog), else null */
  code: string | null;
  /** the program's or bank's terms allow reading on the member's behalf (refresh.auto / scripted); never Chase or Capital One */
  autoAllowed: boolean;
  /** the extension already has access to this site */
  granted: boolean;
  /** the tab is the known account (or credit tracker) page, not a sign-in page or a dashboard */
  accountPage: boolean;
  memberId: string | null;
  targets: DueTarget[];
  settings: AutoCaptureSettings;
  /** when this program was last read automatically (ms), per member */
  lastAutoAt: number | null;
  now: number;
}

export interface VisitDecision {
  badge: '' | '•' | '!';
  title: string;
  autoCapture: boolean;
  /** why auto-capture did not run (for Settings → Debug) */
  reason: string;
}

/** At most one automatic read per program and member in this window. */
export const AUTO_GAP_MS = 12 * 3_600_000;

export function visitDecision(v: VisitInput): VisitDecision {
  if (!v.code || !v.granted) return { badge: '', title: '', autoCapture: false, reason: v.code ? 'no access to this site yet' : 'not a supported site' };
  const mine = v.targets.filter((t) => t.code === v.code && (!v.memberId || !t.profileId || t.profileId === v.memberId));
  const due = mine.some((t) => t.due);
  const badge = due ? '!' : '•';
  const title = due ? 'PointWise: this is due for a refresh' : 'PointWise: supported site';
  const no = (reason: string): VisitDecision => ({ badge, title, autoCapture: false, reason });
  if (!v.settings.enabled) return no('automatic reading is off');
  if (!v.settings.codes.includes(v.code)) return no('automatic reading is off for this site');
  if (!v.autoAllowed) return no("this site's terms allow reading only on your click");
  if (v.protocol !== 'https:') return no('not a secure page');
  if (!v.accountPage) return no('not the account page');
  if (!v.memberId) return no('no household member chosen');
  if (!due) return no('not due');
  if (v.lastAutoAt !== null && v.now - v.lastAutoAt < AUTO_GAP_MS) return no('read automatically less than 12 hours ago');
  return { badge, title, autoCapture: true, reason: 'all rules hold' };
}

/** Settings as stored: well-formed codes only. */
export function cleanAutoSettings(v: unknown): AutoCaptureSettings {
  const o = (v ?? {}) as { enabled?: unknown; codes?: unknown };
  return { enabled: o.enabled === true, codes: Array.isArray(o.codes) ? o.codes.filter((c): c is string => typeof c === 'string' && /^[A-Z0-9_]{2,40}$/.test(c)).slice(0, 200) : [] };
}

/** The key for "last read automatically": per member and program. */
export const autoKey = (memberId: string | null, code: string) => `${memberId ?? '-'}:${code}`;
