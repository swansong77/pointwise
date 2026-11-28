import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { apiAddCard, apiRegister, uiLogin } from './helpers';

/** Phone app, phase 2: offline page with the "Which card to use" sheet; nothing from the API is cached; sign-out removes it. */
const cachedUrls = (page: Page) =>
  page.evaluate(async () => {
    const out: Record<string, string[]> = {};
    for (const name of await caches.keys()) out[name] = (await (await caches.open(name)).keys()).map((r) => new URL(r.url).pathname);
    return out;
  });

test('PW-OFF-01 offline: the card guide is on the device, nothing from the API is cached, and sign-out removes it', async ({ page, request, context }) => {
  const u = await apiRegister(request);
  await apiAddCard(request, u.token, 'contoso-gold', undefined, '1234');
  await uiLogin(page, u.email);
  await expect(page.getByTestId('best-by-category')).toContainText('Contoso Gold');
  // the service worker takes control and the sheet is saved on the device
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await expect.poll(() => page.evaluate(async () => !!(await (await caches.open('pw-private-v1')).match('/__pw/offline-sheet.json')))).toBe(true);
  await page.goto('/wallet');

  // nothing private in any cache: no API responses, no page HTML, only the offline page, assets and the one sheet
  const cached = await cachedUrls(page);
  const all = Object.values(cached).flat();
  expect(all.filter((p) => p.startsWith('/api/'))).toEqual([]);
  expect(all.filter((p) => !p.startsWith('/_next/static/') && !p.startsWith('/icons/') && !p.startsWith('/logo/')).sort()).toEqual([
    '/__pw/offline-sheet.json',
    '/offline.html',
    '/offline.js',
  ]);

  // offline: any page opens the offline page with the guide
  await context.setOffline(true);
  await page.goto('/offers');
  await expect(page.getByRole('status')).toContainText('You are offline');
  await expect(page.getByRole('heading', { name: 'Which card to use' })).toBeVisible();
  await expect(page.locator('#rows')).toContainText('Contoso Gold ··1234');
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);

  // back online, sign out: the guide is gone from the device
  await context.setOffline(false);
  await page.goto('/dashboard');
  await page.getByTestId('sign-out').click();
  await expect(page).toHaveURL(/\/login/);
  await expect.poll(() => page.evaluate(() => caches.has('pw-private-v1'))).toBe(false);
  await context.setOffline(true);
  await page.goto('/wallet');
  await expect(page.getByText('No card guide is saved on this device yet')).toBeVisible();
  await context.setOffline(false);
});

test("PW-OFF-02 a new sign-in on the same device never sees the previous person's guide", async ({ page, request }) => {
  const a = await apiRegister(request);
  await apiAddCard(request, a.token, 'contoso-gold', undefined, '1234');
  await uiLogin(page, a.email);
  await expect.poll(() => page.evaluate(async () => !!(await (await caches.open('pw-private-v1')).match('/__pw/offline-sheet.json')))).toBe(true);
  // the session is lost (cookies cleared, as when it expires): the sign-in page clears what was kept
  await page.context().clearCookies();
  await page.goto('/login');
  await expect.poll(() => page.evaluate(() => caches.has('pw-private-v1'))).toBe(false);
});
