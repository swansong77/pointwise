/**
 * The provider catalog: data, not code. `frequency` is the default sync tier from the sync-safety framework
 * (docs/loyaltysync-sync-safety.md); `centsPerPoint` is a planning value for estimatedValueCents.
 * Email sender domains come from the vendored PointWise parser (PROGRAM_RULES), keyed by the same code.
 */
import { catalogOf, Frequency, ProgramKind } from './types';

export interface ProviderInfo {
  code: string;
  name: string;
  kind: ProgramKind;
  frequency: Frequency;
  /** cents per point (cash programs: 1 = balances are in cents) */
  centsPerPoint: number;
}

const p = (code: string, name: string, kind: ProgramKind, frequency: Frequency, centsPerPoint: number): ProviderInfo => ({ code, name, kind, frequency, centsPerPoint });

export const PROVIDERS: ProviderInfo[] = [
  // HIGH: daily
  p('HH_HONORS', 'Hilton Honors', 'HOTEL', 'HIGH', 0.5),
  p('MAR_BONVOY', 'Marriott Bonvoy', 'HOTEL', 'HIGH', 0.8),
  p('WOH_HYATT', 'World of Hyatt', 'HOTEL', 'HIGH', 1.7),
  p('IHG_ONE', 'IHG One Rewards', 'HOTEL', 'HIGH', 0.5),
  p('AA_AADVANTAGE', 'American Airlines AAdvantage', 'AIRLINE', 'HIGH', 1.4),
  p('DL_SKYMILES', 'Delta SkyMiles', 'AIRLINE', 'HIGH', 1.2),
  p('UA_MILEAGEPLUS', 'United MileagePlus', 'AIRLINE', 'HIGH', 1.2),
  p('WN_RAPIDREWARDS', 'Southwest Rapid Rewards', 'AIRLINE', 'HIGH', 1.3),
  p('CHASE_UR', 'Chase Ultimate Rewards', 'BANK', 'HIGH', 1.5),
  p('AMEX_MR', 'American Express Membership Rewards', 'BANK', 'HIGH', 1.5),
  // MEDIUM: every 3–7 days
  p('RAKUTEN', 'Rakuten', 'CASHBACK', 'MEDIUM', 1),
  p('TOPCASHBACK', 'TopCashback', 'CASHBACK', 'MEDIUM', 1),
  p('RETAILMENOT', 'RetailMeNot', 'CASHBACK', 'MEDIUM', 1),
  p('FUEL_REWARDS', 'Shell Fuel Rewards', 'GAS', 'MEDIUM', 1),
  p('PAYPAL_REWARDS', 'PayPal Rewards', 'CASHBACK', 'MEDIUM', 1),
  p('CAPONE_SHOPPING', 'Capital One Shopping', 'CASHBACK', 'MEDIUM', 1),
  p('AS_MILEAGEPLAN', 'Alaska Mileage Plan', 'AIRLINE', 'MEDIUM', 1.4),
  p('B6_TRUEBLUE', 'JetBlue TrueBlue', 'AIRLINE', 'MEDIUM', 1.3),
  p('CITI_TYP', 'Citi ThankYou Rewards', 'BANK', 'MEDIUM', 1.5),
  p('C1_MILES', 'Capital One Miles', 'BANK', 'MEDIUM', 1.5),
  p('BILT_POINTS', 'Bilt Rewards', 'BANK', 'MEDIUM', 1.5),
  // LOW: monthly
  p('STARBUCKS', 'Starbucks Rewards', 'DINING', 'LOW', 3),
  p('TARGET_CIRCLE', 'Target Circle', 'MERCHANT', 'LOW', 1),
  p('CVS_EXTRACARE', 'CVS ExtraCare', 'MERCHANT', 'LOW', 1),
  p('HERTZ', 'Hertz Gold Plus Rewards', 'CAR_RENTAL', 'LOW', 0.6),
  p('NATIONAL', 'National Emerald Club', 'CAR_RENTAL', 'LOW', 0.6),
  // the fictional fixture provider (mock-site), for demos and tests
  p('MOCK_HOTEL_API', 'Mock Hotel (demo)', 'HOTEL', 'HIGH', 0.5),
  p('MOCK_AIRLINE_WEB', 'Mock Airline (demo)', 'AIRLINE', 'HIGH', 1.2),
];

const BY_CODE = new Map(PROVIDERS.map((x) => [x.code, x]));

/** The catalog the platform reads (names and default frequencies). */
export const LOYALTY_CATALOG = catalogOf(PROVIDERS);

/** Unknown providers (a connector added before the catalog) default to LOW frequency and no value. */
export function providerInfo(code: string): ProviderInfo {
  return BY_CODE.get(code) ?? { code, name: code, kind: 'OTHER', frequency: 'LOW', centsPerPoint: 0 };
}

export const estimateValueCents = (code: string, points: number): number => Math.round(points * providerInfo(code).centsPerPoint);
