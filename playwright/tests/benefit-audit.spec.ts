import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { apiAddCard, apiRegister, uiLogin } from './helpers';

/** Account-level benefit tracking, audit trail, reconciliation and statement validation (synthetic data). */
const now = new Date();
const today = `${String(now.getUTCMonth() + 1).padStart(2, '0')}/${String(now.getUTCDate()).padStart(2, '0')}/${now.getUTCFullYear()}`;
const csv = (rows: string[]) => Buffer.from(['Transaction Date,Description,Amount', ...rows.map((r) => `${today},${r}`)].join('\n'));

const noSeriousA11y = async (page: import('@playwright/test').Page) => {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
};

test.describe('Benefit audit & reconciliation', () => {
  test('PW-BA-01 two cards of one product keep separate usage; evidence can be rejected', async ({ page, request }) => {
    const u = await apiRegister(request);
    await apiAddCard(request, u.token, 'contoso-gold', undefined, '1001');
    await apiAddCard(request, u.token, 'contoso-gold', undefined, '1002');
    await uiLogin(page, u.email);
    await page.goto('/spending');
    const bulk = page.getByTestId('bulk-statements');
    await bulk.locator('#bulk-files').setInputFiles([
      { name: 'Gold1001_Activity.csv', mimeType: 'text/csv', buffer: csv(['UBER *TRIP HELP.UBER.COM,-10.00', 'FIXTURE HARDWARE,-25.00']) },
    ]);
    await bulk.getByRole('button', { name: 'Import 1 statement' }).click();
    await expect(page.getByTestId('bulk-result').getByRole('status')).toContainText('1 imported');

    await page.goto('/benefits/audit');
    const audit = page.getByTestId('benefit-audit');
    await expect(audit.getByTestId('audit-summary')).toContainText('Detected');
    const rows = audit.getByTestId('audit-item').filter({ hasText: 'Rideshare credit' });
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: '··1001' })).toContainText('$10 / $10');
    await expect(rows.filter({ hasText: '··1002' })).toContainText('$0 / $10');

    // four levels: the product level adds both accounts, the account level keeps them apart
    await page.getByTestId('level-select').selectOption('account');
    await expect(page.getByTestId('rollup-group')).toHaveCount(2);
    await page.getByTestId('level-select').selectOption('product');
    await expect(page.getByTestId('rollup-group')).toHaveCount(1);
    await expect(page.getByTestId('rollup-group')).toContainText('2 accounts');

    await rows.filter({ hasText: '··1001' }).getByRole('button', { name: 'Show evidence' }).click();
    const det = page.getByTestId('detection').first();
    await expect(det).toContainText('UBER');
    await expect(det).toContainText('Exact match');
    await expect(det).toContainText('imported');
    await noSeriousA11y(page);
    await det.getByRole('button', { name: 'Not this benefit' }).click();
    await expect(rows.filter({ hasText: '··1001' })).toContainText('$0 / $10');
    await expect(page.getByTestId('audit-summary')).toContainText('Manual Overrides');
  });

  test('PW-BA-04 Re-check matches runs matching again over 400 days and says what it found', async ({ page, request }) => {
    const u = await apiRegister(request);
    await apiAddCard(request, u.token, 'contoso-gold', undefined, '1004');
    await uiLogin(page, u.email);
    await page.goto('/benefits/audit');
    await page.getByTestId('recheck-matches').click();
    await expect(page.getByTestId('recheck-result')).toContainText('from the last 400 days');
  });

  test('PW-BA-05 a converted account records its earlier product, keeps those benefits out of current lists, and can undo it', async ({ page, request }) => {
    const u = await apiRegister(request);
    const card = await apiAddCard(request, u.token, 'contoso-gold', '2024-01-10', '1005');
    await uiLogin(page, u.email);
    await page.goto(`/wallet/${card.id}`);
    const panel = page.getByTestId('product-history');
    await expect(panel).toContainText('record it here');
    await panel.getByTestId('product-change-open').click();
    await panel.getByLabel('The earlier card').fill('Voyager Reserve');
    const choose = panel.getByLabel('Choose one');
    await expect(choose.locator('option')).toHaveCount(2);
    await choose.selectOption({ index: 1 });
    await panel.getByLabel('Changed on').fill('2025-06-01');
    await panel.getByRole('button', { name: 'Save and match credits again' }).click();
    await expect(panel.getByTestId('product-change-result')).toContainText('from the last 400 days');
    await expect(panel.getByTestId('product-changes')).toContainText('until');
    // earlier-product benefits are listed here, not among the card's current benefits
    await expect(panel.getByTestId('earlier-benefits')).toContainText('until 2025-06-01');
    await page.goto('/benefits');
    await expect(page.getByText('until 2025-06-01')).toHaveCount(0);

    await page.goto(`/wallet/${card.id}`);
    page.once('dialog', (d) => void d.accept());
    await page.getByTestId('product-change-undo').click();
    await expect(page.getByTestId('product-history')).toContainText('record it here');
  });

  test('PW-BA-06 an earlier card the catalog has no benefits for: add its benefit by hand, see it, remove it', async ({ page, request }) => {
    const u = await apiRegister(request);
    const card = await apiAddCard(request, u.token, 'contoso-gold', '2024-01-10', '1006');
    await uiLogin(page, u.email);
    await page.goto(`/wallet/${card.id}`);
    const panel = page.getByTestId('product-history');
    await panel.getByTestId('product-change-open').click();
    await panel.getByLabel('The earlier card').fill('ShopNow');
    const choose = panel.getByLabel('Choose one');
    await expect(choose.locator('option')).toHaveCount(2);
    await choose.selectOption({ index: 1 });
    await panel.getByLabel('Changed on').fill('2025-06-01');
    await panel.getByRole('button', { name: 'Save and match credits again' }).click();
    await expect(panel.getByTestId('product-change-result')).toContainText('no benefits on file for the earlier card');

    await panel.getByTestId('earlier-benefit-open').click();
    await panel.getByLabel('Benefit name').fill('Annual hotel credit');
    await panel.getByLabel('Amount each time ($)').fill('50');
    await panel.getByRole('button', { name: 'Add and match credits' }).click();
    await expect(panel.getByTestId('earlier-benefits')).toContainText('Annual hotel credit');
    await expect(panel.getByTestId('earlier-benefits')).toContainText('until 2025-06-01');
    await page.goto('/benefits');
    await expect(page.getByText('Annual hotel credit')).toHaveCount(0);

    await page.goto(`/wallet/${card.id}`);
    page.once('dialog', (d) => void d.accept());
    await page.getByRole('button', { name: /Remove earlier benefit Annual hotel credit/ }).click();
    await expect(page.getByTestId('earlier-benefits')).toHaveCount(0);
  });

  test('PW-BA-02 reconciliation lists expected, missing and suggested actions per account', async ({ page, request }) => {
    const u = await apiRegister(request);
    await apiAddCard(request, u.token, 'contoso-gold', new Date(now.getTime() - 400 * 86_400_000).toISOString(), '2001');
    await uiLogin(page, u.email);
    await page.goto('/benefits/reconciliation');
    const rec = page.getByTestId('reconciliation');
    await expect(rec.getByTestId('recon-totals')).toContainText('Expected Credits');
    await expect(rec.getByTestId('all-row').filter({ hasText: 'Dining credit' })).toContainText('··2001');
    await expect(rec.getByTestId('actions')).toBeVisible();
    await expect(rec.getByTestId('action').first()).toContainText('··2001');
    await noSeriousA11y(page);
  });

  test('PW-BA-03 a statement with an unreadable line shows a validation report', async ({ page, request }) => {
    const u = await apiRegister(request);
    await apiAddCard(request, u.token, 'contoso-gold', undefined, '3003');
    await uiLogin(page, u.email);
    await page.goto('/spending');
    const bulk = page.getByTestId('bulk-statements');
    await bulk.locator('#bulk-files').setInputFiles([
      { name: 'Gold3003.csv', mimeType: 'text/csv', buffer: Buffer.from(['Transaction Date,Description,Amount', `${today},FIXTURE SHOP,-5.00`, 'not-a-date,BROKEN LINE,-9.00'].join('\n')) },
    ]);
    await bulk.getByRole('button', { name: 'Import 1 statement' }).click();
    const report = page.getByTestId('validation-report');
    await expect(report).toBeVisible();
    await expect(page.getByTestId('validation-status')).not.toHaveText('PASS');
    await expect(report).toContainText('Statement Transactions');
  });
});
