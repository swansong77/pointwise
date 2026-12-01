import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { apiRegister, uiLogin } from './helpers';

/**
 * BenefitSync, with the fictional mock issuer. A member connects the issuer on BenefitSync's own page (and allows adding
 * offers they approve); its offers arrive in the PointWise inbox as signed events; approving one forwards it to
 * BenefitSync. PointWise never sees the password. Skips itself when the benefitsync profiles are not running.
 */
const API = process.env.API_URL ?? 'http://backend:4000';

async function noSeriousA11y(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  const serious = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(serious, serious.map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`).join('\n')).toEqual([]);
}

test.describe('BenefitSync', () => {
  test('BS-01 connect the mock issuer on BenefitSync’s page; its offers arrive; an approval is forwarded', async ({ page, request }) => {
    const u = await apiRegister(request);
    const auth = { Authorization: `Bearer ${u.token}` };
    const st = await (await request.get(`${API}/api/v1/integrations/benefitsync`, { headers: auth })).json();
    test.skip(!st.enabled || !st.connectors.some((c: { provider: string }) => c.provider === 'MOCK_ISSUER_WEB'), 'BenefitSync with the mock issuer is not running');

    await uiLogin(page, u.email);
    await page.goto('/settings/integrations');
    const panel = page.getByTestId('benefitsync-connect');
    await panel.getByLabel('Connection').selectOption('MOCK_ISSUER_WEB:AGENT');
    const popupP = page.waitForEvent('popup');
    await panel.getByRole('button', { name: 'Continue to BenefitSync' }).click();
    const bs = await popupP;
    await bs.waitForLoadState();
    await expect(bs.getByRole('heading', { name: /Connect Mock Bank/ })).toBeVisible();
    await bs.locator('input[name="consent"]').check();
    await bs.locator('input[name="perm_ADD_OFFERS"]').check();
    await bs.getByLabel('Username or member number').fill('demo');
    await bs.getByLabel('Password').fill('demo-pass');
    await bs.getByRole('button', { name: 'Connect' }).click();
    await expect(bs.getByRole('heading', { name: 'Connected' })).toBeVisible();
    await bs.close();

    await page.reload();
    const row = page.getByTestId('benefitsync-link').first();
    await expect(row).toContainText(/Syncing|Connected, not read yet/);
    await expect(row).toContainText('adds offers you approve');
    await row.getByRole('button', { name: 'Sync now' }).click();
    await expect(page.getByTestId('benefitsync-sync-result')).toContainText('Updated.');
    await noSeriousA11y(page);

    // the offers arrive through the worker's signed delivery
    type Item = { id: string; merchantText?: string; merchant?: string; status?: string };
    const inbox = async () => (await (await request.get(`${API}/api/v1/offer-automation/inbox?tab=all`, { headers: auth })).json()) as Item[];
    await expect.poll(async () => (await inbox()).length, { timeout: 60_000, intervals: [2000] }).toBeGreaterThanOrEqual(3);
    const coffee = (await inbox()).find((i) => (i.merchantText ?? i.merchant) === 'Mock Coffee')!;
    const r = await (await request.post(`${API}/api/v1/offer-automation/approve`, { headers: auth, data: { itemIds: [coffee.id] } })).json();
    expect(r[0]).toMatchObject({ result: 'QUEUED', message: 'Sent to BenefitSync.' });
    expect(JSON.stringify(await (await request.get(`${API}/api/v1/offer-automation/accounts`, { headers: auth })).json())).not.toContain('demo-pass');
  });
});
