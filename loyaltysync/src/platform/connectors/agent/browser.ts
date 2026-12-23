// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * The selector-level browser seam that recipes run on. Two engines implement it with Playwright:
 *   - headless (inside a sync service), with cookies kept in the vault;
 *   - the local runner (sync-runner/), a real Chrome window with a persistent profile on the member's own computer.
 * Only these operations exist: open a page, fill a field, click, read. Nothing hides automation (honest user agent, no
 * fingerprint or stealth tricks), and nothing here solves a CAPTCHA or an MFA prompt.
 */
import { Page as Snapshot, StoredCookie } from './driver';

export type { Snapshot };

export interface ReadSpec {
  selector: string;
  attr?: string;
}

export interface BrowserSession {
  goto(url: string): Promise<Snapshot>;
  fill(selector: string, value: string): Promise<void>;
  /** clicks and waits for the page to settle (navigation or network idle) */
  click(selector: string): Promise<Snapshot>;
  exists(selector: string): Promise<boolean>;
  /** whether a visible element matches (sign-in forms: hidden copies of a field must not be picked); defaults to exists */
  visible?(selector: string): Promise<boolean>;
  /** the first match's text (or attribute); null when absent */
  read(spec: ReadSpec): Promise<string | null>;
  /** every match's text (or attribute), visible ones first, up to a limit; defaults to the first match */
  readAll?(spec: ReadSpec): Promise<string[]>;
  /** one map per element matching `item`, each field read inside that element */
  readList(item: string, fields: Record<string, ReadSpec>): Promise<Array<Record<string, string | null>>>;
  /** clicks `button` inside the `item` element whose `keySpec` value equals `key` */
  clickInItem(item: string, keySpec: ReadSpec, key: string, button: string): Promise<Snapshot | null>;
  snapshot(): Promise<Snapshot>;
  cookies(): Promise<StoredCookie[]>;
  setCookies(c: StoredCookie[]): Promise<void>;
  /** the local runner shows the window and asks the member to act; headless engines cannot */
  bringToFront?(message: string): Promise<void>;
  close(): Promise<void>;
}

export type SessionFactory = () => Promise<BrowserSession>;

/* eslint-disable @typescript-eslint/no-explicit-any */
type PwPage = any;
type PwContext = any;

/** A BrowserSession over a Playwright page (playwright or playwright-core, loaded by the caller). */
export class PlaywrightSession implements BrowserSession {
  private last = 0;

  constructor(
    private readonly page: PwPage,
    private readonly context: PwContext,
    private readonly onClose: () => Promise<void>,
    private readonly timeoutMs = 30_000,
  ) {}

  private async snap(status?: number): Promise<Snapshot> {
    // what the member would see: the visible text, and whether a CAPTCHA is actually on screen (many sign-in pages carry
    // an invisible one that only appears when the site is suspicious)
    const seen = await this.page
      .evaluate(() => ({
        text: document.body ? document.body.innerText : '',
        captcha: Array.from(document.querySelectorAll('.g-recaptcha, .h-captcha, .cf-turnstile, [class*="captcha-container"], [data-captcha], iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"]')).some((e) => {
          const b = e.getBoundingClientRect();
          const st = getComputedStyle(e);
          return b.width > 20 && b.height > 20 && st.visibility !== 'hidden' && st.display !== 'none';
        }),
      }))
      .catch(() => undefined);
    return { url: this.page.url(), status: status ?? this.last ?? 200, html: await this.page.content(), ...(seen ? { text: seen.text, captcha: seen.captcha } : {}) };
  }

  async goto(url: string) {
    const r = await this.page.goto(url, { waitUntil: 'domcontentloaded', timeout: this.timeoutMs });
    await this.page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    this.last = r?.status() ?? 200;
    return this.snap(this.last);
  }

  /** forms are filled and clicked on visible elements only: a page often keeps hidden copies of a field or a button */
  private shown(selector: string) {
    return this.page.locator(selector).filter({ visible: true }).first();
  }

  async fill(selector: string, value: string) {
    await this.shown(selector).fill(value, { timeout: this.timeoutMs });
  }

  async click(selector: string) {
    const nav = this.page.waitForNavigation({ timeout: 15_000 }).catch(() => null);
    await this.shown(selector).click({ timeout: this.timeoutMs });
    const r = await nav;
    await this.page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    if (r) this.last = r.status();
    return this.snap();
  }

  async exists(selector: string) {
    return (await this.page.locator(selector).count()) > 0;
  }

  async visible(selector: string) {
    return (await this.page.locator(selector).filter({ visible: true }).count()) > 0;
  }

  async read(spec: ReadSpec) {
    const loc = this.page.locator(spec.selector).first();
    if ((await this.page.locator(spec.selector).count()) === 0) return null;
    return spec.attr ? loc.getAttribute(spec.attr) : (await loc.innerText()).trim();
  }

  async readAll(spec: ReadSpec) {
    return this.page.$$eval(
      spec.selector,
      (els: Element[], attr: string | null) => {
        const shown = (e: Element) => {
          const b = e.getBoundingClientRect();
          return b.width > 0 && b.height > 0 && getComputedStyle(e).visibility !== 'hidden';
        };
        const visible = els.filter(shown);
        // a hidden copy may hold an old or a sample value: only when nothing is on screen
        return (visible.length ? visible : els)
          .slice(0, 40)
          .map((e) => (attr ? e.getAttribute(attr) : ((e as HTMLElement).innerText ?? e.textContent)) ?? '')
          .map((t) => t.trim())
          .filter(Boolean);
      },
      spec.attr ?? null,
    );
  }

  async readList(item: string, fields: Record<string, ReadSpec>) {
    return this.page.$$eval(
      item,
      (els: Element[], defs: Record<string, ReadSpec>) =>
        els.map((el) => {
          const out: Record<string, string | null> = {};
          for (const [k, d] of Object.entries(defs)) {
            const t = d.selector === ':scope' ? el : el.querySelector(d.selector);
            out[k] = !t ? null : d.attr ? t.getAttribute(d.attr) : ((t as HTMLElement).innerText ?? t.textContent ?? '').trim();
          }
          return out;
        }),
      fields,
    );
  }

  async clickInItem(item: string, keySpec: ReadSpec, key: string, button: string) {
    const items = this.page.locator(item);
    const n = await items.count();
    for (let i = 0; i < n; i++) {
      const el = items.nth(i);
      const k = keySpec.selector === ':scope' ? (keySpec.attr ? await el.getAttribute(keySpec.attr) : await el.innerText()) : await (async () => {
        const t = el.locator(keySpec.selector).first();
        if ((await el.locator(keySpec.selector).count()) === 0) return null;
        return keySpec.attr ? t.getAttribute(keySpec.attr) : t.innerText();
      })();
      if ((k ?? '').trim() !== key) continue;
      const nav = this.page.waitForNavigation({ timeout: 15_000 }).catch(() => null);
      await el.locator(button).first().click({ timeout: this.timeoutMs });
      await nav;
      await this.page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
      return this.snap();
    }
    return null;
  }

  snapshot() {
    return this.snap();
  }

  async cookies() {
    return ((await this.context.cookies()) as Array<{ name: string; value: string; domain: string; expires: number }>).map((c) => ({ name: c.name, value: c.value, domain: c.domain.replace(/^\./, ''), expires: c.expires > 0 ? c.expires : undefined }));
  }

  async setCookies(c: StoredCookie[]) {
    if (c.length) await this.context.addCookies(c.map((x) => ({ name: x.name, value: x.value, domain: x.domain, path: '/', expires: x.expires ?? -1 })));
  }

  async bringToFront(_message: string) {
    await this.page.bringToFront().catch(() => undefined);
  }

  close() {
    return this.onClose();
  }
}

/**
 * Headless Chromium for a sync service (playwright-core; the service image installs the browser). Each run gets a fresh
 * context; the session lives in the vault as cookies.
 */
export function headlessFactory(executablePath?: string): SessionFactory {
  return async () => {
    // optional dependency, typed locally so a service builds without it
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const pw = require('playwright-core') as { chromium: { launch(o: Record<string, unknown>): Promise<any>; executablePath(): string } };
    const browser = await pw.chromium.launch({ headless: true, executablePath: executablePath || process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });
    const context = await browser.newContext({ locale: 'en-US' });
    const page = await context.newPage();
    return new PlaywrightSession(page, context, () => browser.close());
  };
}
