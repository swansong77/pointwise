import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { apiRegister, uiLogin } from './helpers';

/** Phone app, phase 3: the install card (Install button or iPhone steps), and push guidance on an iPhone that has not installed it. */
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

test.describe('on an iPhone in the browser', () => {
  test.use({ userAgent: IPHONE, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('PW-INST-01 the Dashboard shows the Add to Home Screen steps, Settings explains push, and Not now is remembered', async ({ page, request }) => {
    const u = await apiRegister(request);
    await uiLogin(page, u.email);
    const card = page.getByTestId('install-card');
    await expect(card).toContainText('Add to Home Screen');
    await expect(card).toContainText('turns on notifications');
    await expect(card.getByRole('button', { name: 'Install PointWise' })).toHaveCount(0);
    const results = await new AxeBuilder({ page }).include('[data-testid="install-card"]').withTags(['wcag2a', 'wcag2aa']).analyze();
    expect(results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);

    // as on a server with push keys (the test stack has none)
    await page.route('**/api/v1/notifications/push/key', (r) => r.fulfill({ json: { publicKey: 'BStandInPublicKeyForTheTest' } }));
    await page.goto('/settings');
    await expect(page.getByTestId('push-ios-install')).toContainText('iOS 16.4');
    await page.unroute('**/api/v1/notifications/push/key');

    await page.goto('/dashboard');
    await card.getByRole('button', { name: 'Not now' }).click();
    await expect(card).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId('best-by-category')).toBeVisible();
    await expect(page.getByTestId('install-card')).toHaveCount(0);
  });
});

test('PW-INST-02 where the browser offers an install prompt, the card\'s Install button opens it', async ({ page, request }) => {
  const u = await apiRegister(request);
  await uiLogin(page, u.email);
  await expect(page.getByTestId('best-by-category')).toBeVisible();
  // no card until the browser offers a prompt
  await expect(page.getByTestId('install-card')).toHaveCount(0);
  // the browser's offer, as Chrome sends it once the app is installable
  await page.evaluate(() => {
    const ev = new Event('beforeinstallprompt', { cancelable: true }) as Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
    ev.prompt = async () => {
      (window as unknown as { __prompted: boolean }).__prompted = true;
    };
    ev.userChoice = Promise.resolve({ outcome: 'accepted' });
    window.dispatchEvent(ev);
  });
  await page.getByTestId('install-card').getByRole('button', { name: 'Install PointWise' }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __prompted?: boolean }).__prompted === true)).toBe(true);
  // accepted: the card goes away
  await expect(page.getByTestId('install-card')).toHaveCount(0);
});
