import { expect, test } from '@playwright/test';
import { apiRegister, uiLogin } from './helpers';

const H = (t: string) => ({ Authorization: `Bearer ${t}` });

/**
 * Every main route loads, and moving between sections never shows "Application error", in a browser whose scroll
 * methods return Promises (current Chrome does; the Chromium these tests run on does not, so the init script makes it).
 * An effect that returned scrollIntoView()'s Promise made React call it as the cleanup on every link (Dec 2026).
 */
test.describe('Route smoke', () => {
  test.beforeEach(async ({ context }) => {
    await context.addInitScript(() => {
      const promised = <T extends object>(proto: T, name: string) => {
        const real = (proto as Record<string, unknown>)[name] as ((...a: unknown[]) => unknown) | undefined;
        if (typeof real !== 'function') return;
        Object.defineProperty(proto, name, {
          configurable: true,
          writable: true,
          value(this: unknown, ...args: unknown[]) {
            real.apply(this, args);
            return Promise.resolve();
          },
        });
      };
      for (const m of ['scrollIntoView', 'scrollTo', 'scrollBy', 'scroll']) promised(Element.prototype, m);
      for (const m of ['scrollTo', 'scrollBy', 'scroll']) promised(window, m);
    });
  });

  test('SMOKE-01 the main routes load and the sections link to each other with no page errors', async ({ page, request, isMobile }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(`${page.url()}: ${e.message}`));
    const u = await apiRegister(request);
    await uiLogin(page, u.email);
    const members = await (await request.get('/api/v1/household/members', { headers: H(u.token) })).json();
    const acct = (await (await request.post('/api/v1/loyalty/accounts', { headers: H(u.token), data: { profileId: members[0].id, customName: 'Smoke Test Miles', customKind: 'AIRLINE', balance: 1_000 } })).json()).id as string;

    for (const path of ['/', '/dashboard', '/loyalty', '/loyalty?tab=overview', `/loyalty/accounts/${acct}/edit`, '/cards', '/certificates', '/settings']) {
      await page.goto(path);
      await expect(page.locator('main h1').first()).toBeVisible();
      await expect(page.getByText('Application error')).toHaveCount(0);
    }

    // client-side navigation, where an effect's cleanup runs
    await page.goto('/dashboard');
    for (const section of ['loyalty', 'cards', 'certificates', 'planning', 'home']) {
      if (isMobile) {
        await page.getByTestId('bottom-more').click();
        await page.getByRole('navigation', { name: 'All sections' }).getByTestId(`section-${section}`).click();
      } else {
        await page.getByTestId(`section-${section}`).click();
      }
      await expect(page.locator('main h1').first()).toBeVisible();
      await expect(page.getByText('Application error')).toHaveCount(0);
    }
    // and the section tabs inside one section
    await page.goto('/loyalty');
    for (const tab of ['Overview', 'Programs & Balances', 'Accounts']) {
      await page.getByTestId('section-tabs').getByRole('link', { name: tab, exact: true }).click();
      await expect(page.locator('main h1').first()).toBeVisible();
    }
    await expect(page.getByText('Application error')).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
