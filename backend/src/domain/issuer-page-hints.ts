/**
 * What each bank's credits and offers pages call things, for the page parsers (benefit-tracker.ts, offer-page.ts).
 * Every bank also gets the generic words; these only add to them. Only American Express was checked against a real
 * page (a member's capture, Dec 2026); the others follow how each bank describes the feature publicly and stay
 * unverified until a member captures them.
 */

export interface PageHints {
  /** section headers on the page (matched at the start of a short line, an optional "(N)" after) */
  headers: string[];
  /** headers or buttons meaning the offer is already on the card */
  added: string[];
  /** headers meaning the offers are available to add */
  available: string[];
  /** button or badge words that are never a merchant or a credit's name */
  noise: string[];
}

const GENERIC: PageHints = {
  headers: ['credits', 'benefits', 'card benefits', 'your benefits', 'credit progress', 'track progress', 'offers', 'all offers', 'your offers', 'my offers', 'deals', 'cash back deals', 'in progress', 'completed', 'expired', 'expiring soon', 'new offers', 'available offers', 'available', 'recommended offers', 'recommended for you', 'offers for you', 'added offers', 'activated', 'enrolled', 'used', 'redeemed'],
  added: ['added to card', 'added', 'enrolled', 'activated', 'saved', 'selected', 'your offers', 'my offers', 'added offers', 'activated offers'],
  available: ['recommended offers', 'recommended for you', 'offers for you', 'available offers', 'available', 'all offers', 'new offers', 'new', 'more offers', 'explore offers'],
  noise: ['view all', 'view details', 'view more', 'see all', 'see details', 'see terms', 'details', 'terms', 'terms apply', 'terms and conditions', 'learn more', 'explore now', 'apply now', 'show more', 'show less', 'load more', 'close', 'menu', 'new', 'limited time', 'online', 'online only', 'in store', 'in-store', 'add to card', 'add offer', 'add', 'activate', 'enroll', 'enroll now', 'remove', 'share', 'filter', 'sort', 'sort by', 'search', 'back', 'next', 'previous', 'more', 'expand', 'collapse', 'track progress', 'how it works', 'expiring soon', 'ending soon', 'featured', 'trending', 'popular'],
};

/** Per bank, by issuer code (issuer-catalog.ts). */
const BY_ISSUER: Record<string, Partial<PageHints>> = {
  AMEX: {
    headers: ['spend progress', 'credit earned', 'completed benefits', 'added to card', 'recommended offers', 'amex offers', 'saved from offers', 'benefits', 'track progress', 'all benefits'],
    added: ['added to card'],
    available: ['recommended offers', 'amex offers'],
    noise: ['save to card', 'enroll in benefit', 'see more benefits', 'view benefit'],
  },
  CHASE: { headers: ['chase offers', 'all offers', 'added offers', 'new offers', 'card benefits'], added: ['added', 'added offers', 'activated'], available: ['all offers', 'new offers', 'chase offers'], noise: ['+', 'add offer', 'shop now'] },
  CAPITAL_ONE: { headers: ['capital one offers', 'credits', 'travel credit', 'benefits'], added: ['activated', 'added'], available: ['all offers', 'featured offers', 'capital one offers'], noise: ['shop now', 'view offer', 'get offer'] },
  CITI: { headers: ['citi merchant offers', 'merchant offers', 'enrolled offers', 'available offers', 'card benefits'], added: ['enrolled', 'enrolled offers'], available: ['available offers', 'merchant offers', 'citi merchant offers'], noise: ['enroll', 'enroll in offer'] },
  BOA: { headers: ['bankamerideals', 'selected deals', 'available deals', 'my deals'], added: ['selected', 'selected deals', 'my deals'], available: ['available deals', 'new deals', 'bankamerideals'], noise: ['select', 'select deal'] },
  WELLS_FARGO: { headers: ['my wells fargo deals', 'activated deals', 'available deals', 'wells fargo deals'], added: ['activated', 'activated deals'], available: ['available deals', 'new deals', 'my wells fargo deals'], noise: ['activate deal', 'activate offer'] },
  US_BANK: { headers: ['cash back deals', 'activated deals', 'available deals', 'real-time rewards'], added: ['activated', 'activated deals'], available: ['available deals', 'cash back deals'], noise: ['activate deal'] },
  BARCLAYS: { headers: ['barclays offers', 'card benefits', 'offers'], added: ['activated', 'added'], available: ['available offers'], noise: ['activate'] },
  PENFED: { headers: ['penfed offers', 'cash back offers', 'card benefits'], added: ['activated'], available: ['available offers'], noise: ['activate'] },
};

/** The generic words plus the bank's own. */
export function pageHintsFor(issuerCode?: string | null): PageHints {
  const extra = issuerCode ? BY_ISSUER[issuerCode.toUpperCase()] : undefined;
  if (!extra) return GENERIC;
  const join = (k: keyof PageHints) => [...new Set([...GENERIC[k], ...(extra[k] ?? [])])];
  return { headers: join('headers'), added: join('added'), available: join('available'), noise: join('noise') };
}

export const HINTED_ISSUERS = Object.keys(BY_ISSUER);
