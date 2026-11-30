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
 * Generic push-back detectors. A site script may add its own; these catch the common shapes. When one matches, the
 * run stops — the engine never tries to get past it.
 */
export const DEFAULT_DETECTORS: Array<{ signal: 'THROTTLED' | 'ACCESS_DENIED' | 'CAPTCHA' | 'MFA_REQUIRED' | 'RESTRICTED' | 'UNAVAILABLE'; test: (p: Page) => boolean }> = [
  { signal: 'THROTTLED', test: (p) => p.status === 429 || /too many requests|rate limit(ed)?|slow down/i.test(p.html.slice(0, 20_000)) },
  { signal: 'CAPTCHA', test: (p) => /g-recaptcha|h-captcha|cf-turnstile|data-captcha|captcha-container|verify (that )?you('| a)re (a )?human/i.test(p.html) },
  { signal: 'RESTRICTED', test: (p) => p.status === 423 || /account (is |has been )?(temporarily )?(locked|restricted|suspended)/i.test(p.html) },
  { signal: 'ACCESS_DENIED', test: (p) => p.status === 403 || /access denied|request blocked|unusual activity/i.test(p.html.slice(0, 20_000)) },
  { signal: 'MFA_REQUIRED', test: (p) => /data-mfa|one-time (pass)?code|verification code|two-step verification|enter the code we sent/i.test(p.html) },
  { signal: 'UNAVAILABLE', test: (p) => p.status >= 500 },
];
