import { expect, test, type Page } from '@playwright/test';
import { apiRegister, uiLogin } from './helpers';

/** Security phase 5 (M-4): passkeys in a real browser, with Chromium's virtual authenticator standing in for Touch ID / a phone. */

async function virtualAuthenticator(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  return { cdp, authenticatorId };
}

test.describe('Passkeys', () => {
  test('PW-PASSKEY-01 add a passkey in Settings, then sign in with it alone', async ({ page, request }) => {
    const { email } = await apiRegister(request);
    const { cdp, authenticatorId } = await virtualAuthenticator(page);
    await uiLogin(page, email);
    await page.goto('/settings');
    const panel = page.getByTestId('passkeys');
    await expect(panel.getByText('No passkeys yet.')).toBeVisible();
    await panel.getByLabel('Name (optional)').fill('Test laptop');
    await panel.getByTestId('passkey-add').click();
    await expect(panel.getByText('Test laptop')).toBeVisible();
    expect((await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials).toHaveLength(1);

    await page.getByTestId('sign-out').click();
    await expect(page).toHaveURL(/\/login/);
    await page.getByTestId('passkey-signin').click();
    await expect(page).toHaveURL(/\/dashboard/);

    await page.goto('/settings');
    await expect(page.getByTestId('passkeys').getByText(/last used/)).toBeVisible();
  });

  test('PW-PASSKEY-02 a removed passkey no longer signs in', async ({ page, request }) => {
    const { email } = await apiRegister(request);
    await virtualAuthenticator(page);
    await uiLogin(page, email);
    await page.goto('/settings');
    const panel = page.getByTestId('passkeys');
    await panel.getByTestId('passkey-add').click();
    const row = panel.getByTestId('passkey-list').getByRole('listitem').first();
    await expect(row).toContainText('This device');
    page.once('dialog', (d) => void d.accept());
    await row.getByRole('button', { name: /Remove passkey/ }).click();
    await expect(panel.getByText('No passkeys yet.')).toBeVisible();

    await page.getByTestId('sign-out').click();
    await expect(page).toHaveURL(/\/login/);
    await page.getByTestId('passkey-signin').click();
    await expect(page.getByRole('alert').filter({ hasText: 'That passkey did not work' })).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
  });
});
