import { expect, test, type Page } from '@playwright/test';
import { DEMO, uiLogin } from './helpers';

/** Security phase 3 (M-3): pages run with a per-request nonce CSP and nothing the app does is blocked by it. */

/** Collects CSP violations reported by the browser on this page. */
function watchViolations(page: Page): string[] {
  const seen: string[] = [];
  page.on('console', (m) => {
    if (/Content Security Policy|Content-Security-Policy/i.test(m.text())) seen.push(m.text());
  });
  return seen;
}

test.describe('Content-Security-Policy', () => {
  test('PW-CSP-01 each page gets its own nonce, every script carries it, and inline scripts are not allowed', async ({ page, request }) => {
    const a = (await request.get('/login')).headers()['content-security-policy'];
    const b = (await request.get('/login')).headers()['content-security-policy'];
    expect(a).toMatch(/script-src 'self' 'nonce-[^']+' 'strict-dynamic'/);
    expect(a).not.toBe(b);
    expect(a.split('; ').find((d) => d.startsWith('script-src'))).not.toContain('unsafe-inline');

    const res = await page.goto('/login');
    const nonce = /'nonce-([^']+)'/.exec(res!.headers()['content-security-policy'])![1];
    const scripts = await page.locator('script').evaluateAll((els) => els.map((e) => ({ src: e.getAttribute('src'), nonce: (e as HTMLScriptElement).nonce })));
    expect(scripts.length).toBeGreaterThan(0);
    for (const s of scripts) expect(s.nonce, `script ${s.src ?? '(inline)'}`).toBe(nonce);

    // injected markup (what an XSS bug would let through) cannot run inline code, and the browser reports the block
    const blocked = await page.evaluate(
      () =>
        new Promise<{ ran: boolean; reported: boolean }>((resolve) => {
          let reported = false;
          document.addEventListener('securitypolicyviolation', () => (reported = true));
          document.body.insertAdjacentHTML('beforeend', '<img src="/__missing__.png" onerror="window.__injected = true">');
          setTimeout(() => resolve({ ran: (window as unknown as { __injected?: boolean }).__injected === true, reported }), 1500);
        }),
    );
    expect(blocked).toEqual({ ran: false, reported: true });
  });

  test('PW-CSP-02 signed-in pages work with no CSP violations', async ({ page }) => {
    const violations = watchViolations(page);
    await uiLogin(page, DEMO.email, DEMO.password);
    for (const path of ['/dashboard', '/wallet', '/spending', '/settings', '/offers', '/portfolio']) {
      await page.goto(path);
      await expect(page.locator('main')).toBeVisible();
    }
    expect(violations).toEqual([]);
  });

  test('PW-CSP-03 the offline page runs its own script under the file policy', async ({ page }) => {
    const violations = watchViolations(page);
    const res = await page.goto('/offline.html');
    expect(res!.headers()['content-security-policy']).toContain("script-src 'self'");
    // offline.js ran: with nothing saved it shows the "no card guide" note
    await expect(page.locator('#none')).toBeVisible();
    expect(violations).toEqual([]);
  });
});
