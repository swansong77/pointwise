/**
 * The Loyalty section's single level of navigation (see docs/navigation-review.md, "Loyalty"): which ?tab= values the
 * page has, where the old ones went, and the Programs & Balances type filter.
 */

export type LoyaltyTab = 'overview' | 'accounts' | 'programs' | 'credits' | 'status' | 'transfers' | 'sync' | 'award';
/** award is reached from Planning → Award Planner, at the address it always had */
export const LOYALTY_TABS: LoyaltyTab[] = ['accounts', 'overview', 'programs', 'credits', 'status', 'transfers', 'sync', 'award'];

/** Each Loyalty view's own header: no view repeats another's title, and only Programs & Balances has the type filter. */
export const LOYALTY_HEADERS: Record<LoyaltyTab, { title: string; subtitle: string }> = {
  overview: { title: 'Loyalty overview', subtitle: 'What the household’s points, credits, certificates and status are worth, what expires next, and who holds what.' },
  accounts: { title: 'Accounts', subtitle: 'Every account by category and person: status, balance, cash value and expiry, with changes to confirm.' },
  programs: { title: 'Programs & balances', subtitle: 'Every loyalty account and bank points balance in the household. Filter by type, add an account, or look a program up in the directory.' },
  credits: { title: 'Program credits', subtitle: 'TravelBank cash, Travel Funds, F&B credits and eCredits, by loyalty program and household member, apart from the points.' },
  status: { title: 'Status & memberships', subtitle: 'Airline and hotel elite tiers, and travel memberships such as Global Entry, Passport, CLEAR and Priority Pass, for the household.' },
  transfers: { title: 'Transfer bonuses', subtitle: 'Where bank points transfer, at what ratio, and the bonuses seen so far.' },
  sync: { title: 'Sync & imports', subtitle: 'How fresh each balance is and where it came from; the tracker workbook, CSV or Google Sheet import; the browser extension; and anything waiting for review.' },
  award: { title: 'Award planner', subtitle: 'Plan an award trip with the points the household already has.' },
};

/** The sections of the Overview that old /loyalty#… links point at. */
export const OVERVIEW_SECTIONS = ['valuation', 'expirations', 'by-member'];

/** Old ?tab= values (bookmarks, notifications, the old second menu) → where that view lives now. */
export const LEGACY_LOYALTY_TABS: Record<string, string> = {
  dashboard: '/loyalty?tab=overview',
  valuation: '/loyalty?tab=overview#valuation',
  expirations: '/loyalty?tab=overview#expirations',
  household: '/loyalty?tab=overview#by-member',
  miles: '/loyalty?tab=programs&type=airlines',
  points: '/loyalty?tab=programs',
  refresh: '/loyalty?tab=sync',
  imports: '/loyalty?tab=sync',
  certificates: '/certificates',
};

/** Old Loyalty pages that are now a Programs & Balances filter. */
export const LEGACY_LOYALTY_PAGES: Record<string, string> = {
  '/loyalty/hotels': '/loyalty?tab=programs&type=hotels',
  '/loyalty/bank-rewards': '/loyalty?tab=programs&type=bank',
  '/loyalty/directory': '/loyalty?tab=programs&type=directory',
};

export type ProgramType = 'all' | 'airlines' | 'hotels' | 'bank' | 'other' | 'directory';
export const PROGRAM_TYPES: Array<{ id: ProgramType; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'airlines', label: 'Airlines' },
  { id: 'hotels', label: 'Hotels' },
  { id: 'bank', label: 'Bank rewards' },
  { id: 'other', label: 'Other programs' },
  { id: 'directory', label: 'Program directory' },
];

export const programTypeOf = (raw: string | null | undefined): ProgramType => (PROGRAM_TYPES.some((p) => p.id === raw) ? (raw as ProgramType) : 'all');

/** Whether an account belongs under a Programs & Balances filter (bank points are never Airlines or Hotels). */
export function accountOfType(a: { kind: string; isBankCurrency: boolean }, t: ProgramType): boolean {
  if (t === 'airlines') return a.kind === 'AIRLINE' && !a.isBankCurrency;
  if (t === 'hotels') return a.kind === 'HOTEL' && !a.isBankCurrency;
  if (t === 'bank') return a.isBankCurrency;
  if (t === 'other') return !a.isBankCurrency && a.kind !== 'AIRLINE' && a.kind !== 'HOTEL';
  return true;
}
