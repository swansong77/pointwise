/**
 * `bash sync.sh` against fake LoyaltySync and BenefitSync operator APIs: listing, turning a provider on only after a
 * typed "yes" (with who and when sent along), the stronger warning, off again, the engine, and pairing.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

const CLI = join(__dirname, '..', 'src', 'cli.js');
const home = mkdtempSync(join(tmpdir(), 'pw-sync-cli-'));
const ADMIN = 'lsk_testadmin1_0123456789abcdef0123456789abcdef';

interface Call {
  method: string;
  url: string;
  body: unknown;
  auth: string | undefined;
}

function fakeService(rows: Array<Record<string, unknown>>) {
  const calls: Call[] = [];
  const server: Server = createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      const body = b ? JSON.parse(b) : null;
      calls.push({ method: req.method!, url: req.url!, body, auth: req.headers.authorization });
      const json = (s: number, v: unknown) => res.writeHead(s, { 'content-type': 'application/json' }).end(JSON.stringify(v));
      if (req.url === '/health') return json(200, { ok: true });
      if (req.url === '/v1/runner/pair') return json(201, { runnerId: 'runner-1', token: 'lsk_runnertok1_abcdefghijklmnopqrstuvwxyz' });
      if (req.headers.authorization === 'Bearer lsk_runnertok1_abcdefghijklmnopqrstuvwxyz' && req.url === '/v1/runner/recipes') return json(200, []);
      if (req.headers.authorization !== `Bearer ${ADMIN}`) return json(401, { message: 'no' });
      if (req.url === '/v1/admin/recipes') return json(200, rows);
      if (req.url === '/v1/admin/runners/pair-code') return json(201, { code: 'ABCDE-FGHJK' });
      if (req.method === 'PUT' && req.url?.startsWith('/v1/admin/providers/')) {
        const p = req.url.split('/')[4];
        const row = rows.find((r) => r.provider === p)!;
        if ((body as { termsReviewed?: boolean }).termsReviewed !== undefined) row.enabled = (body as { termsReviewed: boolean }).termsReviewed;
        if ('engine' in (body as object)) row.engine = (body as { engine: string | null }).engine;
        return json(200, { ok: true });
      }
      json(404, { message: 'not found' });
    });
  });
  return { server, calls };
}

const row = (provider: string, name: string, over: Record<string, unknown> = {}) => ({ provider, name, verified: false, source: 'starter', prohibited: false, termsNote: `${name}'s terms were not reviewed.`, defaultEngine: 'LOCAL', engine: null, enabled: false, acceptedBy: null, acceptedAt: null, pages: ['balance'], ...over });

let ls: ReturnType<typeof fakeService>;
let bs: ReturnType<typeof fakeService>;
let env: NodeJS.ProcessEnv;

function cli(args: string[], answers = ''): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [CLI, ...args], { env: { ...env, POINTWISE_SYNC_ANSWERS: answers } }, (err, stdout, stderr) => resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: stdout + stderr }));
  });
}

before(async () => {
  ls = fakeService([row('HH_HONORS', 'Hilton Honors'), row('RAKUTEN', 'Rakuten', { defaultEngine: 'HEADLESS' })]);
  bs = fakeService([row('CHASE', 'Chase', { prohibited: true, termsNote: 'Chase forbids bots.' })]);
  for (const s of [ls.server, bs.server]) await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
  const u = (s: Server) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  env = { PATH: process.env.PATH, HOME: home, POINTWISE_SYNC_HOME: join(home, '.pointwise-sync'), LS_RUNNER_URL: u(ls.server), BS_RUNNER_URL: u(bs.server), LS_ADMIN_KEY: ADMIN, BS_ADMIN_KEY: ADMIN };
});
after(() => {
  ls.server.close();
  bs.server.close();
  rmSync(home, { recursive: true, force: true });
});

describe('sync.sh', () => {
  it('lists every recipe with its state and where it runs', async () => {
    const r = await cli(['providers']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /off\s+Hilton Honors\s+HH_HONORS\s+your browser\s+unverified/);
    assert.match(r.out, /Rakuten\s+RAKUTEN\s+headless/);
    assert.match(r.out, /Chase .*terms forbid automation/);
  });

  it('turns a provider on only after a typed yes, and records who and when', async () => {
    let r = await cli(['enable', 'hh_honors'], 'sure');
    assert.match(r.out, /Left off/);
    assert.equal(ls.calls.filter((c) => c.method === 'PUT').length, 0);
    r = await cli(['enable', 'HH_HONORS'], 'yes');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Hilton Honors is on/);
    assert.match(r.out, /in your own browser on this computer/);
    const put = ls.calls.find((c) => c.method === 'PUT')!;
    assert.equal(put.url, '/v1/admin/providers/HH_HONORS/AGENT');
    assert.equal((put.body as { termsReviewed: boolean }).termsReviewed, true);
    assert.equal((put.body as { acceptedBy: string }).acceptedBy, 'owner (sync.sh)');
    assert.match((put.body as { termsNote: string }).termsNote, /^Turned on by the owner with sync\.sh on \d{4}-\d{2}-\d{2}/);
    // a LOCAL provider pairs this computer
    assert.ok(ls.calls.some((c) => c.url === '/v1/runner/pair' && (c.body as { code: string }).code === 'ABCDE-FGHJK'));
    const cfg = JSON.parse(readFileSync(join(home, '.pointwise-sync', 'config.json'), 'utf8'));
    assert.equal(cfg.pairings.loyaltysync.token, 'lsk_runnertok1_abcdefghijklmnopqrstuvwxyz');
  });

  it('warns more strongly when the terms forbid automation', async () => {
    const r = await cli(['enable', 'CHASE'], 'no');
    assert.match(r.out, /terms explicitly forbid automated access/);
    assert.match(r.out, /Left off/);
  });

  it('turns it off again, and sets the engine', async () => {
    let r = await cli(['disable', 'HH_HONORS']);
    assert.match(r.out, /Hilton Honors is off/);
    assert.deepEqual(ls.calls.filter((c) => c.method === 'PUT').at(-1)!.body, { termsReviewed: false });
    r = await cli(['engine', 'RAKUTEN', 'local']);
    assert.match(r.out, /runs in your own browser/);
    assert.deepEqual(ls.calls.filter((c) => c.method === 'PUT').at(-1)!.body, { engine: 'LOCAL' });
    r = await cli(['engine', 'RAKUTEN', 'default']);
    assert.deepEqual(ls.calls.filter((c) => c.method === 'PUT').at(-1)!.body, { engine: null });
    r = await cli(['engine', 'RAKUTEN', 'fast']);
    assert.equal(r.code, 1);
  });

  it('says what is unknown, and prints help', async () => {
    let r = await cli(['enable', 'NOPE']);
    assert.equal(r.code, 1);
    assert.match(r.out, /No recipe for NOPE/);
    r = await cli(['help']);
    assert.match(r.out, /bash sync\.sh setup/);
    r = await cli(['frobnicate']);
    assert.equal(r.code, 1);
  });
});
