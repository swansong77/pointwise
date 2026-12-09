/**
 * Refresh helper for PointWise Companion (loyalty account pages).
 */
import { hostMatches, type ProgramInfo } from './loyalty-capture.js';

export const SIGN_IN_WAIT_MS = 10 * 60_000;
export const POLL_MS = 2_000;
export const LOAD_WAIT_MS = 45_000;

export type PageState = 'balance' | 'sign-in' | 'blocked' | 'elsewhere' | 'loading' | 'missing';

const SIGN_IN_URL = /(?:^|[/._-])(?:log-?in|log-?on|sign-?in|signon|auth|authenticate|verify|verification|mfa|otp|challenge|2fa|identity)(?:[/._?#-]|$)/i;
const SIGN_IN_TEXT = /\b(?:sign in|log in|log on|user ?id|username|password|verification code|one-time (?:code|passcode)|security code|two-step|2-step|confirm (?:it's|it is) you|verify (?:your identity|it's you)|are you a robot|verify you are (?:a )?human|captcha)\b/i;
const BLOCKED_TEXT = /\b(?:access denied|request (?:was )?(?:blocked|rejected)|too many requests|you have been blocked|unusual activity[^.]{0,60}(?:locked|suspended|blocked)|account (?:is )?(?:locked|suspended)|service unavailable|error 4(?:03|29))\b/i;
const MISSING_TEXT = /\b(?:page (?:you(?:'re| are) looking for|you requested) (?:has (?:either )?moved|has been moved|(?:does not|doesn't) exist|(?:could not|couldn't|can't|cannot) be found|is (?:no longer )?(?:available|here))|page not found|(?:that|this) page (?:does not|doesn't) exist|(?:information|page) isn't here)\b/i;
const BALANCE_TEXT = /(?:\d{1,3}(?:,\d{3})+|\d{2,9})\s*(?:®\s*)?(?:[A-Z][\w®]*\s+){0,3}(?:points?|pts|miles?)\b|\b(?:points?|miles?)\s*(?:balance|available)?\s*[:\-]?\s*\n?\s*(?:\d{1,3}(?:,\d{3})+|\d{2,9})\b/i;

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
  if (MISSING_TEXT.test(t.slice(0, 3_000)) && !BALANCE_TEXT.test(t)) return 'missing';
  if (SIGN_IN_TEXT.test(t) && !BALANCE_TEXT.test(t)) return 'sign-in';
  if (BALANCE_TEXT.test(t)) return 'balance';
  return 'loading';
}

export type Outcome = 'read' | 'not-signed-in' | 'blocked' | 'no-balance' | 'no-page' | 'mismatch' | 'failed' | 'skipped';
export type Step = { do: 'read' } | { do: 'wait'; ask: boolean } | { do: 'stop'; outcome: Outcome; message: string };

export function nextStep(state: PageState, waitedMs: number, askedAt: number | null, program: ProgramInfo): Step {
  if (state === 'balance') return { do: 'read' };
  if (state === 'blocked') return { do: 'stop', outcome: 'blocked', message: `${program.name} refused the page. Try again later by hand.` };
  if (state === 'missing') return { do: 'stop', outcome: 'no-page', message: `The ${program.name} site says this page does not exist. Open your points page and click Capture.` };
  if (state === 'sign-in' || state === 'elsewhere') {
    if (waitedMs >= SIGN_IN_WAIT_MS) return { do: 'stop', outcome: 'not-signed-in', message: `Not signed in to ${program.name} within ${SIGN_IN_WAIT_MS / 60_000} minutes; skipped.` };
    return { do: 'wait', ask: askedAt === null };
  }
  if (askedAt === null && waitedMs >= LOAD_WAIT_MS) return { do: 'stop', outcome: 'no-balance', message: `The ${program.name} page did not show a balance.` };
  if (waitedMs >= SIGN_IN_WAIT_MS) return { do: 'stop', outcome: 'no-balance', message: `The ${program.name} page did not show a balance; skipped.` };
  return { do: 'wait', ask: false };
}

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

export function pageUrlFor(program: ProgramInfo, learned: Record<string, string> | undefined): string {
  const mine = learned?.[program.code];
  return (mine && learnableUrl(mine, program)) || program.refresh!.url;
}

export function refreshable(programs: ProgramInfo[], codes: string[]): ProgramInfo[] {
  const byCode = new Map(programs.map((p) => [p.code, p]));
  return codes.map((c) => byCode.get(c)).filter((p): p is ProgramInfo => !!p && !!p.refresh?.auto);
}

export function originsFor(programs: ProgramInfo[]): string[] {
  const out = new Set<string>();
  for (const p of programs) {
    for (const d of p.domains) {
      out.add(`https://${d}/*`);
      out.add(`https://*.${d}/*`);
    }
  }
  return [...out];
}

export interface RefreshStatus {
  code: string;
  name: string;
  memberId?: string | null;
  state: 'waiting' | 'opening' | 'sign-in' | 'reading' | Outcome;
  message: string;
  at: string;
}
