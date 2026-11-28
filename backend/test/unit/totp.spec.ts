import {
  base32Decode,
  base32Encode,
  hashRecoveryCode,
  hotp,
  looksLikeRecoveryCode,
  matchTotp,
  newRecoveryCodes,
  newTotpSecret,
  normalizeRecoveryCode,
  otpauthUri,
  stepAt,
} from '../../src/domain/totp';

// RFC 6238 appendix B, SHA-1 secret "12345678901234567890" (the RFC's 8-digit codes, last 6 digits)
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));

describe('authenticator codes (RFC 6238)', () => {
  it('base32 round-trips and matches the RFC secret', () => {
    expect(RFC_SECRET).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32Decode(RFC_SECRET).toString()).toBe('12345678901234567890');
    expect(base32Decode('gezd gnbv-gy3t qojq gezd gnbv gy3t qojq').toString()).toBe('12345678901234567890');
    expect(() => base32Decode('not base32!')).toThrow();
  });

  it.each([
    [59, '287082'],
    [1111111109, '081804'],
    [1111111111, '050471'],
    [1234567890, '005924'],
    [2000000000, '279037'],
    [20000000000, '353130'],
  ])('at %i s the code is %s', (t, code) => {
    expect(hotp(RFC_SECRET, stepAt(t * 1000))).toBe(code);
  });

  it('accepts the code of the step before and after (clock drift), nothing further', () => {
    const now = 1234567890_000;
    const step = stepAt(now);
    expect(matchTotp(RFC_SECRET, hotp(RFC_SECRET, step), now)).toBe(step);
    expect(matchTotp(RFC_SECRET, hotp(RFC_SECRET, step - 1), now)).toBe(step - 1);
    expect(matchTotp(RFC_SECRET, hotp(RFC_SECRET, step + 1), now)).toBe(step + 1);
    expect(matchTotp(RFC_SECRET, hotp(RFC_SECRET, step - 2), now)).toBeNull();
    expect(matchTotp(RFC_SECRET, hotp(RFC_SECRET, step + 2), now)).toBeNull();
  });

  it('never accepts a step at or before the last one used (no replay)', () => {
    const now = 1234567890_000;
    const step = stepAt(now);
    expect(matchTotp(RFC_SECRET, hotp(RFC_SECRET, step), now, step)).toBeNull();
    expect(matchTotp(RFC_SECRET, hotp(RFC_SECRET, step - 1), now, step - 1)).toBeNull();
    expect(matchTotp(RFC_SECRET, hotp(RFC_SECRET, step + 1), now, step)).toBe(step + 1);
  });

  it('ignores spaces and refuses anything that is not six digits', () => {
    const now = 1234567890_000;
    const code = hotp(RFC_SECRET, stepAt(now));
    expect(matchTotp(RFC_SECRET, `${code.slice(0, 3)} ${code.slice(3)}`, now)).not.toBeNull();
    for (const bad of ['', '12345', '1234567', 'abcdef', `${code}0`]) expect(matchTotp(RFC_SECRET, bad, now)).toBeNull();
  });

  it('new secrets are 160 bits and differ', () => {
    const a = newTotpSecret();
    expect(base32Decode(a)).toHaveLength(20);
    expect(a).not.toBe(newTotpSecret());
  });

  it('builds the address the app scans', () => {
    const u = new URL(otpauthUri('ABC', 'nora@example.test'));
    expect(u.protocol).toBe('otpauth:');
    expect(u.host).toBe('totp');
    expect(decodeURIComponent(u.pathname)).toBe('/PointWise:nora@example.test');
    expect(Object.fromEntries(u.searchParams)).toEqual({ secret: 'ABC', issuer: 'PointWise', algorithm: 'SHA1', digits: '6', period: '30' });
  });
});

describe('recovery codes', () => {
  it('ten distinct, readable codes', () => {
    const codes = newRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) expect(c).toMatch(/^[a-hjkmnp-z2-9]{4}-[a-hjkmnp-z2-9]{4}-[a-hjkmnp-z2-9]{4}$/);
  });

  it('typing does not matter, and the hash is per account', () => {
    expect(normalizeRecoveryCode(' K7WD-3MQA x9pt ')).toBe('k7wd3mqax9pt');
    expect(hashRecoveryCode('u1', 'k7wd-3mqa-x9pt')).toBe(hashRecoveryCode('u1', 'K7WD3MQAX9PT'));
    expect(hashRecoveryCode('u1', 'k7wd-3mqa-x9pt')).not.toBe(hashRecoveryCode('u2', 'k7wd-3mqa-x9pt'));
  });

  it('tells a recovery code from an app code', () => {
    expect(looksLikeRecoveryCode('k7wd-3mqa-x9pt')).toBe(true);
    expect(looksLikeRecoveryCode('123456')).toBe(false);
    expect(looksLikeRecoveryCode('123456789012')).toBe(false);
  });
});
