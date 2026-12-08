import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { api, bearer, createApp, register } from './helpers';

/**
 * Migration 20270120000000_balance_sources keeps what each member chose when sources became combinable: "I type it in"
 * keeps e-mails off, "Program e-mails" becomes no live source with e-mails on, everything else keeps e-mails on.
 * Runs the migration's own data statements against synthetic accounts.
 */
const V = '/api/v1';
const prisma = new PrismaClient();
let app: INestApplication;
let owner: { token: string; userId: string };

beforeAll(async () => {
  app = await createApp();
  owner = await register(app);
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

it('maps the old single choice onto a live source and the e-mail toggle', async () => {
  const profileId = (await prisma.profile.findFirstOrThrow({ where: { userId: owner.userId, isPrimary: true } })).id;
  const make = async (name: string, credentialMode: 'EXTENSION' | 'EMAIL' | 'MANUAL') => {
    const id = (await api(app).post(`${V}/loyalty/accounts`).set(bearer(owner.token)).send({ profileId, customName: name, customKind: 'OTHER', balance: 100 }).expect(201)).body.id as string;
    // as an older release stored it
    await prisma.loyaltyAccount.update({ where: { id }, data: { credentialMode, emailUpdates: true } });
    return id;
  };
  const ext = await make('Fixture Browser Club', 'EXTENSION');
  const mail = await make('Fixture Mail Club', 'EMAIL');
  const hand = await make('Fixture Hand Club', 'MANUAL');
  const sql = readFileSync(join(__dirname, '..', '..', 'prisma', 'migrations', '20270120000000_balance_sources', 'migration.sql'), 'utf8');
  const updates = sql.split('\n').filter((l) => l.startsWith('UPDATE "LoyaltyAccount"'));
  expect(updates).toHaveLength(2);
  for (const u of updates) await prisma.$executeRawUnsafe(`${u.replace(/;\s*$/, '')} AND "userId" = '${owner.userId}'`);
  const read = async (id: string) => (await prisma.loyaltyAccount.findUniqueOrThrow({ where: { id }, select: { credentialMode: true, emailUpdates: true } }));
  expect(await read(ext)).toEqual({ credentialMode: 'EXTENSION', emailUpdates: true });
  expect(await read(mail)).toEqual({ credentialMode: 'MANUAL', emailUpdates: true });
  expect(await read(hand)).toEqual({ credentialMode: 'MANUAL', emailUpdates: false });
});
