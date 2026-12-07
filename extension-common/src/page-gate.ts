/**
 * Whether an open bank or program page can be read yet, for the guided refresh and automatic reading (pure; unit-tested
 * in Node). From the address and the visible text only.
 *   sign-in  a sign-in, verification-code or "are you human" page: the member acts in the tab
 *   blocked  the site refused (access denied, too many requests, locked): stop, never retry
 *   ready    signed in on the site: read it
 *   wait     still loading, or not on the site
 */
export type Gate = 'sign-in' | 'blocked' | 'ready' | 'wait';

const SIGN_IN_URL = /(?:^|[/._-])(?:log-?in|log-?on|sign-?in|signon|auth|authenticate|verify|verification|mfa|otp|challenge|2fa|identity)(?:[/._?#-]|$)/i;
const SIGN_IN_TEXT = /\b(?:sign in|log in|log on|user ?id|username|password|verification code|one-time (?:code|passcode)|security code|two-step|2-step|confirm (?:it's|it is) you|verify (?:your identity|it's you)|are you a robot|verify you are (?:a )?human|captcha)\b/i;
const BLOCKED_TEXT = /\b(?:access denied|request (?:was )?(?:blocked|rejected)|too many requests|you have been blocked|unusual activity[^.]{0,60}(?:locked|suspended|blocked)|account (?:is )?(?:locked|suspended)|service unavailable|error 4(?:03|29))\b/i;
/** signs of a signed-in account page: money, a card number's last digits, or a sign-out link */
const SIGNED_IN = /\$\s?\d|(?:ending in|[•*]{2,}|\.{3}|…)\s*\d{4,5}\b|\b(?:sign out|log out|logout)\b/i;

export function pageGate(url: string, text: string | null, onSite: (host: string) => boolean): Gate {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return 'wait';
  }
  if (u.protocol !== 'https:' || !onSite(u.hostname)) return 'wait';
  const t = (text ?? '').slice(0, 30_000);
  if (BLOCKED_TEXT.test(t)) return 'blocked';
  if (SIGN_IN_URL.test(`${u.hostname}${u.pathname}`)) return 'sign-in';
  if (SIGNED_IN.test(t)) return 'ready';
  if (SIGN_IN_TEXT.test(t)) return 'sign-in';
  return 'wait';
}
