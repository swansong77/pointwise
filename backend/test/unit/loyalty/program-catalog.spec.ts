import { existsSync } from 'fs';
import { join } from 'path';
import { parseLoyaltyText, PROGRAM_RULES } from '../../../src/domain/loyalty-email';
import { ALIASES, catalogByCode, catalogForName, codesOf, genericRule, PROGRAM_CATALOG, readFields, ruleFor } from '../../../src/domain/program-catalog';
import { RECIPE_SITES } from '../../../src/domain/program-sites.generated';
import { readRecipeSites } from '../../../scripts/gen-program-sites';

const recipes = join(__dirname, '../../../../loyaltysync/recipes');

describe('program catalog: every program PointWise knows, for the extension', () => {
  it('every program has a category, a unit and at least one site; codes are unique', () => {
    for (const p of PROGRAM_CATALOG) {
      expect(['AIRLINE', 'HOTEL', 'BANK', 'OTHER']).toContain(p.category);
      expect(['miles', 'points']).toContain(p.unit);
      expect(p.domains.length).toBeGreaterThan(0);
    }
    expect(new Set(PROGRAM_CATALOG.map((p) => p.code)).size).toBe(PROGRAM_CATALOG.length);
  });

  it('covers every tuned rule and every recipe, and more than the 33 the extension knew', () => {
    const codes = new Set(PROGRAM_CATALOG.flatMap(codesOf));
    for (const r of PROGRAM_RULES) expect(codes).toContain(r.programCode);
    for (const s of RECIPE_SITES) expect(codes).toContain(s.code);
    expect(PROGRAM_CATALOG.length).toBeGreaterThan(70);
  });

  it('a site belongs to one program only, so a page is never two programs', () => {
    const seen = new Map<string, string>();
    for (const p of PROGRAM_CATALOG)
      for (const d of p.domains) {
        expect(seen.get(d) ?? p.code).toBe(p.code);
        seen.set(d, p.code);
      }
    // Hawaiian's recipe also lists alaskaair.com: it stays Alaska's
    expect(catalogByCode('HA_HAWAIIANMILES')!.domains).not.toContain('alaskaair.com');
  });

  it('puts programs in the right category', () => {
    const cat = (c: string) => catalogByCode(c)?.category;
    for (const c of ['AA_AADVANTAGE', 'DL_SKYMILES', 'UA_MILEAGEPLUS', 'WN_RAPIDREWARDS', 'B6_TRUEBLUE', 'F9_FRONTIER', 'KE_SKYPASS', 'AC_AEROPLAN', 'AF_FLYINGBLUE', 'IB_CLUB', 'NH_ANA']) expect([c, cat(c)]).toEqual([c, 'AIRLINE']);
    for (const c of ['HH_HONORS', 'MAR_BONVOY', 'IHG_ONE', 'WOH_HYATT', 'RADISSON_REWARDS']) expect([c, cat(c)]).toEqual([c, 'HOTEL']);
    for (const c of ['AMEX_MR', 'CHASE_UR', 'C1_MILES', 'CITI_TYP', 'PENFED_POINTS', 'BILT_POINTS', 'NFCU_POINTS']) expect([c, cat(c)]).toEqual([c, 'BANK']);
    for (const c of ['RAKUTEN', 'CAPONE_SHOPPING', 'STARBUCKS', 'SAMSUNG_REWARDS', 'HERTZ', 'MGM_REWARDS']) expect([c, cat(c)]).toEqual([c, 'OTHER']);
  });

  it('aliases resolve both ways: a co-brand currency or a registry code is the same program', () => {
    expect(catalogByCode('FRONTIER_MILES')!.code).toBe('F9_FRONTIER');
    expect(catalogByCode('hilton_points')!.code).toBe('HH_HONORS');
    expect(catalogByCode('SBUX_REWARDS')!.code).toBe('STARBUCKS');
    expect(codesOf(catalogByCode('F9_FRONTIER')!)).toEqual(['F9_FRONTIER', 'FRONTIER_MILES']);
    for (const [alias, code] of Object.entries(ALIASES)) expect(catalogByCode(code)!.aliases).toContain(alias);
    expect(catalogByCode('NOPE')).toBeNull();
  });

  it('a custom account is matched to a program by its name, only when unambiguous', () => {
    expect(catalogForName('Korean Air SKYPASS')!.code).toBe('KE_SKYPASS');
    expect(catalogForName('Iberia Club')!.code).toBe('IB_CLUB');
    expect(catalogForName('Corner Bakery Club')).toBeNull();
    expect(catalogForName('Rewards')).toBeNull();
    expect(catalogForName('')).toBeNull();
  });

  it('Refresh: the account page from the recipe; terms that forbid automation mean by hand only', () => {
    expect(catalogByCode('F9_FRONTIER')!.refresh).toEqual({ url: 'https://www.flyfrontier.com/myfrontier/my-account/', auto: true });
    expect(catalogByCode('CHASE_UR')!.refresh!.auto).toBe(false);
    // the tuned rule's settings win over the recipe's
    expect(catalogByCode('CITI_TYP')!.refresh!.url).toBe('https://online.citi.com/');
  });

  (existsSync(recipes) ? it : it.skip)('the generated sites match loyaltysync/recipes (run scripts/gen-program-sites.ts after changing a recipe)', () => {
    expect(RECIPE_SITES).toEqual(readRecipeSites(recipes));
  });
});

describe('program catalog: reading pages of programs without tuned rules', () => {
  const when = new Date('2026-12-01T00:00:00Z');
  it('the generic rule reads a balance next to the unit word and the tiers; the reading is not complete', () => {
    const rule = ruleFor(catalogByCode('KE_SKYPASS')!);
    expect(rule.generic).toBe(true);
    const p = parseLoyaltyText(rule, '', 'SKYPASS\nMileage balance 54,321 miles\nMorning Calm member', when);
    const r = readFields(rule, p.observations, p.memberDigits);
    expect(r.fields.find((f) => f.field === 'balance')!.value).toBe(54_321);
    expect(r.complete).toBe(false);
  });

  it('a tuned rule with a balance is complete; one with only a status is not', () => {
    const rule = ruleFor(catalogByCode('MAR_BONVOY')!);
    const full = parseLoyaltyText(rule, '', 'Your current points balance is 85,400. Your Gold Elite status is valid through February 28, 2027.', when);
    expect(readFields(rule, full.observations, full.memberDigits)).toMatchObject({ complete: true });
    const part = parseLoyaltyText(rule, '', 'Your Gold Elite status is valid through February 28, 2027.', when);
    const r = readFields(rule, part.observations, part.memberDigits);
    expect(r.complete).toBe(false);
    expect(r.fields.map((f) => f.field)).toEqual(['statusLevel', 'statusDeadline']);
  });

  it('a member number is shown as its last 4 characters at most', () => {
    const r = readFields(genericRule({ code: 'X', name: 'X', unit: 'points', domains: [], tiers: [] }), [], 'AB123456');
    expect(r.fields).toEqual([{ field: 'memberDigits', value: '3456', confidence: 60 }]);
  });
});
