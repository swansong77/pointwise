import { createHmac } from 'crypto';
import { expect, test } from '@playwright/test';
import { ADMIN, PASSWORD, apiRegister, uiLogin } from './helpers';

/** Security phase 4 (M-4): two-step sign-in, set up in Settings and used at sign-in, as a person with an authenticator app would. */

/** The authenticator app: RFC 6238 code for `secret` (base32) at now + d steps. */
function appCode(secret: string, d = 0): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of secret.replace(/\s/g, '')) {
    value = (value << 5) | alphabet.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + d));
  const h = createHmac('sha1', Buffer.from(bytes)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1_000_000).padStart(6, '0');
}

test.describe('Two-step sign-in', () => {
  test('PW-2FA-01 set up in Settings, then sign-in asks for the code; a recovery code works once', async ({ page, request }) => {
    const { email } = await apiRegister(request);
    await uiLogin(page, email);
    await page.goto('/settings');
    const panel = page.getByTestId('two-factor');
    await panel.getByTestId('two-factor-start').click();
    await expect(panel.getByAltText(/QR code/)).toBeVisible();
    const secret = (await panel.getByTestId('two-factor-secret').textContent())!;
    await panel.getByLabel(/Enter the 6-digit code/).fill(appCode(secret));
    await panel.getByRole('button', { name: 'Turn on' }).click();
    const box = panel.getByTestId('recovery-codes');
    await expect(box).toContainText('only time they are shown');
    const recovery = (await box.locator('li').allTextContents()).map((s) => s.trim());
    expect(recovery).toHaveLength(10);
    await box.getByRole('button', { name: 'I saved them' }).click();
    await expect(panel.getByTestId('recovery-left')).toContainText('10');

    // sign out, sign in: the password alone is not enough
    await page.getByTestId('sign-out').click();
    await expect(page).toHaveURL(/\/login/); // sign-out's own navigation finishes before the next one
    await page.goto('/login');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('mfa-step')).toBeVisible();
    await page.getByLabel('Code').fill('000000');
    await page.getByTestId('mfa-submit').click();
    await expect(page.getByRole('alert').filter({ hasText: 'That code is not right' })).toBeVisible();
    await page.getByLabel('Code').fill(appCode(secret, 1));
    await page.getByTestId('mfa-submit').click();
    await expect(page).toHaveURL(/\/dashboard/);

    // a recovery code instead of the phone, once
    await page.getByTestId('sign-out').click();
    await expect(page).toHaveURL(/\/login/); // sign-out's own navigation finishes before the next one
    for (const expectOk of [true, false]) {
      await page.goto('/login');
      await page.getByLabel('Email').fill(email);
      await page.getByLabel('Password').fill(PASSWORD);
      await page.getByTestId('login-submit').click();
      await page.getByLabel('Code').fill(recovery[0]);
      await page.getByTestId('mfa-submit').click();
      if (expectOk) {
        await expect(page).toHaveURL(/\/dashboard/);
        await page.getByTestId('sign-out').click();
        await expect(page).toHaveURL(/\/login/); // sign-out's own navigation finishes before the next one
      } else {
        await expect(page.getByRole('alert').filter({ hasText: 'That code is not right' })).toBeVisible();
      }
    }
  });

  test('PW-2FA-02 the administrator can reset two-step for someone who lost their phone', async ({ page, request }) => {
    const { email, token } = await apiRegister(request);
    const auth = { Authorization: `Bearer ${token}` };
    const secret = (await (await request.post('/api/v1/me/two-factor/setup', { headers: auth })).json()).secret as string;
    expect((await request.post('/api/v1/me/two-factor/enable', { headers: auth, data: { code: appCode(secret) } })).status()).toBe(200);

    await uiLogin(page, ADMIN.email, ADMIN.password);
    await page.goto('/admin');
    await page.getByLabel('Search users').fill(email);
    const row = page.getByTestId('admin-users').getByRole('row').filter({ hasText: email });
    page.once('dialog', (d) => void d.accept());
    await row.getByRole('button', { name: `Reset two-step sign-in for ${email}` }).click();
    await expect(row.getByText('Off', { exact: true })).toBeVisible();
    const res = await request.post('/api/v1/auth/login', { data: { email, password: PASSWORD } });
    expect((await res.json()).accessToken).toBeTruthy();
  });
});
