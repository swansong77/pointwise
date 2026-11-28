import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { apiAddCard, apiRegister, uiLogin } from './helpers';

/** Phone app, phase 4: the main pages at phone size. AUDIT mode prints findings instead of failing (used to measure). */
const AUDIT = process.env.MOBILE_AUDIT === '1';
const PAGES = ['/dashboard', '/wallet', '/spending', '/benefits', '/offers', '/offers/plan', '/cashback', '/loyalty', '/household', '/import', '/notifications', '/settings', '/copilot', '/chief-of-staff', '/portfolio', '/five24', '/next-card', '/travel', '/merchants', '/calculator', '/nearby', '/search', '/assistant', '/benefits/audit', '/offers/inventory', '/offers/savings'];

async function measure(page: Page) {
  const overflow = await page.evaluate(() => {
    const w = document.documentElement.clientWidth;
    const wide = [...document.querySelectorAll('body *')]
      .filter((e) => {
        const r = e.getBoundingClientRect();
        return r.right > w + 1 && r.width > 0 && getComputedStyle(e).position !== 'fixed' && !e.closest('[data-scroll-x]');
      })
      .slice(0, 3)
      .map((e) => `${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}.${(e.getAttribute('class') ?? '').split(' ').slice(0, 3).join('.')} ${(e.textContent ?? '').trim().slice(0, 30)}`);
    return { scroll: document.documentElement.scrollWidth - w, wide };
  });
  const smallInputs = await page.evaluate(() =>
    [...document.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=file]), select, textarea')]
      .filter((e) => (e as HTMLElement).offsetParent !== null && parseFloat(getComputedStyle(e).fontSize) < 16).length,
  );
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).analyze();
  const serious = axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}(${v.nodes.length}): ${v.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(' | ')}`);
  return { ...overflow, smallInputs, serious };
}

test.describe('at phone size', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test('PW-MOB-01 the main pages fit the screen, inputs do not zoom on iPhone, tap targets and contrast pass', async ({ page, request }) => {
    test.setTimeout(240_000);
    const u = await apiRegister(request);
    await apiAddCard(request, u.token, 'contoso-gold', undefined, '1234');
    await uiLogin(page, u.email);
    const report: Record<string, unknown> = {};
    for (const path of PAGES) {
      await page.goto(path);
      await page.waitForLoadState('networkidle').catch(() => undefined);
      // finish fade-ins so contrast is measured on the final colours (endless spinners cannot be finished)
      await page.evaluate(() =>
        document.getAnimations?.().forEach((a) => {
          try {
            a.finish();
          } catch {
            /* an endless animation */
          }
        }),
      );
      const m = await measure(page);
      if (AUDIT) {
        if (m.scroll > 0 || m.smallInputs || m.serious.length) report[path] = m;
        continue;
      }
      expect.soft(m.scroll, `${path} scrolls sideways: ${m.wide.join('; ')}`).toBeLessThanOrEqual(0);
      expect.soft(m.smallInputs, `${path} has inputs under 16px (iPhone zooms in)`).toBe(0);
      expect.soft(m.serious, `${path} accessibility`).toEqual([]);
    }
    if (AUDIT) console.log('MOBILE_AUDIT ' + JSON.stringify(report, null, 1));
  });
});

test('PW-MOB-02 on a desktop the fields keep their smaller text; PointWise declares itself a Home Screen web app', async ({ page, request }) => {
  const u = await apiRegister(request);
  await uiLogin(page, u.email);
  await page.goto('/settings');
  const sizes = await page.evaluate(() => [...document.querySelectorAll('input:not([type=checkbox]), select')].filter((e) => (e as HTMLElement).offsetParent !== null).map((e) => getComputedStyle(e).fontSize));
  expect(sizes.length).toBeGreaterThan(0);
  expect([...new Set(sizes)]).toEqual(['14px']);
  await expect(page.locator('meta[name="mobile-web-app-capable"], meta[name="apple-mobile-web-app-capable"]').first()).toHaveAttribute('content', 'yes');
  await expect(page.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute('content', 'PointWise');
  await expect(page.locator('meta[name="apple-mobile-web-app-status-bar-style"]')).toHaveAttribute('content', 'default');
});

