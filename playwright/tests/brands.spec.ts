import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { apiAddCard, apiRegister, uiLogin } from './helpers';

/** Brand logos and icons: the directory page and where logos appear (synthetic data; fictional catalog issuers show monograms). */
const noSeriousA11y = async (page: import('@playwright/test').Page) => {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
};

test.describe('Brand logos', () => {
  test('BR-01 the directory lists every group, real icons actually load, monograms stand in where there is none', async ({ page, request }) => {
    const u = await apiRegister(request);
    await uiLogin(page, u.email);
    await page.getByTestId('section-settings').click();
    await page.getByTestId('section-tabs').getByRole('link', { name: 'Brand Logos' }).click();
    await expect(page.getByTestId('brands')).toBeVisible();
    await expect(page.getByTestId('brand-summary')).toContainText('with an icon');
    for (const k of ['ISSUER', 'NETWORK', 'AIRLINE', 'HOTEL', 'BANK_REWARDS', 'SHOPPING', 'MERCHANT', 'MEMBERSHIP', 'SERVICE']) await expect(page.getByTestId(`brand-group-${k}`)).toBeVisible();
    const chase = page.locator('[data-testid=brand-tile][data-brand=chase]');
    await expect(chase).toContainText('Logo · open collection');
    const img = chase.locator('img');
    await expect(img).toHaveAttribute('src', '/brands/chase.svg');
    await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true);
    // a brand with no free logo still gets a monogram badge, never an imitation of its mark
    const topcashback = page.locator('[data-testid=brand-tile][data-brand=topcashback]');
    await expect(topcashback).toContainText('Monogram · no icon available');
    await expect(topcashback.locator('[data-monogram=true]')).toBeVisible();
    // a logo whose licence needs a credit says so, and the credit is listed
    const clear = page.locator('[data-testid=brand-tile][data-brand=clear]');
    await expect(clear).toContainText('Logo · credited below');
    await expect(page.getByTestId('brand-credits')).toContainText('CLEAR logo by');
    await expect(page.getByTestId('brand-credits')).toContainText('CC BY-SA');
    await noSeriousA11y(page);
  });

  test('BR-02 search finds a brand by name, alias or program code', async ({ page, request }) => {
    const u = await apiRegister(request);
    await uiLogin(page, u.email);
    await page.goto('/brands');
    await page.locator('#brand-search').fill('MAR_BONVOY');
    await expect(page.getByTestId('brand-tile')).toHaveCount(1);
    await expect(page.getByTestId('brand-tile')).toContainText('Marriott Bonvoy');
    await page.locator('#brand-search').fill('skymiles');
    await expect(page.locator('[data-testid=brand-tile][data-brand=delta]')).toBeVisible();
    await page.locator('#brand-search').fill('zzzz-nothing');
    await expect(page.getByText('No brand matches')).toBeVisible();
  });

  test('BR-03 cards, merchants and loyalty accounts show logos', async ({ page, request }) => {
    const u = await apiRegister(request);
    await apiAddCard(request, u.token, 'contoso-gold');
    await uiLogin(page, u.email);
    await page.goto('/wallet');
    const art = page.getByTestId('wallet-card').first().getByTestId('card-art');
    await expect(art).toBeVisible();
    await expect(art).toHaveAttribute('aria-label', /Contoso Gold card/);
    await expect(art.getByTestId('brand-logo').first()).toBeVisible();
    await page.goto('/merchants');
    await expect(page.getByTestId('merchant-results').getByTestId('brand-logo').first()).toBeVisible();
    await noSeriousA11y(page);
  });

  test('BR-04 card faces and brand logos appear on the dashboard, spending, loyalty and service pages', async ({ page, request }) => {
    const u = await apiRegister(request);
    await apiAddCard(request, u.token, 'contoso-gold');
    const members = await (await request.get('/api/v1/household/members', { headers: { Authorization: `Bearer ${u.token}` } })).json();
    await request.post('/api/v1/loyalty/accounts', { headers: { Authorization: `Bearer ${u.token}` }, data: { profileId: members[0].id, customName: 'Logo Miles', customKind: 'AIRLINE', balance: 1000 } });
    await uiLogin(page, u.email);
    for (const path of ['/dashboard', '/spending']) {
      await page.goto(path);
      await expect(page.getByTestId('card-art').first()).toBeVisible();
      await noSeriousA11y(page);
    }
    await page.goto('/loyalty');
    await page.getByTestId('tab-miles').click();
    await expect(page.getByTestId('miles-tab').getByTestId('brand-logo').first()).toBeVisible();
    await page.getByTestId('tab-refresh').click();
    await expect(page.getByTestId('refresh-account').getByTestId('brand-logo').first()).toBeVisible();
    await page.getByTestId('tab-transfers').click();
    await expect(page.getByTestId('transfer-tab')).toBeVisible();
    await page.goto('/spending');
    await expect(page.getByTestId('mailbox-oauth').locator('[data-brand=gmail]')).toBeVisible();
    await expect(page.getByTestId('mailbox-oauth').locator('[data-brand=outlook]')).toBeVisible();
  });
});
