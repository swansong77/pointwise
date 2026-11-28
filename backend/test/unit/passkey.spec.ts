import { defaultPasskeyName, relyingParty } from '../../src/auth/passkey.service';

describe('passkey settings', () => {
  it('passkeys belong to the app address unless overridden', () => {
    expect(relyingParty({ APP_URL: 'https://pw.tail1234.ts.net' })).toEqual({ rpID: 'pw.tail1234.ts.net', origins: ['https://pw.tail1234.ts.net'] });
    expect(relyingParty({})).toEqual({ rpID: 'localhost', origins: ['http://localhost:3000'] });
    expect(relyingParty({ APP_URL: 'https://a.example', WEBAUTHN_RP_ID: ' example ', WEBAUTHN_ORIGINS: 'https://a.example/, https://b.example' })).toEqual({
      rpID: 'example',
      origins: ['https://a.example', 'https://b.example'],
    });
    // empty overrides (compose passes them through empty) fall back to APP_URL
    expect(relyingParty({ APP_URL: 'https://a.example', WEBAUTHN_RP_ID: '', WEBAUTHN_ORIGINS: '' }).rpID).toBe('a.example');
  });

  it('names a passkey after the kind of device when the person gives no name', () => {
    expect(defaultPasskeyName(['hybrid', 'internal'], true)).toBe('Phone passkey');
    expect(defaultPasskeyName(['usb'], false)).toBe('Security key');
    expect(defaultPasskeyName(['internal'], true)).toBe('Synced passkey');
    expect(defaultPasskeyName(['internal'], false)).toBe('This device');
    expect(defaultPasskeyName(undefined, false)).toBe('This device');
  });
});
