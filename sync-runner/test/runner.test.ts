/**
 * PointWise Sync on this computer, with a real browser (headless) against a small fixture program site:
 *   - teach mode: stable selectors for what you point at; sign-in fields noted, typed values never read;
 *   - marks → a recipe that reads the same values back;
 *   - your own sign-in (simulated here) instead of a stored password, then the profile remembers it;
 *   - the runner loop against a fake sync service: claim a job, read, report.
 * Run: cd sync-runner && npm test   (uses Google Chrome when installed, else Playwright's Chromium)
 */
import assert from 'node:assert/strict';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

const home = mkdtempSync(join(tmpdir(), 'pw-sync-test-'));
process.env.POINTWISE_SYNC_HOME = home;

// loaded after POINTWISE_SYNC_HOME is set
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { openProfile } = require('../src/browser') as typeof import('../src/browser');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const teachMod = require('../src/teach') as typeof import('../src/teach');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { teachScript } = require('../src/teach-page') as typeof import('../src/teach-page');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { readPages, ensureSignedIn } = require('../src/platform/connectors/agent/recipe-run') as typeof import('../src/platform/connectors/agent/recipe-run');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { runLoop, runRecipe } = require('../src/runner') as typeof import('../src/runner');

/** A tiny program site: sign-in form, an account page with generated class names, a certificate list. */
function programSite() {
  const sessions = new Set<string>();
  let logins = 0;
  const page = (body: string) => `<!doctype html><html><head><title>Program</title></head><body>${body}</body></html>`;
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const sid = /sid=(\w+)/.exec(req.headers.cookie ?? '')?.[1];
    const signed = !!sid && sessions.has(sid);
    const send = (s: number, b: string, h: Record<string, string> = {}) => {
      res.writeHead(s, { 'content-type': 'text/html', ...h });
      res.end(b);
    };
    if (req.url === '/login' && req.method === 'POST') {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        logins++;
        const f = new URLSearchParams(b);
        if (f.get('user') !== 'alex@example.test' || f.get('pass') !== 'secret-pass') return send(200, page('<p>Wrong</p>'));
        const id = String(Math.random()).slice(2);
        sessions.add(id);
        send(302, '', { location: '/account', 'set-cookie': `sid=${id}; Path=/; Max-Age=3600` });
      });
      return;
    }
    if (req.url === '/login') return send(200, page('<form method="post" action="/login"><label>Email <input id="email-input" name="user" type="email"></label><label>Password <input name="pass" type="password" class="css-1x2y3z"></label><button type="submit" class="btn primary">Sign in</button></form>'));
    if (!signed) return send(302, '', { location: '/login' });
    if (req.url === '/account')
      return send(200, page(`<header><a href="/logout" class="nav-link">Sign out</a> <span class="sc-a1b2c3d4">Alex</span></header>
<main><section class="summary"><div class="tile"><h2>Points</h2><span class="css-9f8e7d6c" data-testid="points-balance">485,000</span></div>
<div class="tile"><h2>Status</h2><span class="tier-name">Diamond</span></div>
<div class="tile"><h2>Expires</h2><span>Dec 31, 2027</span></div></section></main>`));
    if (req.url === '/certs')
      return send(200, page(`<header><a href="/logout" class="nav-link">Sign out</a></header><ul class="cert-list"><li class="cert"><b>Free Night</b> <i class="exp">Expires 3/15/2027</i></li><li class="cert"><b>Free Night 2</b> <i class="exp">Expires 4/1/2027</i></li><li class="cert"><b>Upgrade</b> <i class="exp">Expires 5/2/2027</i></li></ul>`));
    send(404, page('no'));
  });
  return { server, sessions, logins: () => logins };
}

let site: ReturnType<typeof programSite>;
let B = '';
before(async () => {
  site = programSite();
  await new Promise<void>((r) => site.server.listen(0, '127.0.0.1', () => r()));
  B = `http://127.0.0.1:${(site.server.address() as AddressInfo).port}`;
});
after(() => {
  site.server.close();
  rmSync(home, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('teach mode in a real browser', () => {
  it('notes sign-in fields without their values, and finds stable selectors for marked values', async () => {
    const ls = await openProfile(join(home, 'profiles', 'teach'), { headless: true });
    const msgs: Array<Record<string, unknown>> = [];
    await ls.context.exposeBinding('__pwTeachSend', (_s: unknown, m: Record<string, unknown>) => void msgs.push(m));
    const fields = teachMod.FIELDS.loyaltysync.map(({ id, label, list, within, optional }) => ({ id, label, list, within, optional }));
    await ls.context.addInitScript({ content: `(${teachScript.toString()})(${JSON.stringify(fields)});` });
    try {
      await ls.page.goto(`${B}/login`);
      await ls.page.fill('#email-input', 'alex@example.test');
      await ls.page.fill('input[name=pass]', 'secret-pass');
      await Promise.all([ls.page.waitForURL(`${B}/account`), ls.page.click('button[type=submit]')]);
      await sleep(200);
      const marks = teachMod.emptyMarks();
      const mark = async (id: string, sel: string) => {
        await ls.page.evaluate((f: string) => (window as any).__pwTeachArm(f), id);
        await ls.page.click(sel);
        await sleep(150);
      };
      await mark('signedIn', 'a.nav-link');
      await mark('balance', '[data-testid=points-balance]');
      await mark('status', '.tier-name');
      await mark('expiry', 'section.summary .tile:nth-of-type(3) span');
      await ls.page.goto(`${B}/certs`);
      await sleep(200);
      await mark('certificates', 'li.cert:nth-of-type(2) b');
      await mark('certExpiry', 'li.cert:nth-of-type(1) i.exp');
      for (const m of msgs) teachMod.onMessage(marks, m as never, () => undefined);

      // what was typed never left the page
      const all = JSON.stringify(msgs);
      assert.ok(!all.includes('secret-pass') && !all.includes('alex@example.test'), 'typed values must not be sent');
      assert.equal(marks.username, 'input[name="user"]');
      assert.equal(marks.password, 'input[name="pass"]');
      assert.equal(marks.submit, 'button.btn.primary');
      // stable choices: the test id over the generated class, a readable class, a short path for the bare span
      assert.equal(marks.single.balance.selector, 'span[data-testid="points-balance"]');
      assert.equal(marks.single.status.selector, 'span.tier-name');
      assert.equal(marks.single.signedIn.selector, 'a.nav-link');
      assert.match(marks.single.expiry.selector, /div\.tile:nth-of-type\(3\)/);
      assert.equal(marks.lists.certificates.item, 'ul.cert-list > li.cert');
      assert.equal(marks.lists.certificates.count, 3);
      assert.equal(marks.within.certExpiry.selector, 'i.exp');

      // marks → a recipe that reads the same values back
      const recipe = teachMod.buildRecipe({ service: 'loyaltysync', provider: 'HH_HONORS', name: 'Test Program', hosts: ['127.0.0.1'], loginUrl: `${B}/login`, defaultEngine: 'LOCAL', termsNote: 'test', prohibited: false, constants: { CERTIFICATE: { category: 'FREE_NIGHT' } } }, marks, new Date('2026-12-01T00:00:00Z'));
      assert.equal(recipe.source, 'recorded');
      assert.equal(recipe.login.url, `${B}/login`);
      assert.deepEqual(recipe.pages.map((p) => `${p.name}:${p.record}`), ['balance:BALANCE', 'balance:STATUS', 'certificates:CERTIFICATE']);
      const out = await readPages(ls.session, recipe, { now: new Date() });
      assert.deepEqual(
        out.records.map((r) => r.data),
        [{ balance: 485000, expiresAt: '2027-12-31' }, { level: 'Diamond' }, { category: 'FREE_NIGHT', name: 'Free Night Expires 3/15/2027', expiresAt: '2027-03-15' }, { category: 'FREE_NIGHT', name: 'Free Night 2 Expires 4/1/2027', expiresAt: '2027-04-01' }, { category: 'FREE_NIGHT', name: 'Upgrade Expires 5/2/2027', expiresAt: '2027-05-02' }],
      );
      writeFileSync(join(home, 'taught.json'), JSON.stringify(recipe));
    } finally {
      await ls.session.close();
    }
  });
});

describe('your own sign-in, remembered by the profile', () => {
  it('the member signs in in the window (no password stored); the next run needs no sign-in', async () => {
    const recipe = JSON.parse(require('node:fs').readFileSync(join(home, 'taught.json'), 'utf8'));
    const profile = join(home, 'profiles', 'loyaltysync', 'HH_HONORS');
    // headless, so nobody can help: no session yet → it stops and asks
    const first = await runRecipe(recipe, profile, { kind: 'READ', hintFields: [] }, { headless: true }, () => undefined);
    assert.equal(first.signal, 'SESSION_EXPIRED');
    // the member signs in themselves (simulated: what a person does in the window)
    const ls = await openProfile(profile, { headless: true });
    let asked = '';
    await ensureSignedIn(ls.session, recipe, {
      now: new Date(),
      human: {
        async wait(reason, _m, done) {
          asked = reason;
          await ls.page.fill('#email-input', 'alex@example.test');
          await ls.page.fill('input[name=pass]', 'secret-pass');
          await Promise.all([ls.page.waitForURL(`${B}/account`), ls.page.click('button[type=submit]')]);
          return done();
        },
      },
    });
    assert.equal(asked, 'SIGN_IN');
    await ls.session.close();
    // the profile remembers it: a later run reads without signing in
    const before = site.logins();
    const again = await runRecipe(recipe, profile, { kind: 'READ', hintFields: ['certificates'] }, { headless: true }, () => undefined);
    assert.equal(again.signal, null, String(again.message));
    assert.equal(site.logins(), before);
    assert.equal(again.records[0].data.balance, 485000);
    assert.equal(again.records.length, 5);
  });
});

describe('the runner loop', () => {
  it('claims a job from the service, reads in the profile, and reports only plain values', async () => {
    const recipe = JSON.parse(require('node:fs').readFileSync(join(home, 'taught.json'), 'utf8'));
    const results: unknown[] = [];
    let served = false;
    const svc: Server = createServer((req, res) => {
      if (req.headers.authorization !== 'Bearer lsk_runner1234_abcdefghijklmnopqrstuvwxyz') {
        res.writeHead(401).end('{}');
        return;
      }
      if (req.url?.startsWith('/v1/runner/jobs?')) {
        const job = served ? null : { id: 'job-1', kind: 'READ', linkId: 'link-aaaaaaaa', provider: 'HH_HONORS', member: 'Alex', deadline: new Date(Date.now() + 60_000).toISOString(), hintFields: [], action: null, recipe };
        served = true;
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ job }));
        return;
      }
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        results.push(JSON.parse(b));
        res.writeHead(201, { 'content-type': 'application/json' }).end('{"ok":true}');
      });
    });
    await new Promise<void>((r) => svc.listen(0, '127.0.0.1', () => r()));
    const url = `http://127.0.0.1:${(svc.address() as AddressInfo).port}`;
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'config.json'), JSON.stringify({ name: 'test', pairings: { loyaltysync: { url, runnerId: 'r1', token: 'lsk_runner1234_abcdefghijklmnopqrstuvwxyz' } }, profileOwners: { 'loyaltysync:HH_HONORS': 'link-aaaaaaaa' } }));
    try {
      await runLoop({ headless: true }, () => results.length > 0);
      assert.equal(results.length, 1);
      const r = results[0] as { records: Array<{ kind: string; data: Record<string, unknown> }>; signal: string | null };
      assert.equal(r.signal, null);
      assert.equal(r.records[0].data.balance, 485000);
      assert.ok(!JSON.stringify(r).includes('secret-pass'));
    } finally {
      svc.close();
    }
  });
});
