import { expect, test, type Page } from '@playwright/test';
import { apiAddCard, apiRegister, uiLogin } from './helpers';

/** Phone app, phase 5: a statement shared to PointWise from another app (Android share sheet) lands in Spending's import. */
const now = new Date();
const d = (day: number) => {
  const x = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), Math.min(day, now.getUTCDate())));
  return `${String(x.getUTCMonth() + 1).padStart(2, '0')}/${String(x.getUTCDate()).padStart(2, '0')}/${x.getUTCFullYear()}`;
};
const CSV = ['Transaction Date,Description,Amount', `${d(2)},FIXTURE GROCER #12,-54.10`, `${d(2)},FIXTURE FUEL 88,-30.00`].join('\n');

/** what Android does when a file is shared to the installed app: a multipart POST to the manifest's share_target */
const share = (page: Page, name: string, body: string) =>
  page.evaluate(
    ([n, b]) => {
      const form = Object.assign(document.createElement('form'), { method: 'POST', action: '/share-target', enctype: 'multipart/form-data' });
      const input = Object.assign(document.createElement('input'), { type: 'file', name: 'statement' });
      const dt = new DataTransfer();
      dt.items.add(new File([b], n, { type: 'text/csv' }));
      input.files = dt.files;
      form.append(input);
      document.body.append(form);
      form.submit();
    },
    [name, body],
  );

test('PW-SHR-01 a shared statement opens Spending ready to import, is matched to its card, and leaves nothing on the device', async ({ page, request }) => {
  const u = await apiRegister(request);
  await apiAddCard(request, u.token, 'northwind-voyager', undefined, '9876');
  await uiLogin(page, u.email);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);

  await share(page, 'Card9876_Activity.csv', CSV);
  await expect(page).toHaveURL(/\/spending$/);
  await expect(page.getByTestId('share-note')).toContainText('1 shared statement ready');
  const bulk = page.getByTestId('bulk-statements');
  await expect(bulk.getByRole('status').filter({ hasText: 'file' })).toContainText('1 file ready');
  // taken off the device as soon as Spending picked it up
  expect(await page.evaluate(async () => (await (await caches.open('pw-share-v1')).keys()).length)).toBe(0);
  // nothing is sent until the person chooses Import
  await bulk.getByRole('button', { name: 'Import 1 statement' }).click();
  await expect(page.getByTestId('bulk-result').getByRole('status')).toContainText('1 imported · 2 new transactions');
  await expect(page.getByTestId('bulk-file')).toContainText('Northwind Voyager');
});

test('PW-SHR-02 sign-out removes a shared statement that was not imported', async ({ page, request }) => {
  const u = await apiRegister(request);
  await uiLogin(page, u.email);
  await page.evaluate(async () => {
    const c = await caches.open('pw-share-v1');
    await c.put('/__pw/shared/1', new Response('x', { headers: { 'X-File-Name': 'a.pdf', 'X-Shared-At': String(Date.now()) } }));
  });
  await page.getByTestId('sign-out').click();
  await expect(page).toHaveURL(/\/login/);
  await expect.poll(() => page.evaluate(() => caches.has('pw-share-v1'))).toBe(false);
});

test('PW-SHR-03 before the app is ready the server keeps nothing and asks to share again; the manifest offers the share target', async ({ page, request }) => {
  const res = await request.post('/share-target', { multipart: { statement: { name: 'x.csv', mimeType: 'text/csv', buffer: Buffer.from(CSV) } }, maxRedirects: 0 });
  expect(res.status()).toBe(303);
  expect(res.headers()['location']).toBe('/spending?shared=retry');
  const manifest = await (await request.get('/manifest.webmanifest')).json();
  expect(manifest.share_target).toMatchObject({ action: '/share-target', method: 'POST', enctype: 'multipart/form-data' });
  expect(manifest.share_target.params.files[0]).toMatchObject({ name: 'statement' });

  const u = await apiRegister(request);
  await uiLogin(page, u.email);
  await page.goto('/spending?shared=retry');
  await expect(page.getByTestId('share-note')).toContainText('Share the statement again');
  await expect(page).toHaveURL(/\/spending$/);
});
