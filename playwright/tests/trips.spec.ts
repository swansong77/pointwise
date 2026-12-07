import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { apiRegister, uiLogin } from './helpers';

/** AwardWallet parity, Phase 4: Trips & bookings and Spend analysis (synthetic data). */
const noSeriousA11y = async (page: import('@playwright/test').Page) => {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
};

test('TR-01 trips: paste a booking e-mail, add a stay, see the timeline', async ({ page, request }) => {
  const u = await apiRegister(request);
  await uiLogin(page, u.email);
  await page.goto('/travel/trips');
  await expect(page.getByText('No Upcoming Trips')).toBeVisible();
  const paste = page.getByTestId('paste-trip');
  await paste.getByLabel("Sender's domain").fill('email.united.com');
  await paste.getByLabel('Subject').fill('Your trip confirmation');
  await paste.getByLabel('E-mail text').fill('Confirmation number: E2EQX2B\nFlight UA 1234\nDeparture: Jan 14, 2030\nReturn: January 21, 2030\nSFO - EWR');
  await paste.getByTestId('paste-save').click();
  await expect(page.getByTestId('paste-result')).toHaveText('Added: Flight SFO → EWR');
  const add = page.getByTestId('add-trip');
  await add.getByLabel('Kind').selectOption('HOTEL');
  await add.getByLabel('Airline, hotel or company').fill('Harbor Inn');
  await add.getByLabel('What').fill('Stay: Harbor Inn');
  await add.getByLabel('From').fill('2030-03-02');
  await add.getByLabel('To (optional)').fill('2030-03-05');
  await add.getByTestId('trip-save').click();
  await expect(page.getByTestId('trip')).toHaveCount(2);
  await expect(page.getByTestId('trip').first()).toContainText('conf. ••QX2B');
  await noSeriousA11y(page);
});

test('SA-01 spend analysis is a real page', async ({ page, request }) => {
  const u = await apiRegister(request);
  await uiLogin(page, u.email);
  await page.goto('/analytics/spending');
  await expect(page.getByTestId('spend-analysis')).toBeVisible();
  await expect(page.getByTestId('stub-page')).toHaveCount(0);
  await noSeriousA11y(page);
});
