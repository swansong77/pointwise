/**
 * Data, not code: issuers (providers), the benefits each card product gives, and earn rates for "best card".
 * Values are planning data written from public card pages as of 2025–2026 and change often: every definition is
 * `verified: false` with a source note until someone checks it against the issuer's current terms.
 */
import { catalogOf, ProviderInfo, Schedule } from './types';

export const PROVIDERS: ProviderInfo[] = [
  { code: 'AMEX', name: 'American Express', kind: 'ISSUER', frequency: 'MEDIUM' },
  { code: 'CHASE', name: 'Chase', kind: 'ISSUER', frequency: 'MEDIUM' },
  { code: 'CITI', name: 'Citi', kind: 'ISSUER', frequency: 'MEDIUM' },
  { code: 'CAPITAL_ONE', name: 'Capital One', kind: 'ISSUER', frequency: 'MEDIUM' },
  { code: 'BOA', name: 'Bank of America', kind: 'ISSUER', frequency: 'MEDIUM' },
  { code: 'WELLS_FARGO', name: 'Wells Fargo', kind: 'ISSUER', frequency: 'MEDIUM' },
  // the fictional fixture issuer (mock-site), for demos and tests
  { code: 'MOCK_ISSUER_API', name: 'Mock Bank (demo)', kind: 'ISSUER', frequency: 'MEDIUM' },
  { code: 'MOCK_ISSUER_WEB', name: 'Mock Bank (demo)', kind: 'ISSUER', frequency: 'MEDIUM' },
];
export const BENEFIT_CATALOG = catalogOf(PROVIDERS);

export interface DefinitionSeed {
  code: string;
  issuer: string;
  product: string;
  name: string;
  category: string;
  valueCents: number;
  schedule: Schedule;
  overrides?: Record<string, number>;
  enrollmentRequired?: boolean;
  terms?: string;
  merchants: string[];
}

const SRC = 'Issuer card page as summarized in 2025–2026; not verified against current terms';
const d = (code: string, issuer: string, product: string, name: string, category: string, valueCents: number, schedule: Schedule, merchants: string[], extra: Partial<DefinitionSeed> = {}): DefinitionSeed => ({ code, issuer, product, name, category, valueCents, schedule, merchants, ...extra });

export const DEFINITIONS: DefinitionSeed[] = [
  // American Express
  d('AMEX_PLAT_UBER', 'AMEX', 'AMEX_PLATINUM', 'Uber Cash', 'rideshare', 1500, 'MONTHLY', ['uber', 'uber eats'], { overrides: { '12': 3500 }, enrollmentRequired: true, terms: 'Add the card to the Uber app.' }),
  d('AMEX_PLAT_RESY', 'AMEX', 'AMEX_PLATINUM', 'Resy dining credit', 'dining', 10000, 'QUARTERLY', ['resy'], { enrollmentRequired: true }),
  d('AMEX_PLAT_WALMART', 'AMEX', 'AMEX_PLATINUM', 'Walmart+ membership credit', 'subscription', 1295, 'MONTHLY', ['walmart+', 'walmart plus']),
  d('AMEX_PLAT_DIGITAL', 'AMEX', 'AMEX_PLATINUM', 'Digital Entertainment credit', 'streaming', 2500, 'MONTHLY', ['disney+', 'hulu', 'espn+', 'peacock', 'youtube', 'paramount+', 'the new york times', 'wall street journal'], { enrollmentRequired: true }),
  d('AMEX_PLAT_AIRLINE', 'AMEX', 'AMEX_PLATINUM', 'Airline fee credit', 'airline', 20000, 'ANNUAL', ['airline fee', 'baggage', 'seat fee'], { enrollmentRequired: true, terms: 'Select one qualifying airline.' }),
  d('AMEX_GOLD_UBER', 'AMEX', 'AMEX_GOLD', 'Uber Cash', 'rideshare', 1000, 'MONTHLY', ['uber', 'uber eats'], { enrollmentRequired: true }),
  d('AMEX_GOLD_RESY', 'AMEX', 'AMEX_GOLD', 'Resy dining credit', 'dining', 5000, 'SEMIANNUAL', ['resy'], { enrollmentRequired: true }),
  d('AMEX_GOLD_DINING', 'AMEX', 'AMEX_GOLD', 'Dining credit', 'dining', 1000, 'MONTHLY', ['grubhub', 'the cheesecake factory', 'goldbelly', 'wine.com', 'five guys'], { enrollmentRequired: true }),
  // Chase
  d('CSR_DINING', 'CHASE', 'CHASE_SAPPHIRE_RESERVE', 'Sapphire Reserve Exclusive Tables dining credit', 'dining', 15000, 'SEMIANNUAL', ['opentable', 'sapphire reserve exclusive tables']),
  d('CSR_EDIT', 'CHASE', 'CHASE_SAPPHIRE_RESERVE', 'The Edit hotel credit', 'hotel', 25000, 'SEMIANNUAL', ['the edit', 'chase travel hotel']),
  d('CSR_DOORDASH', 'CHASE', 'CHASE_SAPPHIRE_RESERVE', 'DoorDash promos', 'delivery', 2500, 'MONTHLY', ['doordash'], { enrollmentRequired: true, terms: 'Activate DashPass with the card.' }),
  d('CSR_LYFT', 'CHASE', 'CHASE_SAPPHIRE_RESERVE', 'Lyft credit', 'rideshare', 1000, 'MONTHLY', ['lyft'], { enrollmentRequired: true }),
  // Citi
  d('CITI_SE_SPLURGE', 'CITI', 'CITI_STRATA_ELITE', 'Splurge credit', 'shopping', 20000, 'ANNUAL', ['1stdibs', 'american airlines', 'best buy', 'future personal training', 'live nation'], { enrollmentRequired: true }),
  d('CITI_SE_HOTEL', 'CITI', 'CITI_STRATA_ELITE', 'Hotel credit', 'hotel', 30000, 'ANNUAL', ['citi travel hotel']),
  // Capital One
  d('VX_TRAVEL', 'CAPITAL_ONE', 'CAPITAL_ONE_VENTURE_X', 'Travel credit', 'travel', 30000, 'CARDMEMBER_YEAR', ['capital one travel']),
  // Hotel cards (issued by American Express)
  d('ASPIRE_RESORT', 'AMEX', 'HILTON_ASPIRE', 'Hilton resort credit', 'hotel', 20000, 'SEMIANNUAL', ['hilton resort', 'waldorf astoria', 'conrad']),
  d('ASPIRE_AIRLINE', 'AMEX', 'HILTON_ASPIRE', 'Airline credit', 'airline', 5000, 'QUARTERLY', ['airline', 'delta', 'united', 'american airlines']),
  d('BRILLIANT_DINING', 'AMEX', 'MARRIOTT_BRILLIANT', 'Dining credit', 'dining', 2500, 'MONTHLY', ['restaurant', 'dining']),
  // the fictional fixture card
  d('MOCK_GOLD_RIDES', 'MOCK_ISSUER_API', 'MOCK_GOLD', 'Ride credit', 'rideshare', 1500, 'MONTHLY', ['mockride'], { enrollmentRequired: true }),
  d('MOCK_GOLD_DINING', 'MOCK_ISSUER_API', 'MOCK_GOLD', 'Dining credit', 'dining', 5000, 'SEMIANNUAL', ['mockdine']),
].map((x) => ({ ...x, terms: x.terms ?? undefined }));

export const DEFINITION_SOURCE = SRC;

/** Earn rates for "best card": multiplier by category, and a planning value per point in cents. */
export const EARN: Record<string, { cpp: number; rates: Record<string, number> }> = {
  AMEX_PLATINUM: { cpp: 1.5, rates: { airline: 5, hotel: 5, other: 1 } },
  AMEX_GOLD: { cpp: 1.5, rates: { dining: 4, groceries: 4, airline: 3, other: 1 } },
  CHASE_SAPPHIRE_RESERVE: { cpp: 1.5, rates: { dining: 3, travel: 3, hotel: 8, airline: 4, other: 1 } },
  CITI_STRATA_ELITE: { cpp: 1.5, rates: { hotel: 12, airline: 6, dining: 3, other: 1.5 } },
  CAPITAL_ONE_VENTURE_X: { cpp: 1.5, rates: { travel: 2, hotel: 10, other: 2 } },
  HILTON_ASPIRE: { cpp: 0.5, rates: { hotel: 14, airline: 7, dining: 7, other: 3 } },
  MARRIOTT_BRILLIANT: { cpp: 0.8, rates: { hotel: 6, dining: 3, airline: 3, other: 2 } },
  MOCK_GOLD: { cpp: 1, rates: { dining: 3, rideshare: 2, other: 1 } },
};

/** Which programs each issuer's offers come from. */
export const OFFER_PROGRAM_OF: Record<string, string> = { AMEX: 'AMEX_OFFERS', CHASE: 'CHASE_OFFERS', CITI: 'CITI_MERCHANT_OFFERS', BOA: 'BANKAMERIDEALS', CAPITAL_ONE: 'CAPITAL_ONE_OFFERS', WELLS_FARGO: 'WELLS_FARGO_DEALS', MOCK_ISSUER_API: 'OTHER', MOCK_ISSUER_WEB: 'OTHER' };
