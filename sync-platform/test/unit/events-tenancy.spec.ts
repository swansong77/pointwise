import { nextDeliveryAt, sign, verifySignature } from '../../src/events/signing';
import { safeToRelease } from '../../src/runner/runner.service';
import { expiryThreshold } from '../../src/events/contract';
import { hashKey, newApiKey, prefixOf, readToken, signToken } from '../../src/tenancy/keys';
import { scrub } from '../../src/audit/audit.service';
import { mask } from '../../src/gateway/util';

const NOW = new Date('2026-11-29T12:00:00Z');
const T = [90, 60, 30, 7];

describe('webhook signatures', () => {
  it('verify what was signed, within the tolerance', () => {
    const h = sign('s3cret', '{"a":1}', NOW);
    expect(h).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    expect(verifySignature('s3cret', '{"a":1}', h, NOW)).toBe(true);
    expect(verifySignature('s3cret', '{"a":2}', h, NOW)).toBe(false);
    expect(verifySignature('other', '{"a":1}', h, NOW)).toBe(false);
    expect(verifySignature('s3cret', '{"a":1}', h, new Date(NOW.getTime() + 301_000))).toBe(false);
    expect(verifySignature('s3cret', '{"a":1}', undefined, NOW)).toBe(false);
    expect(verifySignature('s3cret', '{"a":1}', 't=abc,v1=00', NOW)).toBe(false);
    expect(verifySignature('s3cret', '{"a":1}', h.replace(/v1=../, 'v1=zz'), NOW)).toBe(false);
  });
  it('delivery retries back off, then stop', () => {
    expect(nextDeliveryAt(1, NOW)!.getTime() - NOW.getTime()).toBe(60_000);
    expect(nextDeliveryAt(5, NOW)!.getTime() - NOW.getTime()).toBe(720 * 60_000);
    expect(nextDeliveryAt(6, NOW)).toBeNull();
  });
  it('expiry thresholds 90 / 60 / 30 / 7', () => {
    const d = (n: number) => new Date(NOW.getTime() + n * 86_400_000);
    expect(expiryThreshold(d(5), NOW, T)).toBe(7);
    expect(expiryThreshold(d(20), NOW, T)).toBe(30);
    expect(expiryThreshold(d(59), NOW, T)).toBe(60);
    expect(expiryThreshold(d(85), NOW, T)).toBe(90);
    expect(expiryThreshold(d(120), NOW, T)).toBeNull();
    expect(expiryThreshold(d(-1), NOW, T)).toBeNull();
  });
});

describe('runner credential release', () => {
  const req = (headers: Record<string, string>) => ({ headers });
  it('only over HTTPS behind the proxy, or to this computer', () => {
    expect(safeToRelease(req({ host: 'localhost:4100' }))).toBe(true);
    expect(safeToRelease(req({ host: '127.0.0.1:4100' }))).toBe(true);
    expect(safeToRelease(req({ host: '[::1]:4100' }))).toBe(true);
    expect(safeToRelease(req({ host: 'pw.example.com', 'x-forwarded-proto': 'https' }))).toBe(true);
    expect(safeToRelease(req({ host: '192.168.1.20:4100' }))).toBe(false);
    expect(safeToRelease(req({ host: 'pw.example.com', 'x-forwarded-proto': 'http' }))).toBe(false);
    expect(safeToRelease(req({}))).toBe(false);
  });
});

describe('API keys and signed tokens', () => {
  it('keys have a prefix and only their hash is kept', () => {
    const k = newApiKey();
    expect(k.key.startsWith(`lsk_${k.prefix}_`)).toBe(true);
    expect(prefixOf(k.key)).toBe(k.prefix);
    // every key parses back to its own prefix (base64url prefixes broke this for about one key in six)
    for (let i = 0; i < 500; i++) {
      const x = newApiKey();
      expect(prefixOf(x.key)).toBe(x.prefix);
    }
    expect(k.hash).toBe(hashKey(k.key));
    expect(prefixOf('Bearer nope')).toBeNull();
  });
  it('tokens are purpose-bound, expiring and tamper-evident', () => {
    const t = signToken('s', 'connect', { l: 'x' }, 60, NOW);
    expect(readToken<{ l: string }>('s', 'connect', t, NOW)?.l).toBe('x');
    expect(readToken('s', 'oauth', t, NOW)).toBeNull();
    expect(readToken('other', 'connect', t, NOW)).toBeNull();
    expect(readToken('s', 'connect', t, new Date(NOW.getTime() + 61_000))).toBeNull();
    expect(readToken('s', 'connect', `${t}0`, NOW)).toBeNull();
    expect(readToken('s', 'connect', 'garbage', NOW)).toBeNull();
    expect(readToken('s', 'connect', undefined, NOW)).toBeNull();
  });
  it('audit details and shown usernames hide secrets', () => {
    expect(scrub({ password: 'x', refreshToken: 'y', code: '1', provider: 'P' })).toEqual({ password: '[redacted]', refreshToken: '[redacted]', code: '[redacted]', provider: 'P' });
    expect(scrub(undefined)).toBeUndefined();
    expect(mask('jane@example.com')).toBe('j***@example.com');
    expect(mask('member123')).toBe('me***');
    expect(mask(null)).toBeNull();
  });
});
