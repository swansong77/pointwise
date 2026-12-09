import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { apiRegister, uiLogin } from './helpers';

/**
 * The section navigation (docs/navigation-review.md): nine sections in the sidebar, the section's pages as tabs, a bottom bar on
 * phones, and every top task reachable in two clicks from Home or by search. Runs on desktop and on a Pixel 7.
 */

const tabs = (page: Page) => page.getByTestId('section-tabs');

async function openSection(page: Page, id: string, isMobile: boolean) {
  if (isMobile) {
    await page.getByTestId('bottom-more').click();
    await page.getByRole('navigation', { name: 'All sections' }).getByTestId(`section-${id}`).click();
  } else {
    await page.getByTestId(`section-${id}`).click();
  }
}

test.describe('Section navigation', () => {
  test('PW-NAV-01 the sidebar has nine sections and Home is the Chief of Staff briefing', async ({ page, request, isMobile }) => {
    test.skip(isMobile, 'the sidebar is a desktop layout');
    const u = await apiRegister(request);
    await uiLogin(page, u.email);
    await expect(page).toHaveURL(/\/dashboard/);
    await expect(page.getByTestId('section-sidebar').getByRole('link')).toHaveCount(9);
    await expect(page.getByTestId('section-home')).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('chief-center')).toBeVisible();
    await expect(tabs(page).getByRole('link', { name: 'Action Center' })).toBeVisible();
  });

  // each persona's top task, in clicks from Home: section → tab (→ sub-link)
  const TASKS: Array<[string, string, string, RegExp]> = [
    ['find a card (new user)', 'cards', 'Wallet', /\/wallet/],
    ['find an offer (optimizer)', 'cards', 'Offers', /\/offers$/],
    ['find a certificate (travel user)', 'certificates', 'Overview', /\/certificates/],
    ['review points balances (travel user)', 'loyalty', 'Accounts', /\/loyalty$/],
    ['ask AI for advice (copilot user)', 'copilot', 'AI Chat', /\/assistant/],
    ['plan a purchase (power user)', 'planning', 'Shopping Planner', /\/offers\/plan/],
    ['plan a trip (travel user)', 'planning', 'Travel Planner', /\/travel/],
    ['manage the household (household manager)', 'household', 'Members', /\/household/],
  ];
  for (const [what, section, tab, url] of TASKS) {
    test(`PW-NAV-02 ${what} in two clicks`, async ({ page, request, isMobile }) => {
      const u = await apiRegister(request);
      await uiLogin(page, u.email);
      await openSection(page, section, isMobile);
      await tabs(page).getByRole('link', { name: tab, exact: true }).click();
      await expect(page).toHaveURL(url);
      await expect(page.locator('main h1')).toBeVisible();
    });
  }

  test('PW-NAV-03 expiring things are one tap away in the Action Center', async ({ page, request, isMobile }) => {
    const u = await apiRegister(request);
    await uiLogin(page, u.email);
    if (isMobile) await page.getByTestId('bottom-actions').click();
    else await tabs(page).getByRole('link', { name: 'Action Center' }).click();
    await expect(page).toHaveURL(/\/action-center/);
    await expect(page.getByTestId('action-kinds')).toContainText('Expiring certificates');
  });

  test('PW-NAV-04 Loyalty has one menu, its views live in the address, and old addresses still open', async ({ page, request, isMobile }) => {
    const u = await apiRegister(request);
    await uiLogin(page, u.email);
    await openSection(page, 'loyalty', isMobile);
    // no second tab bar on the page
    await expect(page.getByRole('tablist', { name: 'Loyalty' })).toHaveCount(0);
    await tabs(page).getByRole('link', { name: 'Status & Memberships' }).click();
    await expect(page).toHaveURL(/tab=status/);
    await expect(page.getByTestId('status-tab')).toBeVisible();
    await expect(tabs(page).getByRole('link', { name: 'Status & Memberships' })).toHaveAttribute('aria-current', 'page');
    // each view has its own header; the type filter belongs to Programs & Balances only
    await expect(page.locator('main h1')).toHaveText('Status & Memberships');
    await expect(page.getByTestId('program-type-filter')).toHaveCount(0);
    await tabs(page).getByRole('link', { name: 'Programs & Balances' }).click();
    await expect(page.locator('main h1')).toHaveText('Programs & Balances');
    await expect(page.getByTestId('program-type-filter')).toBeVisible();
    // old addresses
    await page.goto('/loyalty?tab=miles');
    await expect(page).toHaveURL(/tab=programs&type=airlines/);
    await expect(page.getByTestId('accounts-airlines')).toBeVisible();
    await page.goto('/loyalty/hotels');
    await expect(page).toHaveURL(/tab=programs&type=hotels/);
    await page.goto('/loyalty?tab=refresh');
    await expect(page).toHaveURL(/tab=sync/);
    await page.goto('/loyalty?tab=certificates');
    await expect(page).toHaveURL(/\/certificates$/);
  });

  test('PW-NAV-04b Settings sits at the bottom of the sidebar on a wide screen', async ({ page, request, isMobile }) => {
    test.skip(isMobile, 'the phone uses the bottom bar');
    const u = await apiRegister(request);
    await uiLogin(page, u.email);
    const settings = await page.getByTestId('section-settings').boundingBox();
    const household = await page.getByTestId('section-household').boundingBox();
    const viewport = page.viewportSize()!;
    // well below the last working section, near the foot of the window
    expect(settings!.y - household!.y).toBeGreaterThan(100);
    expect(settings!.y + settings!.height).toBeGreaterThan(viewport.height - 120);
  });

  test('PW-NAV-05 annual fees is live and legacy stub URLs redirect cleanly', async ({ page, request }) => {
    const u = await apiRegister(request);
    await uiLogin(page, u.email);
    await page.goto('/cards/annual-fees');
    await expect(page.getByTestId('chief-fees')).toBeVisible();
    await expect(page.locator('main h1')).toHaveText(/Annual fees/i);
    for (const [legacy, dest] of [
      ['/planning/goals', /\/copilot/],
      ['/analytics/forecasting', /\/loyalty\?tab=overview/],
      ['/copilot/agents', /\/offers\/automation/],
      ['/household/permissions', /\/household$/],
    ] as const) {
      await page.goto(legacy);
      await expect(page).toHaveURL(dest);
      await expect(page.locator('main h1')).toBeVisible();
    }
  });

  test('PW-NAV-06 the hubs pass axe', async ({ page, request }) => {
    const u = await apiRegister(request);
    await uiLogin(page, u.email);
    for (const path of ['/dashboard', '/action-center', '/cards', '/certificates', '/planning', '/analytics', '/loyalty']) {
      await page.goto(path);
      await expect(page.locator('main h1')).toBeVisible();
      const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
      const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
      expect(serious, `${path}: ${serious.map((v) => v.id).join(', ')}`).toEqual([]);
    }
  });

  test('PW-NAV-07 on a phone the bottom bar replaces the sidebar', async ({ page, request, isMobile }) => {
    test.skip(!isMobile, 'phone layout');
    const u = await apiRegister(request);
    await uiLogin(page, u.email);
    await expect(page.getByTestId('bottom-bar')).toBeVisible();
    await expect(page.getByTestId('section-sidebar').first()).toBeHidden();
    await page.getByTestId('bottom-copilot').click();
    await expect(page).toHaveURL(/\/copilot/);
    await page.getByTestId('bottom-more').click();
    await expect(page.getByRole('navigation', { name: 'All sections' }).getByRole('link')).toHaveCount(9);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('navigation', { name: 'All sections' })).toBeHidden();
  });
});
