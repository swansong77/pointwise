// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * The browser seam. The agent engine talks to a PageDriver, never to a browser library directly, so the engine can be
 * Playwright (default), a future OpenClaw or browser-use adapter, or the plain-HTTP driver used in tests.
 * Only two things are possible: open a page, and submit the sign-in (or MFA) form. Nothing else can be clicked.
 */
export interface Page {
  url: string;
  status: number;
  html: string;
  /** the visible text (a real browser's innerText); drivers without one leave it out and the HTML is reduced to text */
  text?: string;
  /** a real browser says whether a CAPTCHA is on screen; without it the HTML's CAPTCHA markup counts */
  captcha?: boolean;
}

export interface StoredCookie {
  name: string;
  value: string;
  domain: string;
  expires?: number;
}

export interface PageDriver {
  goto(url: string): Promise<Page>;
  /** fills the named fields of the form posting to `action` and submits it */
  submitForm(action: string, fields: Record<string, string>): Promise<Page>;
  cookies(): Promise<StoredCookie[]>;
  setCookies(c: StoredCookie[]): Promise<void>;
  close(): Promise<void>;
}

export type DriverFactory = () => Promise<PageDriver>;

/** Plain HTTP with a cookie jar: enough for server-rendered pages and the mock site. */
export class FetchDriver implements PageDriver {
  private jar = new Map<string, StoredCookie>();

  constructor(private readonly http: typeof fetch = fetch) {}

  private header(url: string): string {
    const host = new URL(url).hostname;
    return [...this.jar.values()].filter((c) => host === c.domain || host.endsWith(`.${c.domain}`)).map((c) => `${c.name}=${c.value}`).join('; ');
  }

  private keep(url: string, r: Response) {
    const host = new URL(url).hostname;
    const set = (r.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
    for (const line of set) {
      const [pair, ...attrs] = line.split(';');
      const i = pair.indexOf('=');
      if (i < 1) continue;
      const maxAge = attrs.map((a) => a.trim()).find((a) => /^max-age=/i.test(a));
      const c: StoredCookie = { name: pair.slice(0, i).trim(), value: pair.slice(i + 1).trim(), domain: host, expires: maxAge ? Date.now() / 1000 + Number(maxAge.split('=')[1]) : undefined };
      if (maxAge && Number(maxAge.split('=')[1]) <= 0) this.jar.delete(c.name);
      else this.jar.set(c.name, c);
    }
  }

  private async follow(url: string, init: RequestInit, hops = 0): Promise<Page> {
    const r = await this.http(url, { ...init, headers: { ...(init.headers as Record<string, string>), cookie: this.header(url) }, redirect: 'manual', signal: AbortSignal.timeout(20_000) });
    this.keep(url, r);
    const loc = r.headers.get('location');
    if (r.status >= 300 && r.status < 400 && loc && hops < 5) return this.follow(new URL(loc, url).toString(), { method: 'GET' }, hops + 1);
    return { url, status: r.status, html: (await r.text()).slice(0, 2_000_000) };
  }

  goto(url: string) {
    return this.follow(url, { method: 'GET' });
  }

  submitForm(action: string, fields: Record<string, string>) {
    return this.follow(action, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() });
  }

  async cookies() {
    return [...this.jar.values()];
  }

  async setCookies(c: StoredCookie[]) {
    for (const x of c) this.jar.set(x.name, x);
  }

  async close() {
    this.jar.clear();
  }
}

/**
 * What the member would read on the page: the browser's visible text when the driver has it, else the HTML without
 * scripts, styles and tags. Phrases are judged on this, never on raw HTML: a site ships its error messages ("your account
 * has been locked", "unusual activity") inside its scripts on every page, and those must not stop a run.
 */
export function visibleText(p: Page): string {
  if (typeof p.text === 'string') return p.text.slice(0, 200_000);
  return p.html
    .slice(0, 2_000_000)
    .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .slice(0, 200_000);
}

type Signal = 'THROTTLED' | 'ACCESS_DENIED' | 'CAPTCHA' | 'MFA_REQUIRED' | 'RESTRICTED' | 'UNAVAILABLE';
/** A detector: an HTTP status, a phrase in the visible text, or (CAPTCHA only) the widget's markup. */
interface Detector {
  signal: Signal;
  status?: (s: number) => boolean;
  phrase?: RegExp;
  markup?: RegExp;
}
const DETECTORS: Detector[] = [
  { signal: 'THROTTLED', status: (s) => s === 429, phrase: /too many requests|rate limit(ed)?|slow down/i },
  // the widget itself is markup (an iframe or a container), so it is looked for in the HTML
  { signal: 'CAPTCHA', markup: /class="[^"]*\b(g-recaptcha|h-captcha|cf-turnstile|captcha-container)\b|data-captcha\b/i, phrase: /verify (that )?you('| a)re (a )?human/i },
  { signal: 'RESTRICTED', status: (s) => s === 423, phrase: /account (is |has been )?(temporarily )?(locked|restricted|suspended)/i },
  { signal: 'ACCESS_DENIED', status: (s) => s === 403, phrase: /access denied|request blocked|unusual activity/i },
  // identity checks are worded many ways: "verify your identity" and "confirm it's you" (with a choice of where to send a
  // code, as American Express asks) count as well as the code prompt itself
  {
    signal: 'MFA_REQUIRED',
    markup: /\bdata-mfa\b/i,
    phrase: /one-time (pass)?code|verification code|security code|two-step verification|two-factor|enter the code we sent|verify your identity|verify (that )?it('|’)?s (really )?you|confirm (that )?it('|’)?s (really )?you|we need to (verify|confirm) (it('|’)?s you|your identity)/i,
  },
  { signal: 'UNAVAILABLE', status: (s) => s >= 500 },
];

/** The first push-back on a page and why: the HTTP status, or the words the page shows (for the member to check). */
export function detectSignal(p: Page): { signal: Signal; evidence: string } | null {
  let text: string | null = null;
  for (const d of DETECTORS) {
    if (d.status?.(p.status)) return { signal: d.signal, evidence: `HTTP ${p.status}` };
    const markup = d.signal === 'CAPTCHA' && typeof p.captcha === 'boolean' ? p.captcha : !!d.markup?.test(p.html);
    if (markup) return { signal: d.signal, evidence: 'the page shows the check' };
    if (d.phrase) {
      text ??= visibleText(p);
      const m = d.phrase.exec(text);
      if (m) return { signal: d.signal, evidence: `the page says "${text.slice(Math.max(0, m.index - 40), m.index + m[0].length + 40).trim()}"` };
    }
  }
  return null;
}

/**
 * Push-back detectors. Each one names a signal the site sent (rate limit, block, CAPTCHA, MFA, restriction, outage); the
 * run stops — the engine never tries to get past it.
 */
export const DEFAULT_DETECTORS: Array<{ signal: Signal; test: (p: Page) => boolean }> = DETECTORS.map((d) => ({
  signal: d.signal,
  test: (p: Page) => detectSignal(p)?.signal === d.signal,
}));
