import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { apiRegister, uiLogin } from './helpers';

/**
 * Loyalty Membership Tracker (docs/loyalty-tracker-spreadsheet.md): import a tracker CSV through the page, see the
 * household summary, the coloured expiration dashboard and a certificate kind page, export the workbook, plan a trip
 * and see the Value Created score. Synthetic data only.
 */
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const TRACKER = [
  'Sheet,Program Type,Program Name,Account Owner,Points Balance,Point Value (CPP),Expiration Date,Certificate Type,Quantity,Estimated Value,Status',
  `Loyalty_Programs,Hotel,Hilton Honors,Me,250000,0.5,${day(200)},,,,`,
  `Loyalty_Programs,Airline,AAdvantage,Me,40000,1.5,${day(20)},,,,`,
  `Certificates,,Hilton Honors,Me,,,${day(20)},Hilton Free Night Reward,1,$600,Available`,
  `Certificates,,United,Me,,,${day(75)},United TravelBank,1,$125,Available`,
].join('\n');

async function noSeriousA11y(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  const serious = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(serious, serious.map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`).join('\n')).toEqual([]);
}

test.describe('Loyalty Membership Tracker', () => {
  test('LT-01 import a tracker, then see it everywhere', async ({ page, request }) => {
    const u = await apiRegister(request);
    await uiLogin(page, u.email);

    await page.goto('/import');
    const panel = page.getByTestId('loyalty-import');
    await panel.getByLabel('Excel or CSV file').setInputFiles({ name: 'tracker.csv', mimeType: 'text/csv', buffer: Buffer.from(TRACKER) });
    await panel.getByRole('button', { name: 'Preview the file' }).click();
    await expect(page.getByTestId('loyalty-preview')).toContainText('Loyalty_Programs (2)');
    await expect(page.getByTestId('loyalty-row')).toHaveCount(2);
    await page.getByTestId('loyalty-commit').click();
    await expect(page.getByTestId('loyalty-result')).toContainText('2 new and 0 updated accounts, 2 certificates');

    // importing it again changes nothing
    await page.goto('/import');
    await page.getByTestId('loyalty-import').getByLabel('Excel or CSV file').setInputFiles({ name: 'tracker.csv', mimeType: 'text/csv', buffer: Buffer.from(TRACKER) });
    await page.getByTestId('loyalty-import').getByRole('button', { name: 'Preview the file' }).click();
    await expect(page.getByTestId('loyalty-tab-LOYALTY')).toContainText('0 new, 0 updated, 2 duplicate');

    await page.goto('/loyalty?tab=overview');
    await expect(page.getByTestId('loyalty-summary')).toContainText('Hilton Honors');
    await expect(page.getByTestId('loyalty-summary')).toContainText('AAdvantage');

    await page.goto('/certificates/expirations');
    await expect(page.getByTestId('expiry-certificates').getByTestId('expiry-row').first()).toHaveAttribute('data-band', 'RED');
    await expect(page.getByTestId('expiry-certificates')).toContainText('United TravelBank');
    await expect(page.getByTestId('expiry-points')).toContainText('40,000 miles');
    await noSeriousA11y(page);

    await page.goto('/certificates/travel-credits');
    const row = page.getByTestId('certificate-row').filter({ hasText: 'United TravelBank' });
    await expect(row).toContainText('$125');
    await row.getByRole('button', { name: 'Reserve' }).click();
    await expect(row).toContainText('reserved');
    await noSeriousA11y(page);

    await page.goto('/import');
    const download = page.waitForEvent('download');
    await page.getByTestId('loyalty-export').click();
    expect((await download).suggestedFilename()).toBe('PointWise Loyalty Membership Tracker.xlsx');

    await page.goto('/planning');
    await page.getByLabel('Destination').fill('Maui, Hawaii');
    await page.getByRole('button', { name: 'Make a plan' }).click();
    await expect(page.getByTestId('redemption-plan')).toContainText('Hilton Free Night Reward');
    await noSeriousA11y(page);

    await page.goto('/analytics/value-created');
    await expect(page.getByTestId('value-created')).toBeVisible();
    await noSeriousA11y(page);
  });

  // the E2E stack seeds the demo catalog, not the real program registry, so this checks the pages, not particular programs
  test('LT-02 the program directory filters, and empty kinds say so', async ({ page, request }) => {
    const u = await apiRegister(request);
    await uiLogin(page, u.email);
    await page.goto('/loyalty/directory');
    const dir = page.getByTestId('program-directory');
    await expect(dir).toBeVisible();
    await page.getByLabel('Find a program').fill('no program is called this');
    await expect(dir.locator('li')).toHaveCount(0);
    await noSeriousA11y(page);
    await page.goto('/loyalty/bank-rewards');
    await expect(page.getByTestId('summary-bank')).toContainText('No transferable bank points recorded yet.');
  });
});
