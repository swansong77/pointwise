import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { apiRegister, uiLogin } from './helpers';

/**
 * Settings → Integrations and LoyaltySync. Without the loyaltysync profile the page explains that sync is off; with it
 * (and the fictional mock provider) a member connects an account on LoyaltySync's own page and the balance arrives in
 * PointWise as a signed event. PointWise never sees the password.
 */
const API = process.env.API_URL ?? 'http://backend:4000';

async function noSeriousA11y(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  const serious = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(serious, serious.map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`).join('\n')).toEqual([]);
}

test.describe('LoyaltySync integrations', () => {
  test('LS-01 the Integrations page is a real page and says how loyalty data arrives', async ({ page, request }) => {
    const u = await apiRegister(request);
    await uiLogin(page, u.email);
    await page.goto('/settings/integrations');
    await expect(page.getByRole('heading', { name: 'Connections & Sync Hub' })).toBeVisible();
    await expect(page.getByTestId('stub-page')).toHaveCount(0);
    await expect(page.getByTestId('loyaltysync-off').or(page.getByTestId('loyaltysync-connect'))).toBeVisible();
    await noSeriousA11y(page);
  });

  test('LS-02 connect an account on LoyaltySync’s page; the balance arrives as a signed event', async ({ page, request }) => {
    const u = await apiRegister(request);
    const auth = { Authorization: `Bearer ${u.token}` };
    const st = await (await request.get(`${API}/api/v1/integrations/loyaltysync`, { headers: auth })).json();
    test.skip(!st.enabled || !st.connectors.some((c: { provider: string }) => c.provider === 'MOCK_AIRLINE_WEB'), 'LoyaltySync with the mock provider is not running');
    const me = (await (await request.get(`${API}/api/v1/household/members`, { headers: auth })).json()).find((m: { isPrimary: boolean }) => m.isPrimary);
    const acct = await (await request.post(`${API}/api/v1/loyalty/accounts`, { headers: auth, data: { profileId: me.id, customName: 'Mock Airline', customKind: 'AIRLINE', balance: 0 } })).json();

    await uiLogin(page, u.email);
    await page.goto('/settings/integrations');
    const panel = page.getByTestId('loyaltysync-connect');
    await panel.getByLabel('Connection').selectOption('MOCK_AIRLINE_WEB:AGENT');
    await panel.getByLabel('Keeps this account up to date').selectOption(acct.id);
    const popupP = page.waitForEvent('popup');
    await panel.getByRole('button', { name: 'Continue to LoyaltySync' }).click();
    const ls = await popupP;
    await ls.waitForLoadState();
    await expect(ls.getByRole('heading', { name: /Connect Mock Airline/ })).toBeVisible();
    await ls.getByRole('checkbox').check();
    await ls.getByLabel('Username or member number').fill('demo');
    await ls.getByLabel('Password').fill('demo-pass');
    await ls.getByRole('button', { name: 'Connect' }).click();
    await expect(ls.getByRole('heading', { name: 'Connected' })).toBeVisible();
    await ls.close();

    await page.reload();
    const row = page.getByTestId('loyaltysync-link').first();
    await expect(row).toContainText(/Syncing|Connected, not read yet/);
    await row.getByRole('button', { name: 'Sync now' }).click();
    await expect(page.getByTestId('loyaltysync-sync-result')).toContainText('Updated.');
    await expect
      .poll(async () => ((await (await request.get(`${API}/api/v1/loyalty/accounts`, { headers: auth })).json()) as Array<{ id: string; balance: number }>).find((a) => a.id === acct.id)?.balance, { timeout: 60_000, intervals: [2000] })
      .toBe(48200);
    // PointWise never received the password
    expect(JSON.stringify(await (await request.get(`${API}/api/v1/integrations/loyaltysync`, { headers: auth })).json())).not.toContain('demo-pass');
    await noSeriousA11y(page);
  });

  test('LS-04 a sign-in that asks for a code waits while the member types it in PointWise', async ({ page, request }) => {
    const u = await apiRegister(request);
    const auth = { Authorization: `Bearer ${u.token}` };
    const st = await (await request.get(`${API}/api/v1/integrations/loyaltysync`, { headers: auth })).json();
    const web = (st.connectors ?? []).find((c: { provider: string }) => c.provider === 'MOCK_AIRLINE_WEB');
    test.skip(!st.enabled || !web || web.engine === 'LOCAL', 'LoyaltySync with the headless mock provider is not running');
    const me = (await (await request.get(`${API}/api/v1/household/members`, { headers: auth })).json()).find((m: { isPrimary: boolean }) => m.isPrimary);
    const acct = await (await request.post(`${API}/api/v1/loyalty/accounts`, { headers: auth, data: { profileId: me.id, customName: 'Mock Airline MFA', customKind: 'AIRLINE', balance: 0 } })).json();

    await uiLogin(page, u.email);
    await page.goto('/settings/integrations');
    const panel = page.getByTestId('loyaltysync-connect');
    await panel.getByLabel('Connection').selectOption('MOCK_AIRLINE_WEB:AGENT');
    await panel.getByLabel('Keeps this account up to date').selectOption(acct.id);
    const popupP = page.waitForEvent('popup');
    await panel.getByRole('button', { name: 'Continue to LoyaltySync' }).click();
    const ls = await popupP;
    await ls.waitForLoadState();
    await ls.getByRole('checkbox').check();
    // the mock program's "mfa" member always gets a verification code
    await ls.getByLabel('Username or member number').fill('mfa');
    await ls.getByLabel('Password').fill('mfa-pass');
    await ls.getByRole('button', { name: 'Connect' }).click();
    await expect(ls.getByRole('heading', { name: 'Connected' })).toBeVisible();
    await ls.close();

    await page.reload();
    await page.getByTestId('loyaltysync-link').first().getByRole('button', { name: 'Sync now' }).click();
    const prompt = page.getByTestId('loyaltysync-live-prompt');
    await expect(prompt).toBeVisible({ timeout: 45_000 });
    await expect(prompt).toContainText('verification code');
    await expect(prompt).toContainText(/\d:\d\d left/);
    await prompt.getByLabel('Verification code').fill('123456');
    await prompt.getByRole('button', { name: 'Send code' }).click();
    await expect(page.getByTestId('loyaltysync-live-prompt-sent')).toContainText('Sent. The sign-in continues');
    await expect(prompt).toHaveCount(0);
    await expect
      .poll(async () => ((await (await request.get(`${API}/api/v1/loyalty/accounts`, { headers: auth })).json()) as Array<{ id: string; balance: number }>).find((a) => a.id === acct.id)?.balance, { timeout: 60_000, intervals: [2000] })
      .toBe(48200);
    // PointWise kept neither the password nor the code
    const all = JSON.stringify([await (await request.get(`${API}/api/v1/integrations/loyaltysync`, { headers: auth })).json(), await (await request.get(`${API}/api/v1/integrations/loyaltysync/prompts`, { headers: auth })).json()]);
    expect(all).not.toContain('mfa-pass');
    expect(all).not.toContain('123456');
    await noSeriousA11y(page);
  });

  test('LS-05 both panels let you choose the household member; LoyaltySync makes their account when they have none', async ({ page, request }) => {
    const u = await apiRegister(request);
    const auth = { Authorization: `Bearer ${u.token}` };
    const st = await (await request.get(`${API}/api/v1/integrations/loyaltysync`, { headers: auth })).json();
    test.skip(!st.enabled || !st.connectors.some((c: { provider: string }) => c.provider === 'MOCK_AIRLINE_WEB'), 'LoyaltySync with the mock provider is not running');
    // a second household member is a paid-plan feature (the test checkout is free)
    await request.post(`${API}/api/v1/subscription/checkout`, { headers: auth, data: { interval: 'month' } });
    const sam = await (await request.post(`${API}/api/v1/household/members`, { headers: auth, data: { nickname: 'Sam', relationship: 'SPOUSE' } })).json();

    await uiLogin(page, u.email);
    await page.goto('/settings/integrations');
    const panel = page.getByTestId('loyaltysync-connect');
    await panel.getByLabel('Connection').selectOption('MOCK_AIRLINE_WEB:AGENT');
    await expect(panel.getByLabel('Household member').locator('option')).toHaveText([/\(you\)$/, 'Sam']);
    await panel.getByLabel('Household member').selectOption(sam.id);
    await expect(panel.getByLabel('Keeps this account up to date').locator('option')).toHaveText(['A new Mock Airline (demo) account (made now)']);
    const popupP = page.waitForEvent('popup');
    await panel.getByRole('button', { name: 'Continue to LoyaltySync' }).click();
    const ls = await popupP;
    await ls.waitForLoadState();
    await expect(ls.getByRole('heading', { name: /Connect Mock Airline/ })).toBeVisible();
    await expect(ls.getByText('For Sam.')).toBeVisible();
    await ls.close();
    const accts = (await (await request.get(`${API}/api/v1/loyalty/accounts`, { headers: auth })).json()) as Array<{ profileId: string; programName: string; balance: number }>;
    expect(accts.filter((a) => a.profileId === sam.id)).toEqual([expect.objectContaining({ programName: 'Mock Airline (demo)', balance: 0 })]);
    // BenefitSync asks the same question
    const bs = page.getByTestId('benefitsync-connect');
    if (await bs.count()) await expect(bs.getByLabel('Household member').locator('option')).toHaveText([/\(you\)$/, 'Sam']);
    await noSeriousA11y(page);
  });

  test('LS-03 real programs are listed but off until the owner turns them on; only programs that are on can be chosen', async ({ page, request }) => {
    const u = await apiRegister(request);
    const auth = { Authorization: `Bearer ${u.token}` };
    const st = await (await request.get(`${API}/api/v1/integrations/loyaltysync`, { headers: auth })).json();
    const off = (st.connectors ?? []).filter((c: { enabled?: boolean; recipe?: { method?: string } | null }) => c.enabled === false && !['extension', 'manual'].includes(c.recipe?.method ?? '')); // those are never automated and are listed apart
    test.skip(!st.enabled || !off.length, 'no starter recipes on this LoyaltySync');
    await uiLogin(page, u.email);
    await page.goto('/settings/integrations');
    const panel = page.getByTestId('loyaltysync-connect');
    const notOn = panel.getByTestId('loyaltysync-not-on');
    await expect(notOn).toContainText(`${off.length} more not turned on yet`);
    await notOn.locator('summary').click();
    await expect(notOn).toContainText('bash sync.sh setup');
    // whichever programs the owner has not turned on (that depends on this install)
    const one = off[0] as { provider: string; tier: string; name: string };
    await expect(notOn).toContainText(one.name);
    // a program that is off is not one of the choices
    await expect(panel.getByLabel('Connection').locator(`option[value="${one.provider}:${one.tier}"]`)).toHaveCount(0);
    await noSeriousA11y(page);
  });
});
