import { DEFAULT_LOGIN_THROTTLE, delayAfter, describeWait, loginThrottlePolicy, normalizeLoginEmail } from '../../src/domain/login-throttle';

describe('per-account sign-in throttling rule', () => {
  it('the first five wrong passwords cost nothing, then the wait doubles from 1 second', () => {
    expect([1, 2, 3, 4].map((n) => delayAfter(n))).toEqual([0, 0, 0, 0]);
    expect([5, 6, 7, 8, 9, 10].map((n) => delayAfter(n))).toEqual([1, 2, 4, 8, 16, 32]);
  });

  it('never waits longer than 15 minutes, and never locks the account for good', () => {
    expect(delayAfter(15)).toBe(900);
    expect(delayAfter(10_000)).toBe(900);
    expect(Number.isFinite(delayAfter(Number.MAX_SAFE_INTEGER))).toBe(true);
  });

  it('reads its limits from the environment, ignoring bad values', () => {
    expect(loginThrottlePolicy({ LOGIN_FREE_TRIES: '3', LOGIN_MAX_DELAY_SEC: '60' })).toMatchObject({ freeTries: 3, maxDelaySec: 60 });
    expect(loginThrottlePolicy({ LOGIN_FREE_TRIES: '0', LOGIN_MAX_DELAY_SEC: 'soon' })).toEqual(DEFAULT_LOGIN_THROTTLE);
    expect(loginThrottlePolicy({})).toEqual(DEFAULT_LOGIN_THROTTLE);
    expect(delayAfter(4, loginThrottlePolicy({ LOGIN_FREE_TRIES: '3', LOGIN_MAX_DELAY_SEC: '60' }))).toBe(2);
  });

  it('counts case and spacing variants of an address as the same account', () => {
    expect(normalizeLoginEmail('  Demo@PointWise.Local ')).toBe('demo@pointwise.local');
  });

  it('words the wait for people', () => {
    expect(describeWait(1)).toBe('1 second');
    expect(describeWait(0.2)).toBe('1 second');
    expect(describeWait(45)).toBe('45 seconds');
    expect(describeWait(60)).toBe('1 minute');
    expect(describeWait(61)).toBe('2 minutes');
    expect(describeWait(900)).toBe('15 minutes');
  });
});
