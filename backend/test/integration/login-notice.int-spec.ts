import type { INestApplication } from '@nestjs/common';
import type { PrismaService } from '../../src/common/prisma.service';

/**
 * The owner hears about a run of wrong passwords. Runs with no free-try limit in the way (LOGIN_FREE_TRIES=50) so ten failures need no
 * waiting; the policy is read when the app starts, so the modules load after the env is set and the env is put back afterwards.
 */
const V = '/api/v1';
let app: INestApplication;
let prisma: PrismaService;
let h: typeof import('./helpers');
const before = process.env.LOGIN_FREE_TRIES;

beforeAll(async () => {
  process.env.LOGIN_FREE_TRIES = '50';
  jest.resetModules();
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  h = require('./helpers') as typeof import('./helpers');
  app = await h.createApp();
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  prisma = app.get(require('../../src/common/prisma.service').PrismaService);
});
afterAll(async () => {
  await app.close();
  if (before === undefined) delete process.env.LOGIN_FREE_TRIES;
  else process.env.LOGIN_FREE_TRIES = before;
});

it('ten wrong passwords in a row leave one notice and an audit entry for the account owner, without saying which password was tried', async () => {
  const { email, userId } = await h.register(app);
  for (let i = 0; i < 12; i++) expect((await h.api(app).post(`${V}/auth/login`).send({ email, password: `guess-number-${i}` })).status).toBe(401);
  const notes = await prisma.notification.findMany({ where: { userId, title: 'Repeated failed sign-ins' } });
  expect(notes).toHaveLength(1);
  expect(notes[0].body).toContain('10 times');
  expect(notes[0].body).not.toContain('guess-number');
  expect(notes[0].link).toBe('/settings');
  expect(await prisma.auditLog.count({ where: { actorId: userId, action: 'auth.login.repeated-failures' } })).toBe(1);
});
