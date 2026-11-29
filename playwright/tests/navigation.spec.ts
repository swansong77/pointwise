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
    ['review points balances (travel user)', 'loyalty', 'Points Balances', /\/loyalty\?tab=points/],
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

  test('PW-NAV-04 the loyalty tabs live in the address', async ({ page, request, isMobile }) => {
    const u = await apiRegister(request);
    await uiLogin(page, u.email);
    await openSection(page, 'loyalty', isMobile);
    await tabs(page).getByRole('link', { name: 'Elite Status' }).click();
    await expect(page.getByTestId('tab-status')).toHaveAttribute('aria-selected', 'true');
    await page.getByTestId('tab-valuation').click();
    await expect(page).toHaveURL(/tab=valuation/);
  });

  test('PW-NAV-05 coming-soon pages explain themselves and link onward', async ({ page, request }) => {
    const u = await apiRegister(request);
    await uiLogin(page, u.email);
    for (const path of ['/cards/annual-fees', '/certificates/free-nights', '/analytics/value-created', '/copilot/agents', '/household/permissions', '/settings/integrations']) {
      await page.goto(path);
      await expect(page.getByTestId('stub-page')).toBeVisible();
      await expect(page.locator('main h1')).toBeVisible();
      await expect(page.getByText('Coming soon')).toBeVisible();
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
