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
  p('PENFED_POINTS', 'PenFed Rewards', 'BANK', 'MEDIUM', 0.85),
  p('WF_REWARDS', 'Wells Fargo Rewards', 'BANK', 'MEDIUM', 1.0),
  p('BOA_POINTS', 'Bank of America Rewards', 'BANK', 'MEDIUM', 1.0),
  p('USB_REWARDS', 'U.S. Bank Rewards', 'BANK', 'MEDIUM', 1.0),
  // LOW: monthly
  p('STARBUCKS', 'Starbucks Rewards', 'DINING', 'LOW', 3),
  p('TARGET_CIRCLE', 'Target Circle', 'MERCHANT', 'LOW', 1),
  p('CVS_EXTRACARE', 'CVS ExtraCare', 'MERCHANT', 'LOW', 1),
  p('HERTZ', 'Hertz Gold Plus Rewards', 'CAR_RENTAL', 'LOW', 0.6),
  p('NATIONAL', 'National Emerald Club', 'CAR_RENTAL', 'LOW', 0.6),
  // more programs, so every one can be connected (no recipe yet: record one with `bash sync.sh teach <CODE>`). Codes are
  // PointWise's where it has the program, so a connection updates the member's existing account.
  p('AC_AEROPLAN', 'Air Canada Aeroplan', 'AIRLINE', 'MEDIUM', 1.4),
  p('BA_AVIOS', 'British Airways Executive Club', 'AIRLINE', 'MEDIUM', 1.3),
  p('AF_FLYINGBLUE', 'Flying Blue (Air France-KLM)', 'AIRLINE', 'MEDIUM', 1.3),
  p('VS_FLYINGCLUB', 'Virgin Atlantic Flying Club', 'AIRLINE', 'MEDIUM', 1.4),
  p('EK_SKYWARDS', 'Emirates Skywards', 'AIRLINE', 'MEDIUM', 1.2),
  p('EY_GUEST', 'Etihad Guest', 'AIRLINE', 'MEDIUM', 1.2),
  p('QR_PRIVILEGE', 'Qatar Privilege Club', 'AIRLINE', 'MEDIUM', 1.3),
  p('SQ_KRISFLYER', 'Singapore KrisFlyer', 'AIRLINE', 'MEDIUM', 1.4),
  p('HA_HAWAIIANMILES', 'HawaiianMiles', 'AIRLINE', 'MEDIUM', 1.0),
  p('AV_LIFEMILES', 'Avianca LifeMiles', 'AIRLINE', 'MEDIUM', 1.5),
  p('TK_MILESSMILES', 'Turkish Airlines Miles&Smiles', 'AIRLINE', 'MEDIUM', 1.3),
  p('CX_ASIAMILES', 'Cathay Asia Miles', 'AIRLINE', 'MEDIUM', 1.3),
  p('NH_ANA', 'ANA Mileage Club', 'AIRLINE', 'MEDIUM', 1.4),
  p('LH_MILESMORE', 'Lufthansa Miles & More', 'AIRLINE', 'MEDIUM', 1.2),
  p('F9_FRONTIER', 'Frontier Miles', 'AIRLINE', 'MEDIUM', 1.0),
  p('NK_FREESPIRIT', 'Spirit Free Spirit', 'AIRLINE', 'MEDIUM', 1.0),
  p('ACCOR_ALL', 'Accor Live Limitless', 'HOTEL', 'MEDIUM', 2.0),
  p('WYN_REWARDS', 'Wyndham Rewards', 'HOTEL', 'MEDIUM', 0.9),
  p('CHOICE_PRIV', 'Choice Privileges', 'HOTEL', 'MEDIUM', 0.6),
  p('BW_REWARDS', 'Best Western Rewards', 'HOTEL', 'MEDIUM', 0.6),
  p('RADISSON_REWARDS', 'Radisson Rewards', 'HOTEL', 'MEDIUM', 0.4),
  p('SONESTA_TRAVELPASS', 'Sonesta Travel Pass', 'HOTEL', 'MEDIUM', 0.5),
  p('CAESARS_REWARDS', 'Caesars Rewards', 'ENTERTAINMENT', 'LOW', 0.5),
  p('MGM_REWARDS', 'MGM Rewards', 'ENTERTAINMENT', 'LOW', 0.5),
  p('AVIS_PREFERRED', 'Avis Preferred', 'CAR_RENTAL', 'LOW', 0.7),
  p('ENTERPRISE_PLUS', 'Enterprise Plus', 'CAR_RENTAL', 'LOW', 0.6),
  p('AMC_STUBS', 'AMC Stubs', 'ENTERTAINMENT', 'LOW', 1),
  p('REGAL_CROWN', 'Regal Crown Club', 'ENTERTAINMENT', 'LOW', 0.5),
  p('BPME_REWARDS', 'BPme Rewards', 'GAS', 'LOW', 1),
  p('KROGER_REWARDS', 'Kroger Rewards', 'MERCHANT', 'LOW', 1),
  p('WALGREENS_CASH', 'Walgreens myWalgreens', 'MERCHANT', 'LOW', 1),
  p('WALMART_REWARDS', 'Walmart Rewards', 'MERCHANT', 'LOW', 1),
  p('ULTA_REWARDS', 'Ulta Beauty Rewards', 'MERCHANT', 'LOW', 1),
  p('SEPHORA_BI', 'Sephora Beauty Insider', 'MERCHANT', 'LOW', 1),
  p('NORDY_CLUB', 'Nordstrom Nordy Club', 'MERCHANT', 'LOW', 1),
  p('KOHLS_REWARDS', "Kohl's Rewards", 'MERCHANT', 'LOW', 1),
  p('BESTBUY_MYBBY', 'My Best Buy', 'MERCHANT', 'LOW', 1),
  p('PANERA_MYPANERA', 'MyPanera', 'DINING', 'LOW', 1),
  p('CHIPOTLE_REWARDS', 'Chipotle Rewards', 'DINING', 'LOW', 1),
  p('DUNKIN_REWARDS', "Dunkin' Rewards", 'DINING', 'LOW', 1),
  p('IBOTTA', 'Ibotta', 'CASHBACK', 'LOW', 1),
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
