import type { INestApplication } from '@nestjs/common';
import { api, createApp, register, uniqueEmail } from './helpers';

/** Per-account sign-in throttling (M-4) against the real Redis (test DB 1) and Postgres. Default policy: 5 free tries, then 1 s, 2 s, … */
const V = '/api/v1';
let app: INestApplication;

beforeAll(async () => {
  app = await createApp();
});
afterAll(async () => {
  await app.close();
});

const login = (email: string, password: string) => api(app).post(`${V}/auth/login`).send({ email, password });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('per-account sign-in throttling', () => {
  it('after five wrong passwords the account must wait, even for the right one; then a correct sign-in resets the count', async () => {
    const { email } = await register(app);
    for (let i = 0; i < 5; i++) expect((await login(email, 'wrong-password-1')).status).toBe(401);
    const blocked = await login(email, 'integration-pass-1');
    expect(blocked.status).toBe(429);
    expect(blocked.headers['retry-after']).toBe('1');
    expect(blocked.body.message).toBe('Too many sign-in attempts. Try again in 1 second.');
    expect(blocked.body.retryAfter).toBe(1);

    await sleep(1100);
    expect((await login(email, 'integration-pass-1')).status).toBe(200);
    // the run is over: the next wrong password is an ordinary 401 again, with no wait after it
    expect((await login(email, 'wrong-password-1')).status).toBe(401);
    expect((await login(email, 'integration-pass-1')).status).toBe(200);
  });

  it('attempts made while waiting are not counted, so they cannot stretch the wait', async () => {
    const { email } = await register(app);
    for (let i = 0; i < 5; i++) await login(email, 'wrong-password-1');
    for (let i = 0; i < 5; i++) expect((await login(email, 'wrong-password-1')).status).toBe(429);
    await sleep(1100);
    expect((await login(email, 'integration-pass-1')).status).toBe(200);
  });

  it('an address with no account is treated exactly the same, so the answer reveals nothing', async () => {
    const email = uniqueEmail('nobody');
    for (let i = 0; i < 5; i++) expect((await login(email, 'wrong-password-1')).status).toBe(401);
    const res = await login(email, 'wrong-password-1');
    expect(res.status).toBe(429);
    expect(res.headers['retry-after']).toBe('1');
  });

  it('case variants of the address share one count', async () => {
    const { email } = await register(app);
    for (let i = 0; i < 5; i++) await login(i % 2 ? email.toUpperCase() : email, 'wrong-password-1');
    expect((await login(email, 'integration-pass-1')).status).toBe(429);
  });

  it('one account waiting does not slow down another', async () => {
    const a = await register(app);
    const b = await register(app);
    for (let i = 0; i < 5; i++) await login(a.email, 'wrong-password-1');
    expect((await login(a.email, 'integration-pass-1')).status).toBe(429);
    expect((await login(b.email, 'integration-pass-1')).status).toBe(200);
  });
});
