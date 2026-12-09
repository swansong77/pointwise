/** The starter issuer recipes in benefitsync/recipes and the mock issuer's: valid, for this service, in the catalog. */
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { mockIssuerRecipe, onPublicAddress } from '../../src/connectors/agent/mock-issuer.recipe';
import { BENEFIT_RECORDS } from '../../src/connectors/records';
import { PROVIDERS } from '../../src/core/catalog';
import { parseRecipe, recordsFromPage } from '../../src/platform/connectors/agent/recipe';

const DIR = join(__dirname, '..', '..', 'recipes');
const files = readdirSync(DIR).filter((f) => f.endsWith('.json'));

describe('starter issuer recipes', () => {
  it('there is one per issuer in the catalog', () => {
    expect(files.map((f) => f.replace('.json', '')).sort()).toEqual(PROVIDERS.map((p) => p.code).filter((c) => !c.startsWith('MOCK_')).sort());
  });

  it('sites that refuse automated browsers are extension-only; terms that forbid automation are by hand (docs/balance-refresh-research.md)', () => {
    const p = files.map((f) => parseRecipe(JSON.parse(readFileSync(join(DIR, f), 'utf8'))));
    const marked = Object.fromEntries(p.filter((r) => r.method && r.method !== 'agent').map((r) => [r.provider, r.method]));
    expect(marked).toEqual({ AMEX: 'extension', CAPITAL_ONE: 'manual', CHASE: 'manual' });
    for (const r of p) if (r.prohibited) expect(r.method).toBe('manual');
  });

  it.each(files)('%s is valid, unverified, runs in the member\'s browser, and reads cards first', (f) => {
    const r = parseRecipe(JSON.parse(readFileSync(join(DIR, f), 'utf8')));
    expect(r.provider).toBe(f.replace('.json', ''));
    expect(r).toMatchObject({ service: 'benefitsync', verified: false, source: 'starter', defaultEngine: 'LOCAL' });
    expect(r.pages[0].record).toBe('CARD');
    expect(r.termsNote).toMatch(/not (reviewed|checked)|terms/);
  });

  it('the issuers with merchant offers can add them; the others read cards only', () => {
    const p = files.map((f) => parseRecipe(JSON.parse(readFileSync(join(DIR, f), 'utf8'))));
    expect(p.filter((r) => r.actions?.ADD_OFFER?.page === 'offers').map((r) => r.provider).sort()).toEqual(['AMEX', 'BOA', 'CAPITAL_ONE', 'CHASE', 'CITI', 'US_BANK', 'WELLS_FARGO']);
  });

  it('Chase is marked as forbidding automation in its terms; the others are not', () => {
    const p = files.map((f) => parseRecipe(JSON.parse(readFileSync(join(DIR, f), 'utf8'))));
    expect(p.filter((r) => r.prohibited).map((r) => r.provider)).toEqual(['CHASE']);
    expect(p.find((r) => r.provider === 'CHASE')!.termsNote).toMatch(/AI agents/);
  });

  it('the mock issuer recipe reads cards, credits, enrollments and offers that pass BenefitSync validation', () => {
    const now = new Date('2026-12-01T00:00:00Z');
    const r = parseRecipe(mockIssuerRecipe('http://benefitsync-mock:4299', 'http://localhost:4299'));
    const [cards, trackers, enroll, offers] = r.pages;
    const recs = [
      ...recordsFromPage(cards, { items: [{ key: 'c1', product: 'AMEX_PLAT', last4: '1001', anniversary: '2026-03-01' }] }, now).records,
      ...recordsFromPage(trackers, { items: [{ cardKey: 'c1', name: 'Uber Cash', usedCents: '500', totalCents: '1500' }] }, now).records,
      ...recordsFromPage(enroll, { items: [{ cardKey: 'c1', name: 'Uber Cash', enrolled: 'true' }] }, now).records,
      ...recordsFromPage(offers, { items: [{ cardKey: 'c1', externalKey: 'o1', merchant: 'Coffee', title: null, spendCents: '2000', rewardCents: '500', percentBp: '', capCents: '', expiresAt: '2027-01-31', state: 'AVAILABLE' }] }, now).records,
    ];
    expect(recs.map((x) => x.kind)).toEqual(['CARD', 'TRACKER', 'ENROLLMENT', 'OFFER']);
    expect(recs[2].data.enrolled).toBe(true);
    expect(BENEFIT_RECORDS.validate(recs, now).rejected).toEqual([]);
    expect(onPublicAddress(r, 'http://benefitsync-mock:4299', 'http://localhost:4299').pages.every((p) => p.url.startsWith('http://localhost:4299/'))).toBe(true);
  });
});
