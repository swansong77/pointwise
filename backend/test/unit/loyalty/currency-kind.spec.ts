import { currencyKind } from '../../../src/domain/currency-kind';
import { REGISTRY_CURRENCIES } from '../../../src/seed/loyalty-registry';
import { REAL_CURRENCIES } from '../../../src/seed/real-catalog.data';
import { MORE_CURRENCIES } from '../../../src/seed/real-catalog.more';
import { LISTING_CURRENCIES } from '../../../src/seed/verified-listings';
import { CURRENCY_TRAVEL } from '../../../src/seed/strategy';

/** Which registry currencies are banks' points and which are an airline's or hotel's (co-brand cards earn them). */
describe('currency kind', () => {
  it('Frontier Miles is an airline, not bank points, though Capital One Miles is a bank', () => {
    expect(currencyKind({ code: 'FRONTIER_MILES', name: 'Frontier Miles' })).toBe('AIRLINE');
    expect(currencyKind({ code: 'C1_MILES', name: 'Capital One Miles' })).toBe('BANK');
  });

  it('classifies every seeded currency, and nothing is a bank by default', () => {
    const seeded = new Map<string, string>();
    for (const c of [...REGISTRY_CURRENCIES, ...REAL_CURRENCIES, ...MORE_CURRENCIES, ...LISTING_CURRENCIES] as Array<{ code: string; name: string; isCash?: boolean }>) if (!c.isCash) seeded.set(c.code, c.name);
    const kinds: Record<string, string[]> = {};
    for (const [code, name] of seeded) (kinds[currencyKind({ code, name, transferPartners: code in CURRENCY_TRAVEL ? 1 : 0 })] ??= []).push(code);
    for (const k of Object.values(kinds)) k.sort();
    expect(kinds.AIRLINE).toEqual(['AA_MILES', 'AEROPLAN_POINTS', 'ATMOS_POINTS', 'AVIOS', 'DELTA_MILES', 'EMIRATES_MILES', 'FLYING_BLUE_MILES', 'FRONTIER_MILES', 'JETBLUE_POINTS', 'MILES_AND_MORE', 'SOUTHWEST_POINTS', 'UNITED_MILES']);
    expect(kinds.HOTEL).toEqual(['CHOICE_POINTS', 'HILTON_POINTS', 'HYATT_POINTS', 'IHG_POINTS', 'MARRIOTT_POINTS', 'WYNDHAM_POINTS']);
    expect(kinds.BANK).toEqual(expect.arrayContaining(['AMEX_MR', 'BILT_POINTS', 'C1_MILES', 'CHASE_UR', 'CITI_TYP', 'PENFED_POINTS']));
    expect(kinds.BANK).not.toContain('FRONTIER_MILES');
    expect(kinds.OTHER).toEqual(['BRAND_POINTS', 'GM_POINTS']);
  });

  it('a new currency: a bank by name or transfer partners, an airline or hotel by name, else Other', () => {
    expect(currencyKind({ code: 'NEW1', name: 'Wells Fargo Autograph Points' })).toBe('BANK');
    expect(currencyKind({ code: 'NEW2', name: 'Contoso Points', transferPartners: 3 })).toBe('BANK');
    expect(currencyKind({ code: 'NEW3', name: 'Spirit Free Spirit Points' })).toBe('AIRLINE');
    expect(currencyKind({ code: 'NEW4', name: 'Best Western Rewards Points' })).toBe('HOTEL');
    expect(currencyKind({ code: 'NEW5', name: 'Mystery Points' })).toBe('OTHER');
  });
});
