import { existsSync } from 'fs';
import { join } from 'path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
// The extensions' shared code lives outside backend/: this suite runs in a full checkout and skips inside the container.
const dir = join(__dirname, '../../../../extension-common/src');
const present = existsSync(join(dir, 'visit.ts'));
const visit: any = present ? require(join(dir, 'visit')) : {};
const bridge: any = present ? require(join(dir, 'bridge-protocol')) : {};
const gate: any = present ? require(join(dir, 'page-gate')) : {};
const d = present ? describe : describe.skip;

const NOW = Date.parse('2026-12-06T12:00:00Z');
const base = () => ({
  protocol: 'https:',
  code: 'AMEX',
  autoAllowed: true,
  granted: true,
  accountPage: true,
  memberId: 'alex',
  targets: [{ id: 't1', code: 'AMEX', profileId: 'alex', due: true, kind: 'CARD_CREDITS' }],
  settings: { enabled: true, codes: ['AMEX'] },
  lastAutoAt: null,
  now: NOW,
});

d('a visit to a supported site (URL only)', () => {
  it('no badge off the catalog or without access; a dot when supported; "!" when due for this member', () => {
    expect(visit.visitDecision({ ...base(), code: null }).badge).toBe('');
    expect(visit.visitDecision({ ...base(), granted: false }).badge).toBe('');
    expect(visit.visitDecision({ ...base(), targets: [] }).badge).toBe('•');
    expect(visit.visitDecision(base()).badge).toBe('!');
    // another member's due account does not mark this member's visit
    expect(visit.visitDecision({ ...base(), targets: [{ id: 't1', code: 'AMEX', profileId: 'sam', due: true, kind: 'CARD_CREDITS' }] }).badge).toBe('•');
  });

  it('reads automatically only when every rule holds', () => {
    expect(visit.visitDecision(base()).autoCapture).toBe(true);
    const off = (over: object) => visit.visitDecision({ ...base(), ...over });
    expect(off({ settings: { enabled: false, codes: ['AMEX'] } }).reason).toMatch(/off/);
    expect(off({ settings: { enabled: true, codes: [] } }).autoCapture).toBe(false);
    expect(off({ autoAllowed: false }).reason).toMatch(/terms/); // Chase, Capital One
    expect(off({ protocol: 'http:' }).autoCapture).toBe(false);
    expect(off({ accountPage: false }).reason).toMatch(/account page/);
    expect(off({ memberId: null }).autoCapture).toBe(false);
    expect(off({ targets: [{ id: 't1', code: 'AMEX', profileId: 'alex', due: false, kind: 'CARD_CREDITS' }] }).reason).toBe('not due');
    expect(off({ lastAutoAt: NOW - 3_600_000 }).reason).toMatch(/12 hours/);
    expect(off({ lastAutoAt: NOW - 13 * 3_600_000 }).autoCapture).toBe(true);
  });

  it('keeps only well-formed settings', () => {
    expect(visit.cleanAutoSettings({ enabled: 'yes', codes: ['AMEX', 'bad code', 3] })).toEqual({ enabled: false, codes: ['AMEX'] });
    expect(visit.cleanAutoSettings(null)).toEqual({ enabled: false, codes: [] });
    expect(visit.autoKey(null, 'AMEX')).toBe('-:AMEX');
  });
});

d('the page relay', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  it('accepts only well-formed requests from the PointWise page', () => {
    expect(bridge.parsePageRequest({ source: 'pointwise-app', type: 'hello', requestId: 'r1' })).toEqual({ type: 'hello', requestId: 'r1' });
    expect(bridge.parsePageRequest({ source: 'other', type: 'hello', requestId: 'r1' })).toBeNull();
    expect(bridge.parsePageRequest({ source: 'pointwise-app', type: 'refresh-stale', requestId: 'r2', to: 'cards', memberId: 'not-an-id', targetIds: [] })).toBeNull();
    expect(bridge.parsePageRequest({ source: 'pointwise-app', type: 'refresh-stale', requestId: 'r2', to: 'cards', memberId: id, targetIds: [id, 'x', 5] }).targetIds).toEqual([id]);
    expect(bridge.parsePageRequest({ source: 'pointwise-app', type: 'run', requestId: 'r3' })).toBeNull();
  });

  it("answers only the member's own PointWise addresses, port included", () => {
    const servers = ['https://pw.example.ts.net', 'http://192.168.1.20:3000'];
    expect(bridge.senderAllowed('https://pw.example.ts.net', servers)).toBe(true);
    expect(bridge.senderAllowed('http://192.168.1.20:3000', servers)).toBe(true);
    expect(bridge.senderAllowed('http://192.168.1.20:8080', servers)).toBe(false);
    expect(bridge.senderAllowed('https://evil.example', servers)).toBe(false);
    expect(bridge.senderAllowed(undefined, servers)).toBe(false);
    expect(bridge.bridgeMatches(servers)).toEqual(['https://pw.example.ts.net/*', 'http://192.168.1.20/*']);
  });

  it("refreshes only the server's own due list, for that member and this extension's kinds", () => {
    const server = [
      { id: 'a', profileId: 'alex', due: true, kind: 'LOYALTY_ACCOUNT' },
      { id: 'b', profileId: 'sam', due: true, kind: 'LOYALTY_ACCOUNT' },
      { id: 'c', profileId: 'alex', due: false, kind: 'LOYALTY_ACCOUNT' },
      { id: 'd', profileId: 'alex', due: true, kind: 'CARD_CREDITS' },
    ];
    expect(bridge.targetsToRefresh(server, ['a', 'b', 'c', 'd', 'zzz'], 'alex', ['LOYALTY_ACCOUNT']).map((t: any) => t.id)).toEqual(['a']);
  });
});

d('whether a bank page can be read yet', () => {
  const onSite = (h: string) => h.endsWith('bank.example');
  it('sign-in, refused, ready or wait', () => {
    expect(gate.pageGate('https://www.bank.example/login', 'Sign in', onSite)).toBe('sign-in');
    expect(gate.pageGate('https://www.bank.example/account', 'Access denied', onSite)).toBe('blocked');
    expect(gate.pageGate('https://www.bank.example/account', 'Gold Card ••••12345 Balance $1,234.56 Sign out', onSite)).toBe('ready');
    expect(gate.pageGate('https://www.bank.example/account', 'Enter your password', onSite)).toBe('sign-in');
    expect(gate.pageGate('https://other.example/account', 'Balance $1', onSite)).toBe('wait');
    expect(gate.pageGate('http://www.bank.example/account', 'Balance $1', onSite)).toBe('wait');
    expect(gate.pageGate('not a url', '', onSite)).toBe('wait');
  });
});
