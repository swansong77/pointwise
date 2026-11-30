// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * Playwright-backed PageDriver (playwright-core is an optional dependency; the image installs it only with the agent
 * profile). Headless Chromium with a normal, honest user agent — nothing that hides automation.
 */
import { DriverFactory, Page, PageDriver, StoredCookie } from './driver';

/* eslint-disable @typescript-eslint/no-explicit-any */
type PlaywrightLike = { chromium: { launch(o: Record<string, unknown>): Promise<any> } };

export function playwrightFactory(executablePath?: string): DriverFactory {
  return async () => {
    // optional dependency: typed locally so the service builds without it
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const pw = require('playwright-core') as PlaywrightLike;
    const browser = await pw.chromium.launch({ headless: true, executablePath: executablePath || process.env.LS_CHROMIUM_PATH || undefined });
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const snap = async (status: number): Promise<Page> => ({ url: page.url(), status, html: await page.content() });
    const driver: PageDriver = {
      async goto(url) {
        const r = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
        return snap(r?.status() ?? 0);
      },
      async submitForm(action, fields) {
        const form = page.locator(`form[action="${new URL(action).pathname}"], form[action="${action}"]`).first();
        for (const [name, value] of Object.entries(fields)) await form.locator(`[name="${name}"]`).fill(value);
        const [resp] = await Promise.all([page.waitForNavigation({ timeout: 30_000 }).catch(() => null), form.locator('[type=submit]').first().click()]);
        return snap(resp?.status() ?? 200);
      },
      async cookies() {
        return ((await ctx.cookies()) as Array<{ name: string; value: string; domain: string; expires: number }>).map((c) => ({ name: c.name, value: c.value, domain: c.domain.replace(/^\./, ''), expires: c.expires > 0 ? c.expires : undefined }));
      },
      async setCookies(c: StoredCookie[]) {
        await ctx.addCookies(c.map((x) => ({ name: x.name, value: x.value, domain: x.domain, path: '/', expires: x.expires ?? -1 })));
      },
      async close() {
        await browser.close();
      },
    };
    return driver;
  };
}
