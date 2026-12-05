/**
 * What a reward currency is, for grouping accounts (Loyalty Overview, Programs & Balances, search, the tracker export).
 * Pure.
 *
 * The currency registry holds two different things: banks' transferable points (Membership Rewards, Ultimate Rewards,
 * ThankYou, Capital One Miles, Bilt…) and the program currencies that co-brand cards earn (Frontier Miles, Delta
 * SkyMiles, Hilton Honors Points…). An account linked to a co-brand currency is that airline's or hotel's account, not
 * bank points, whatever its name says ("Capital One Miles" is a bank; "Frontier Miles" is an airline). A currency that
 * is neither known nor transferable is Other: nothing falls into Bank by default.
 */

export type CurrencyKind = 'BANK' | 'AIRLINE' | 'HOTEL' | 'OTHER';

/** Banks' points, by registry code (some are named "Miles"). */
const BANK_CODES = new Set(['AMEX_MR', 'CHASE_UR', 'CITI_TYP', 'C1_MILES', 'BILT_POINTS', 'BOA_POINTS', 'NFCU_POINTS', 'PENFED_POINTS', 'USB_REWARDS', 'WF_REWARDS', 'DISCOVER_CB']);
/** Program currencies co-brand cards earn, by registry code. */
const PROGRAM_CODES: Record<string, CurrencyKind> = {
  AA_MILES: 'AIRLINE',
  AEROPLAN_POINTS: 'AIRLINE',
  ATMOS_POINTS: 'AIRLINE',
  AVIOS: 'AIRLINE',
  DELTA_MILES: 'AIRLINE',
  EMIRATES_MILES: 'AIRLINE',
  FLYING_BLUE_MILES: 'AIRLINE',
  FRONTIER_MILES: 'AIRLINE',
  JETBLUE_POINTS: 'AIRLINE',
  MILES_AND_MORE: 'AIRLINE',
  SOUTHWEST_POINTS: 'AIRLINE',
  UNITED_MILES: 'AIRLINE',
  CHOICE_POINTS: 'HOTEL',
  HILTON_POINTS: 'HOTEL',
  HYATT_POINTS: 'HOTEL',
  IHG_POINTS: 'HOTEL',
  MARRIOTT_POINTS: 'HOTEL',
  WYNDHAM_POINTS: 'HOTEL',
  GM_POINTS: 'OTHER',
  BRAND_POINTS: 'OTHER',
};

const BANK_NAMES = /\b(bank|american express|amex|chase|citi|capital one|bilt|navy federal|penfed|wells fargo|discover)\b/i;
const AIRLINE_NAMES = /\b(airlines?|airways|air|aadvantage|skymiles|mileageplus|rapid rewards|trueblue|aeroplan|avios|flying blue|skywards|miles & more|frontier|spirit|atmos|lifemiles|krisflyer|asia miles|skypass)\b/i;
const HOTEL_NAMES = /\b(hotels?|resorts?|hilton|hyatt|marriott|bonvoy|ihg|choice privileges|wyndham|accor|best western|radisson|sonesta)\b/i;

/**
 * The kind of a currency: its code when known; else a bank's name, or a currency with transfer partners, is a bank; an
 * airline's or hotel's name is that; anything else is Other.
 */
export function currencyKind(c: { code: string; name: string; transferPartners?: number }): CurrencyKind {
  if (BANK_CODES.has(c.code)) return 'BANK';
  if (PROGRAM_CODES[c.code]) return PROGRAM_CODES[c.code];
  if (BANK_NAMES.test(c.name) || (c.transferPartners ?? 0) > 0) return 'BANK';
  if (AIRLINE_NAMES.test(c.name)) return 'AIRLINE';
  if (HOTEL_NAMES.test(c.name)) return 'HOTEL';
  return 'OTHER';
}
