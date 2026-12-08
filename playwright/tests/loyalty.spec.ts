import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { apiRegister, uiLogin } from './helpers';

/** Loyalty asset management: accounts, expiration risk, certificates, status, memberships, valuation, award travel (synthetic data). */
const DAY = 86_400_000;
const ymd = (offset: number) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);
const noSeriousA11y = async (page: import('@playwright/test').Page) => {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
};
const H = (t: string) => ({ Authorization: `Bearer ${t}` });

test.describe('Loyalty assets', () => {
  test('LY-01 add a custom account, see its expiration risk and record activity', async ({ page, request }) => {
    const u = await apiRegister(request);
    await uiLogin(page, u.email);
    await page.goto('/loyalty?tab=overview');
    await expect(page.getByTestId('loyalty')).toBeVisible();
    await expect(page.getByText('Nothing tracked yet')).toBeVisible();

    await page.goto('/loyalty?tab=programs');
    await page.getByTestId('open-add-program').click();
    const dialog = page.getByTestId('add-program');
    await dialog.getByTestId('add-tab-manual').click();
    await dialog.locator('#manual-name').fill('Corner Cafe Club');
    await dialog.locator('#manual-balance').fill('5000');
    await dialog.getByTestId('manual-save').click();
    const row = page.getByTestId('account').filter({ hasText: 'Corner Cafe Club' });
    await expect(row).toContainText('5,000 points');
    await row.getByRole('button', { name: 'Details' }).click();
    const details = row.getByTestId('account-details');
    await expect(details).toContainText('Policy not known');
    await expect(details).toContainText('Confidence');
    await details.locator('input[type=number]').fill('1000');
    await details.getByRole('button', { name: 'Record' }).click();
    await expect(row).toContainText('6,000 points');
    await expect(row.getByTestId('history')).toBeVisible();
    await noSeriousA11y(page);
  });

  test('LY-11 accounts dashboard: add from the catalog search, edit settings, archive, confirm a change', async ({ page, request }) => {
    const u = await apiRegister(request);
    await uiLogin(page, u.email);
    await page.goto('/loyalty?tab=accounts');
    await expect(page.getByTestId('accounts-dashboard')).toBeVisible();
    await expect(page.getByText('No Accounts Yet')).toBeVisible();
    // a program typed in by hand, from Add a program ▾ → Manually Track Unlisted Program
    await page.getByTestId('add-menu').click();
    await page.getByTestId('manually-track').click();
    const dialog = page.getByTestId('add-program');
    await dialog.locator('#manual-name').fill('Corner Bakery Club');
    await dialog.locator('#manual-kind').selectOption('DINING');
    await dialog.locator('#manual-balance').fill('2500');
    await dialog.getByTestId('manual-save').click();
    const row = page.getByTestId('account-row').filter({ hasText: 'Corner Bakery Club' });
    await expect(row).toContainText('2,500');
    await expect(page.locator('[data-category="Dining"]')).toBeVisible();
    await expect(page.getByTestId('totals-row')).toContainText('Total · 1 account');
    await noSeriousA11y(page);
    // Refresh on the row runs the account's own sources: e-mails (no mailbox here) and the browser (the extension)
    await row.getByTestId('refresh-row').click();
    const note = page.getByTestId('refresh-note');
    await expect(note).toContainText('No mailbox is connected');
    await expect(note).toContainText('with the PointWise extension');
    await expect(note).not.toContainText('Checked your mailbox');
    // typing it in is always there
    await note.getByRole('button', { name: 'Type it in' }).click();
    await page.getByTestId('quick-balance-row').getByLabel(/New Corner Bakery Club balance/).fill('3000');
    await page.getByTestId('quick-balance-save').click();
    await expect(row).toContainText('3,000');
    // the Tools menu and the light theme, whatever the system's colour scheme
    await page.getByTestId('tools-menu').click();
    await expect(page.getByTestId('card-tools').getByRole('menuitem')).toHaveCount(6);
    await page.keyboard.press('Escape');
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(page.getByTestId('accounts-table').locator('..')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(page.getByTestId('portfolio').locator('p').last()).toHaveCSS('color', 'rgb(15, 23, 42)');
    await noSeriousA11y(page);
    await page.emulateMedia({ colorScheme: 'light' });
    // the edit form: archive it
    await row.getByRole('link', { name: 'Corner Bakery Club', exact: true }).click();
    await expect(page.getByTestId('live-sync-banner')).toBeVisible();
    await page.getByTestId('toggle-archived').click();
    await page.getByTestId('edit-save').click();
    await page.goto('/loyalty?tab=accounts');
    await expect(page.getByText('No Accounts Yet')).toBeVisible();
    await page.getByTestId('tab-archived').click();
    await expect(page.getByTestId('account-row').filter({ hasText: 'Corner Bakery Club' })).toHaveAttribute('data-state', 'ARCHIVED');
  });

  test('LY-02 certificates (in the Certificates section): add, see "use first", mark used', async ({ page, request }) => {
    const u = await apiRegister(request);
    await uiLogin(page, u.email);
    await page.goto('/certificates/free-nights');
    await page.locator('#cert-name').fill('IHG free night');
    await page.locator('#cert-exp').fill(ymd(45));
    await page.locator('#cert-value').fill('480');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    const cert = page.getByTestId('certificate-row').filter({ hasText: 'IHG free night' });
    await expect(cert).toContainText('$480');
    await noSeriousA11y(page);
    await page.goto('/certificates/opportunities');
    await expect(page.getByTestId('cert-opportunities')).toContainText('You have a IHG free night expiring in 4');
    await expect(page.getByTestId('cert-opportunities')).toContainText('Potential value: $480.');
    await page.goto('/certificates/free-nights');
    await page.getByTestId('certificate-row').filter({ hasText: 'IHG free night' }).getByRole('button', { name: 'Mark used' }).click();
    await expect(page.getByTestId('certificate-row').filter({ hasText: 'IHG free night' })).toContainText('used');
    // valuation is part of the Loyalty overview now
    await page.goto('/loyalty?tab=overview#valuation');
    await expect(page.getByTestId('loyalty-overview')).toContainText('Recovered');
    await expect(page.getByTestId('loyalty-overview')).toContainText('$480');
    await expect(page.getByTestId('valuation')).toBeVisible();
  });

  test('LY-03 status progress and memberships', async ({ page, request }) => {
    const u = await apiRegister(request);
    await uiLogin(page, u.email);
    await page.goto('/loyalty?tab=status');
    await page.locator('#st-prog').fill('Marriott');
    await page.locator('#st-level').fill('Platinum');
    await page.locator('#st-exp').fill(ymd(95));
    await page.locator('#st-prog-n').fill('38');
    await page.locator('#st-req').fill('50');
    await page.getByTestId('save-status').click();
    const row = page.getByTestId('status-row');
    await expect(row).toContainText('Marriott Platinum');
    await expect(row).toContainText('76% there, needs 12 nights');
    await expect(row.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '76');

    await page.locator('#mb-exp').fill(ymd(181));
    await page.locator('#mb-cost').fill('120');
    await page.getByTestId('save-membership').click();
    await expect(page.getByTestId('membership')).toContainText('Global Entry expires in 6 months.');
    await noSeriousA11y(page);
  });

  test('LY-04 expirations, forecast and award travel', async ({ page, request }) => {
    const u = await apiRegister(request);
    // data through the API: a household member profile exists after the first visit
    await uiLogin(page, u.email);
    await page.goto('/loyalty');
    const members = await (await request.get('/api/v1/household/members', { headers: H(u.token) })).json();
    const profileId = members[0].id;
    await request.post('/api/v1/loyalty/accounts', { headers: H(u.token), data: { profileId, customName: 'Sky Club Miles', customKind: 'AIRLINE', customCentsPerPoint: 1.5, balance: 90_000, expiresAt: new Date(Date.now() + 20 * DAY).toISOString() } });
    // expirations are part of the Loyalty overview now; a hash-only change is not a new page load, so reload to see
    // the account created through the API after the first visit
    await page.goto('/loyalty?tab=overview#expirations');
    await page.reload();
    const item = page.getByTestId('expiration-item').filter({ hasText: 'Sky Club Miles' });
    await expect(item).toContainText('High risk');
    await expect(item).toContainText('expire in');
    await expect(item).toContainText('Confidence 90%');
    await expect(page.getByTestId('forecast-next30')).toContainText('Sky Club Miles');
    await noSeriousA11y(page);

    // award travel is Planning → Award Planner, at the same address
    await page.goto('/loyalty?tab=award');
    await page.locator('#at-dest').fill('Tokyo');
    await page.locator('#at-from').fill(ymd(120));
    await page.locator('#at-to').fill(ymd(130));
    await page.locator('#at-pts').fill('80000');
    await page.locator('#at-air').fill('Sky Club');
    await page.getByTestId('plan-trip').click();
    await expect(page.getByTestId('award-travel')).toBeVisible();
    // a custom program has no transfer routes; the plan says so instead of inventing one
    await expect(page.getByText(/No program in reach|Best/i).first()).toBeVisible();
    await page.goto('/loyalty?tab=overview#by-member');
    await expect(page.getByTestId('household')).toContainText('Points Combined');
    await expect(page.getByTestId('household-members')).toContainText('90,000');
  });
});
