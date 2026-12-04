/**
 * "Refresh": the AwardWallet-like flow, done in the member's own browser (pure logic; no browser APIs, so it is
 * unit-tested in Node: backend/test/unit/loyalty/extension-refresh.spec.ts).
 *
 * On the member's click, the extension opens each chosen program's account page in a tab they can see. If they are
 * signed in, it reads the page's visible text (capture.ts pageTextScript) and sends it to their PointWise server. If
 * not, the tab comes forward and the member signs in: their browser's password manager can fill it, and they finish
 * any verification code or "are you human" check themselves. The extension never types, clicks or reads anything on a
 * sign-in page, never retries a refused page, and never runs on a timer.
 */
import { hostMatches, type ProgramInfo } from './capture.js';

/** How long the extension waits for the member to sign in before skipping a program. */
export const SIGN_IN_WAIT_MS = 10 * 60_000;
/** How often the open tab is looked at while waiting. */
export const POLL_MS = 2_000;
/** A signed-in page that never shows a balance is given this long to finish loading. */
export const LOAD_WAIT_MS = 45_000;

/**
 * What the open tab shows:
 *   balance    signed in, and the page shows a points or miles number: read it
 *   sign-in    a sign-in, verification-code or "are you human" page: the member acts in the tab
 *   blocked    the site refused (access denied, too many requests, unusual activity locked): stop, do not retry
 *   elsewhere  the tab is on another site (a sign-in service, an error page): wait, read nothing
 *   loading    the program's site, but no balance yet: wait a little
 *   missing    the site says the page does not exist (moved or wrong address): stop
 */
export type PageState = 'balance' | 'sign-in' | 'blocked' | 'elsewhere' | 'loading' | 'missing';

const SIGN_IN_URL = /(?:^|[/._-])(?:log-?in|log-?on|sign-?in|signon|auth|authenticate|verify|verification|mfa|otp|challenge|2fa|identity)(?:[/._?#-]|$)/i;
const SIGN_IN_TEXT = /\b(?:sign in|log in|log on|user ?id|username|password|verification code|one-time (?:code|passcode)|security code|two-step|2-step|confirm (?:it's|it is) you|verify (?:your identity|it's you)|are you a robot|verify you are (?:a )?human|captcha)\b/i;
const BLOCKED_TEXT = /\b(?:access denied|request (?:was )?(?:blocked|rejected)|too many requests|you have been blocked|unusual activity[^.]{0,60}(?:locked|suspended|blocked)|account (?:is )?(?:locked|suspended)|service unavailable|error 4(?:03|29))\b/i;
const MISSING_TEXT = /\b(?:page (?:you(?:'re| are) looking for|you requested) (?:has (?:either )?moved|has been moved|(?:does not|doesn't) exist|(?:could not|couldn't|can't|cannot) be found|is (?:no longer )?(?:available|here))|page not found|(?:that|this) page (?:does not|doesn't) exist|(?:information|page) isn't here)\b/i;
const BALANCE_TEXT = /(?:\d{1,3}(?:,\d{3})+|\d{2,9})\s*(?:®\s*)?(?:[A-Z][\w®]*\s+){0,3}(?:points?|pts|miles?)\b|\b(?:points?|miles?)\s*(?:balance|available)?\s*[:\-]?\s*\n?\s*(?:\d{1,3}(?:,\d{3})+|\d{2,9})\b/i;

/** Classifies a tab from its address and (when it is on the program's own site) its visible text. */
export function classifyPage(url: string, text: string | null, program: ProgramInfo): PageState {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return 'elsewhere';
  }
  if (u.protocol !== 'https:' || !hostMatches(u.hostname, program.domains)) return 'elsewhere';
  const t = (text ?? '').slice(0, 30_000);
  if (BLOCKED_TEXT.test(t)) return 'blocked';
  if (SIGN_IN_URL.test(`${u.hostname}${u.pathname}`)) return 'sign-in';
  // checked near the top of the page only, so a link called "page not found help" further down does not count
  if (MISSING_TEXT.test(t.slice(0, 3_000)) && !BALANCE_TEXT.test(t)) return 'missing';
  // a short page that asks to sign in, without a balance on it
  if (SIGN_IN_TEXT.test(t) && !BALANCE_TEXT.test(t)) return 'sign-in';
  if (BALANCE_TEXT.test(t)) return 'balance';
  return 'loading';
}

/** What the background worker does next. */
export type Step =
  | { do: 'read' }
  | { do: 'wait'; ask: boolean }
  | { do: 'stop'; outcome: Outcome; message: string };

export type Outcome = 'read' | 'not-signed-in' | 'blocked' | 'no-balance' | 'no-page' | 'mismatch' | 'failed' | 'skipped';

/**
 * Decides the next step from the page state and how long the program has been waiting.
 * `askedAt` is when the member was first asked to sign in (null: not yet).
 */
export function nextStep(state: PageState, waitedMs: number, askedAt: number | null, program: ProgramInfo): Step {
  if (state === 'balance') return { do: 'read' };
  if (state === 'blocked') return { do: 'stop', outcome: 'blocked', message: `${program.name} refused the page (access denied or too many requests). Nothing was retried; try again later, by hand.` };
  if (state === 'missing') return { do: 'stop', outcome: 'no-page', message: `The ${program.name} site says this page does not exist. Open your points page there yourself and click Capture this page: Refresh uses that page from then on.` };
  if (state === 'sign-in' || state === 'elsewhere') {
    if (waitedMs >= SIGN_IN_WAIT_MS) return { do: 'stop', outcome: 'not-signed-in', message: `Not signed in to ${program.name} within ${SIGN_IN_WAIT_MS / 60_000} minutes; skipped.` };
    return { do: 'wait', ask: askedAt === null };
  }
  // loading: the program's own page without a balance
  if (askedAt === null && waitedMs >= LOAD_WAIT_MS) return { do: 'stop', outcome: 'no-balance', message: `The ${program.name} page did not show a balance. Open it and use Capture this page, or tell PointWise what it shows.` };
  if (waitedMs >= SIGN_IN_WAIT_MS) return { do: 'stop', outcome: 'no-balance', message: `The ${program.name} page did not show a balance; skipped.` };
  return { do: 'wait', ask: false };
}

/**
 * The page a capture was taken on, kept as the program's account page for Refresh: https, on the program's own
 * domains, not a sign-in page, and without the query or fragment (which can carry session values).
 */
export function learnableUrl(tabUrl: string, program: ProgramInfo): string | null {
  let u: URL;
  try {
    u = new URL(tabUrl);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || !hostMatches(u.hostname, program.domains) || SIGN_IN_URL.test(`${u.hostname}${u.pathname}`)) return null;
  return `${u.origin}${u.pathname}`;
}

/** The page Refresh opens: the one the member captured on (still checked), else the program's default. */
export function pageUrlFor(program: ProgramInfo, learned: Record<string, string> | undefined): string {
  const mine = learned?.[program.code];
  return (mine && learnableUrl(mine, program)) || program.refresh!.url;
}

/** The programs that may be refreshed automatically, in the member's chosen order. */
export function refreshable(programs: ProgramInfo[], codes: string[]): ProgramInfo[] {
  const byCode = new Map(programs.map((p) => [p.code, p]));
  return codes.map((c) => byCode.get(c)).filter((p): p is ProgramInfo => !!p && !!p.refresh?.auto);
}

/** The site permissions the extension asks for, once, for these programs (their own domains only). */
export function originsFor(programs: ProgramInfo[]): string[] {
  const out = new Set<string>();
  for (const p of programs) for (const d of p.domains) {
    out.add(`https://${d}/*`);
    out.add(`https://*.${d}/*`);
  }
  return [...out];
}

/** One program's result, as the popup shows it. */
export interface RefreshStatus {
  code: string;
  name: string;
  /** the household member the refresh was for (results are kept per member) */
  memberId?: string | null;
  state: 'waiting' | 'opening' | 'sign-in' | 'reading' | Outcome;
  message: string;
  at: string;
}
