/** The starter recipes in loyaltysync/recipes and the mock site's: valid, for this service, and in the catalog. */
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { mockSiteRecipe, onPublicAddress } from '../../src/connectors/agent/mock-site.recipe';
import { LOYALTY_RECORDS } from '../../src/connectors/standard';
import { PROVIDERS } from '../../src/core/providers';
import { chooseText, parseRecipe, parseValue, recordsFromPage } from '../../src/platform/connectors/agent/recipe';

const DIR = join(__dirname, '..', '..', 'recipes');
const files = readdirSync(DIR).filter((f) => f.endsWith('.json'));

describe('starter recipes', () => {
  it('there is one for every program in the catalog', () => {
    expect(files.map((f) => f.replace('.json', '')).sort()).toEqual(PROVIDERS.map((p) => p.code).filter((c) => !c.startsWith('MOCK_')).sort());
  });

  it('only Chase Ultimate Rewards is marked as forbidding automation in its terms', () => {
    const p = files.map((f) => parseRecipe(JSON.parse(readFileSync(join(DIR, f), 'utf8'))));
    expect(p.filter((r) => r.prohibited).map((r) => r.provider)).toEqual(['CHASE_UR']);
  });

  it('sites that refuse automated browsers are extension-only; terms that forbid automation are by hand (docs/balance-refresh-research.md)', () => {
    const p = files.map((f) => parseRecipe(JSON.parse(readFileSync(join(DIR, f), 'utf8'))));
    const marked = Object.fromEntries(p.filter((r) => r.method && r.method !== 'agent').map((r) => [r.provider, r.method]));
    expect(marked).toEqual({ AMEX_MR: 'extension', C1_MILES: 'manual', CHASE_UR: 'manual' });
    for (const r of p) if (r.prohibited) expect(r.method).toBe('manual');
  });

  it.each(files)('%s is valid, unverified, for LoyaltySync, and names a catalog program', (f) => {
    const r = parseRecipe(JSON.parse(readFileSync(join(DIR, f), 'utf8')));
    expect(r.provider).toBe(f.replace('.json', ''));
    expect(r.service).toBe('loyaltysync');
    expect(r.verified).toBe(false);
    expect(r.source).toBe('starter');
    expect(PROVIDERS.map((p) => p.code)).toContain(r.provider);
    expect(r.termsNote).toMatch(/not reviewed/);
    // every program runs in the member's own browser by default, except Rakuten, whose sign-in page loads headless
    // with no CAPTCHA (checked 2026-11-30)
    expect(r.defaultEngine).toBe(r.provider === 'RAKUTEN' ? 'HEADLESS' : 'LOCAL');
    expect(r.pages[0].name).toBe('balance');
  });

  const all = files.map((f) => parseRecipe(JSON.parse(readFileSync(join(DIR, f), 'utf8'))));

  it.each(all.map((r) => [r.provider, r] as const))('%s reads its value from the page text when no element is recognised', (_code, r) => {
    const read = (field: string, text: string) => {
      const f = r.pages[0].fields![field];
      const raw = chooseText([], f, text);
      return raw === null ? null : parseValue(raw, f);
    };
    const [p] = r.pages;
    if (p.record === 'CASHBACK' || p.fields!.balance?.parse === 'money') {
      const field = p.record === 'CASHBACK' ? 'balanceCents' : 'balance';
      expect(read(field, 'Hi Alex! Available rewards: $12.50 See all')).toBe(1250);
      expect(read(field, 'Get $200 back when you spend $1,000')).toBeNull();
    } else {
      expect(read('balance', 'Hi Alex! Available points 12,345 Redeem')).toBe(12345);
      expect(read('balance', 'You have 8,250 miles')).toBe(8250);
      expect(read('balance', 'Card ending in 1234 · 40,100 points available')).toBe(40100);
      // promotions, prices and years are not the member's balance
      for (const x of ['Earn 60,000 bonus points', 'Earn 50,000 points available to new members', 'Available balance $1,234.56', 'Your points 2026 guide', 'Available points 10% off']) expect(read('balance', x)).toBeNull();
      expect(read('expiresAt', 'Your points expire on Dec 31, 2028.')).toBe('2028-12-31');
    }
  });

  it.each(all.filter((r) => r.pages.some((p) => p.record === 'STATUS')).map((r) => [r.provider, r] as const))('%s knows its own tiers', (_code, r) => {
    const f = r.pages.find((p) => p.record === 'STATUS')!.fields!.level;
    expect(new Set(f.oneOf).size).toBe(f.oneOf!.length);
    for (const tier of f.oneOf!) {
      expect(parseValue(tier, f)).toBe(tier);
      const raw = chooseText([], f, `Welcome. Your status: ${tier}. 5 nights to go`);
      expect(raw && parseValue(raw, f)).toBe(tier);
    }
    if (f.oneOf!.length > 2) expect(chooseText(f.oneOf!, f, '')).toBeNull(); // a tier table
  });

  it('certificate pages keep the certificate name and its date', () => {
    const now = new Date('2026-12-01T00:00:00Z');
    const mar = all.find((r) => r.provider === 'MAR_BONVOY')!.pages.find((p) => p.record === 'CERTIFICATE')!;
    const text = '1 Free Night Award (up to 35,000 points) Expires Mar 1, 2027';
    const out = recordsFromPage(mar, { items: [{ name: text, expiresAt: text }] }, now);
    expect(out.records.map((x) => x.data)).toEqual([{ category: 'FREE_NIGHT', name: 'Free Night Award', expiresAt: '2027-03-01' }]);
    expect(LOYALTY_RECORDS.validate(out.records, now).rejected).toEqual([]);
  });

  it('records a recipe produces pass LoyaltySync validation', () => {
    const now = new Date('2026-12-01T00:00:00Z');
    const r = parseRecipe(JSON.parse(readFileSync(join(DIR, 'HH_HONORS.json'), 'utf8')));
    const bal = recordsFromPage(r.pages[0], { values: { balance: '485,000', expiresAt: 'Points expire Dec 31, 2028' } }, now);
    const status = recordsFromPage(r.pages[1], { values: { level: 'You are Diamond status' } }, now);
    const certs = recordsFromPage(r.pages[2], { items: [{ name: 'Free Night Reward', expiresAt: 'Expires: Mar 1, 2027' }] }, now);
    const all = [...bal.records, ...status.records, ...certs.records];
    expect(all.map((x) => x.data)).toEqual([{ balance: 485000, expiresAt: '2028-12-31' }, { level: 'Diamond' }, { category: 'FREE_NIGHT', name: 'Free Night Reward', expiresAt: '2027-03-01' }]);
    expect(LOYALTY_RECORDS.validate(all, now).rejected).toEqual([]);
  });

  it('the mock site recipe covers both addresses and moves to the public one for the runner', () => {
    const r = parseRecipe(mockSiteRecipe('http://loyaltysync-mock:4199', 'http://localhost:4199'));
    expect(r.hosts).toEqual(['loyaltysync-mock', 'localhost']);
    const pub = onPublicAddress(r, 'http://loyaltysync-mock:4199', 'http://localhost:4199');
    expect([pub.login.url, ...pub.pages.map((p) => p.url)].every((u) => u.startsWith('http://localhost:4199/'))).toBe(true);
    expect(onPublicAddress(r, 'http://loyaltysync-mock:4199', '')).toBe(r);
  });

  it('unsigned-number ignores negative numbers and dollar balances in bank recipes', () => {
    const chase = parseRecipe(JSON.parse(readFileSync(join(DIR, 'CHASE_UR.json'), 'utf8')));
    expect(recordsFromPage(chase.pages[0], { values: { balance: '-220,014' } }, new Date()).records).toEqual([]);
    expect(recordsFromPage(chase.pages[0], { values: { balance: '$1,234.56' } }, new Date()).records).toEqual([]);
    expect(recordsFromPage(chase.pages[0], { values: { balance: '221,014 pts' } }, new Date()).records[0].data.balance).toBe(221014);
  });
});
