import { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { api, bearer, createApp, register } from './helpers';

/**
 * Whose loyalty e-mail is it, at a household-wide forwarding address (docs/sync-orchestrator.md): by the member's
 * address or alias, by member digits, by greeting; else NEEDS_MEMBER with a one-time replay once the member is picked.
 * Also: a re-delivered message is a duplicate, and a card alert from a bank never changes a points balance.
 * Synthetic data only: invented names, addresses and numbers.
 */
const V = '/api/v1';
const prisma = new PrismaClient();
const SECRET = process.env.INBOUND_EMAIL_SECRET as string;
let app: INestApplication;
let token: string;
let userId: string;
let address: string;
let alex: string;
let riley: string;
let alexAcct: string;
let rileyAcct: string;
let seq = 0;

const mime = (o: { from: string; to: string; subject: string; text: string; dkim: string; id?: string }) =>
  Buffer.from(
    [
      `Authentication-Results: mx.pointwise.test; dkim=pass header.d=${o.dkim}; spf=pass`,
      `From: ${o.from}`,
      `To: ${o.to}`,
      `Subject: ${o.subject}`,
      `Date: ${new Date(Date.now() + 5000).toUTCString()}`,
      `Message-ID: <${o.id ?? `mm${Date.now()}-${seq++}`}@test.example>`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      '',
      o.text,
    ].join('\r\n'),
  );
const bonvoy = (to: string, text: string, id?: string) => mime({ from: 'Marriott Bonvoy <no-reply@e.marriott.com>', to, subject: 'Your Bonvoy points', dkim: 'marriott.com', text, id });
const deliver = (raw: Buffer) => api(app).post(`${V}/inbound/email`).set('x-inbound-secret', SECRET).set('x-envelope-to', address).set('content-type', 'message/rfc822').send(raw).expect(202);
const balance = async (id: string) => (await prisma.loyaltyAccount.findUniqueOrThrow({ where: { id } })).balance;

beforeAll(async () => {
  app = await createApp();
  const a = await register(app);
  token = a.token;
  userId = a.userId;
  await api(app).post(`${V}/subscription/checkout`).set(bearer(token)).send({ interval: 'month' }).expect(201);
  const hh = (await api(app).get(`${V}/household`).set(bearer(token)).expect(200)).body;
  alex = hh.members.find((m: any) => m.isPrimary).id;
  await api(app).patch(`${V}/household/members/${alex}`).set(bearer(token)).send({ nickname: 'Alex', email: 'alex.fixture@gmail.example' }).expect(200);
  riley = (await api(app).post(`${V}/household/members`).set(bearer(token)).send({ nickname: 'Riley', relationship: 'SPOUSE', emailAliases: ['Riley.Work@Example.test'] }).expect(201)).body.id;
  const acct = async (profileId: string, number: string) =>
    (await api(app).post(`${V}/loyalty/accounts`).set(bearer(token)).send({ profileId, programCode: 'MAR_BONVOY', accountNumber: number, balance: 10_000 }).expect(201)).body.id as string;
  alexAcct = await acct(alex, 'MB0000001111');
  rileyAcct = await acct(riley, 'MB0000002222');
  address = (await api(app).get(`${V}/capture/status`).set(bearer(token)).expect(200)).body.inbox.address;
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

describe('TC-MAILMEMBER: whose loyalty e-mail at the household address', () => {
  it('goes to the member whose alias it was sent to', async () => {
    const r = await deliver(bonvoy('Riley <riley.work@example.test>', 'Your current points balance is 12,500.'));
    expect(r.body.status).toBe('PROCESSED');
    expect(await balance(rileyAcct)).toBe(12_500);
    expect(await balance(alexAcct)).toBe(10_000);
  });

  it("goes to the member whose number it shows, and to the member it greets", async () => {
    await deliver(bonvoy('Family <family@example.test>', 'Member number ending in 1111. Your current points balance is 11,000.'));
    expect(await balance(alexAcct)).toBe(11_000);
    await deliver(bonvoy('Family <family@example.test>', 'Dear Riley,\nYour current points balance is 13,000.'));
    expect(await balance(rileyAcct)).toBe(13_000);
  });

  it('an address with a +tag still matches the member', async () => {
    await deliver(bonvoy('A <alex.fixture+bonvoy@gmail.example>', 'Your current points balance is 11,200.'));
    expect(await balance(alexAcct)).toBe(11_200);
  });

  it('without any clue it waits for the member, then applies once', async () => {
    const before = await prisma.inboundEmail.count({ where: { userId, status: 'NEEDS_MEMBER' } });
    const r = await deliver(bonvoy('Family <family@example.test>', 'Your current points balance is 14,000.'));
    expect(r.body.status).toBe('NEEDS_MEMBER');
    const s = (await api(app).get(`${V}/capture/status`).set(bearer(token)).expect(200)).body;
    expect(s.needsMember.length).toBe(before + 1);
    const item = s.needsMember.find((i: any) => i.program === 'MAR_BONVOY');
    expect(item).toBeTruthy();
    // the body is never kept; only the parsed facts
    const row = await prisma.inboundEmail.findUniqueOrThrow({ where: { id: s.needsMember[0].id } });
    expect(JSON.stringify(row.pending)).not.toContain('Your current points balance');
    const done = (await api(app).post(`${V}/capture/items/${s.needsMember[0].id}/member`).set(bearer(token)).send({ profileId: riley }).expect(200)).body;
    expect(done.status).toBe('PROCESSED');
    expect(await balance(rileyAcct)).toBe(14_000);
    await api(app).post(`${V}/capture/items/${s.needsMember[0].id}/member`).set(bearer(token)).send({ profileId: riley }).expect(400);
  });

  it('a re-delivered message is recorded as a duplicate and changes nothing', async () => {
    const raw = bonvoy('Riley <riley.work@example.test>', 'Your current points balance is 15,000.', 'redelivered-1');
    expect((await deliver(raw)).body.status).toBe('PROCESSED');
    expect((await deliver(raw)).body.status).toBe('DUPLICATE');
    expect(await balance(rileyAcct)).toBe(15_000);
  });

  it("a bank's card alert never changes a points balance", async () => {
    const mr = (await api(app).post(`${V}/loyalty/accounts`).set(bearer(token)).send({ profileId: alex, currencyCode: 'AMEX_MR', balance: 50_000 }).expect(201)).body.id;
    const seen = await prisma.loyaltyObservation.count({ where: { accountId: mr } });
    await deliver(
      mime({
        from: 'American Express <AmericanExpress@welcome.americanexpress.com>',
        to: 'Alex <alex.fixture@gmail.example>',
        subject: 'Large Purchase Approved',
        dkim: 'americanexpress.com',
        text: 'Merchant: FIXTURE STORE\nAmount: $1,234.00\nDate: 11/02/2026\nCard ending: 12345\nYou have 1,234 points available.',
      }),
    );
    expect(await balance(mr)).toBe(50_000);
    // not even held as a conflict: the alert never reached the points account
    expect(await prisma.loyaltyObservation.count({ where: { accountId: mr } })).toBe(seen);
  });
});
