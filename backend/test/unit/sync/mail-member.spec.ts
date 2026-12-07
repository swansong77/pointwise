import { canonicalAddress, greetingName, mailRecipients, resolveMailMember } from '../../../src/domain/mail-member';
import { parseLoyaltyStatement } from '../../../src/domain/loyalty-statement';
import { capturedAt } from '../../../src/domain/captured-at';

const members = [
  { id: 'alex', nickname: 'Alex', email: 'pw.fixture.alex.0000@gmail.com', aliases: [] },
  { id: 'riley', nickname: 'Riley Q', email: null, aliases: ['riley@work.example'] },
];
const none = { recipients: [], text: 'Your balance is 1,000 points.', digitOwners: [] };

describe('whose e-mail is it', () => {
  it('digits first: the member whose account the number is', () => {
    expect(resolveMailMember(members, { ...none, recipients: ['pw.fixture.alex.0000@gmail.com'], digitOwners: ['riley'] }).profileId).toBe('riley');
  });
  it('then the recipient: address or alias, Gmail dots and +tags ignored', () => {
    expect(resolveMailMember(members, { ...none, recipients: ['pwfixturealex0000+points@gmail.com'] }).profileId).toBe('alex');
    expect(resolveMailMember(members, { ...none, recipients: ['Riley@Work.example'] }).profileId).toBe('riley');
    expect(canonicalAddress('A.B+x@GoogleMail.com')).toBe('ab@gmail.com');
  });
  it('then the greeting, by first name', () => {
    expect(resolveMailMember(members, { ...none, text: 'Dear Riley,\nYour balance…' }).profileId).toBe('riley');
    expect(greetingName('Hi there, your statement')).toBeNull();
    expect(greetingName('Alex, your points are waiting')).toBe('Alex');
  });
  it('nothing, or two members sharing an address: unresolved', () => {
    expect(resolveMailMember(members, none).profileId).toBeNull();
    const shared = members.map((m) => ({ ...m, aliases: [...m.aliases, 'family@example.test'] }));
    const r = resolveMailMember(shared, { ...none, recipients: ['family@example.test'] });
    expect(r.profileId).toBeNull();
    expect(r.why).toMatch(/several members/);
  });
  it('reads recipients from headers and from a forwarded block', () => {
    const r = mailRecipients(['Alex <pw.fixture.alex.0000@gmail.com>'], '---------- Forwarded message ---------\nFrom: Bonvoy <x@marriott.com>\nTo: <riley@work.example>\n');
    expect(r).toEqual(expect.arrayContaining(['pwfixturealex0000@gmail.com', 'riley@work.example']));
  });
});

describe('loyalty statement member number', () => {
  it('keeps only the last 4 of a printed member number', () => {
    const st = parseLoyaltyStatement(['Marriott Bonvoy statement', 'Member number: 123456789', 'Statement period 11/01/2026 - 11/30/2026', 'Opening balance 10,000', 'Closing balance 12,000'], new Date('2026-12-01'));
    expect(st.memberDigits).toBe('6789');
  });
});

describe('capture time', () => {
  const now = new Date('2026-12-06T12:00:00Z');
  it('keeps a recent capture time, refuses the future and anything over a day old', () => {
    expect(capturedAt('2026-12-06T11:00:00Z', now).toISOString()).toBe('2026-12-06T11:00:00.000Z');
    expect(capturedAt('2026-12-07T11:00:00Z', now)).toBe(now);
    expect(capturedAt('2026-12-04T11:00:00Z', now)).toBe(now);
    expect(capturedAt('not a date', now)).toBe(now);
  });
});

describe('the remaining mail paths', () => {
  it('one member is that member; a greeting nobody has stays open; non-address text is skipped', () => {
    expect(resolveMailMember([members[0]], { recipients: [], text: '', digitOwners: [] }).profileId).toBe('alex');
    expect(resolveMailMember(members, { recipients: [], text: 'Dear Morgan,', digitOwners: [] }).profileId).toBeNull();
    expect(canonicalAddress('not-an-address')).toBe('not-an-address');
    expect(greetingName('Dear Valued Member, welcome')).toBeNull();
  });
  it('capture time without a value is now', () => {
    const now = new Date('2026-12-06T12:00:00Z');
    expect(capturedAt(undefined, now)).toBe(now);
  });
});
