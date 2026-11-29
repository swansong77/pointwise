/**
 * Pages the navigation promises but PointWise does not have yet. Each one says what it will do and links to the existing pages
 * that already cover part of it, so a "coming soon" page is never a dead end.
 */
export interface StubInfo {
  title: string;
  description: string;
  related: Array<{ href: string; label: string }>;
}

export const STUBS: Record<string, StubInfo> = {
  '/cards/credits': {
    title: 'Card credits',
    description: 'Every statement credit on every card (dining, travel, streaming, airline fee), how much is left this period and when it resets.',
    related: [{ href: '/benefits', label: 'Benefits' }, { href: '/benefits/reconciliation', label: 'Reconcile credits' }],
  },
  '/cards/annual-fees': {
    title: 'Annual fees',
    description: 'Upcoming annual fees, what each card returned last year, and a keep / downgrade / cancel recommendation before each renewal.',
    related: [{ href: '/chief-of-staff#fees', label: 'Chief of Staff fee review' }, { href: '/portfolio', label: 'Portfolio' }],
  },
  '/loyalty/hotels': {
    title: 'Hotel programs',
    description: 'Hotel points, elite nights and free-night certificates by program, in one view.',
    related: [{ href: '/loyalty?tab=points', label: 'Points balances' }, { href: '/certificates', label: 'Certificates' }],
  },
  '/loyalty/bank-rewards': {
    title: 'Bank rewards',
    description: 'Transferable bank currencies (Ultimate Rewards, Membership Rewards, ThankYou, Capital One, Bilt) with balances and transfer partners.',
    related: [{ href: '/loyalty?tab=points', label: 'Points balances' }, { href: '/loyalty?tab=transfers', label: 'Transfer bonuses' }],
  },
  '/loyalty/directory': {
    title: 'Program directory',
    description: 'Every loyalty program PointWise knows: expiry policy, point value and how to earn and burn.',
    related: [{ href: '/loyalty', label: 'Loyalty overview' }],
  },
  '/certificates/free-nights': {
    title: 'Free night certificates',
    description: 'Hotel free-night awards with their point caps, expiry dates and where they are worth the most.',
    related: [{ href: '/loyalty?tab=certificates', label: 'All certificates' }],
  },
  '/certificates/companion': {
    title: 'Companion certificates',
    description: 'Airline companion fares, their rules and the routes where they save the most.',
    related: [{ href: '/loyalty?tab=certificates', label: 'All certificates' }],
  },
  '/certificates/upgrades': {
    title: 'Upgrade certificates',
    description: 'Upgrade awards, eligible fares and expiry dates.',
    related: [{ href: '/loyalty?tab=certificates', label: 'All certificates' }],
  },
  '/certificates/travel-credits': {
    title: 'Travel credits',
    description: 'Airline vouchers, future-flight credits and travel-portal credits with their expiry dates.',
    related: [{ href: '/benefits', label: 'Benefits' }],
  },
  '/certificates/expirations': {
    title: 'Certificate deadlines',
    description: 'Every certificate and credit by expiry date, with reminders.',
    related: [{ href: '/loyalty?tab=expirations', label: 'Points expirations' }, { href: '/action-center', label: 'Action Center' }],
  },
  '/certificates/opportunities': {
    title: 'Redemption opportunities',
    description: 'Where each certificate is worth the most right now.',
    related: [{ href: '/loyalty?tab=certificates', label: 'Certificate opportunities' }],
  },
  '/planning/goals': {
    title: 'Goals',
    description: 'Points and savings goals for trips and purchases, with progress.',
    related: [{ href: '/copilot#goals', label: 'Copilot goals' }],
  },
  '/planning/opportunities': {
    title: 'Opportunity center',
    description: 'Shopping, travel and card opportunities ranked by value.',
    related: [{ href: '/offers/intel', label: 'Offer intelligence' }, { href: '/action-center', label: 'Action Center' }],
  },
  '/analytics/value-created': {
    title: 'Value created',
    description: 'A single score for the value PointWise has helped you capture: offers, credits, points and avoided fees.',
    related: [{ href: '/offers/savings', label: 'Savings' }],
  },
  '/analytics/household': {
    title: 'Household performance',
    description: 'Value captured and missed by each household member.',
    related: [{ href: '/offers/household', label: 'Household offers' }, { href: '/loyalty?tab=household', label: 'Household points' }],
  },
  '/analytics/offers': {
    title: 'Offer analytics',
    description: 'Offers added, used and missed, by card, merchant and month.',
    related: [{ href: '/offers/savings', label: 'Savings' }, { href: '/offers/market', label: 'Offer market' }],
  },
  '/analytics/rewards': {
    title: 'Rewards analytics',
    description: 'Points earned and redeemed over time, and the cents-per-point you achieved.',
    related: [{ href: '/loyalty?tab=valuation', label: 'Asset valuation' }],
  },
  '/analytics/spending': {
    title: 'Spending analytics',
    description: 'Spending by category and card, and the rewards you left on the table.',
    related: [{ href: '/spending', label: 'Spending' }],
  },
  '/analytics/forecasting': {
    title: 'Forecasting',
    description: 'Expected points, credits and fees over the next twelve months.',
    related: [{ href: '/loyalty?tab=expirations', label: 'Expiration forecast' }],
  },
  '/copilot/recommendations': {
    title: 'Recommendations',
    description: 'Everything the Copilot recommends, with the reasoning and what it is worth.',
    related: [{ href: '/action-center', label: 'Action Center' }, { href: '/copilot', label: 'Copilot' }],
  },
  '/copilot/reports': {
    title: 'AI reports',
    description: 'Weekly and monthly written reports on your rewards.',
    related: [{ href: '/copilot#briefings', label: 'Briefings' }, { href: '/chief-of-staff#board', label: 'Board report' }],
  },
  '/copilot/agents': {
    title: 'Agent center',
    description: 'The background agents watching your offers, points and certificates, and what each one found.',
    related: [{ href: '/offers/automation', label: 'Offer automation' }, { href: '/loyalty?tab=refresh', label: 'Refresh health' }],
  },
  '/household/dashboard': {
    title: 'Family dashboard',
    description: 'The whole household at a glance: cards, points, certificates and what each person should do next.',
    related: [{ href: '/chief-of-staff#household', label: 'Chief of Staff household' }, { href: '/loyalty?tab=household', label: 'Household points' }],
  },
  '/household/permissions': {
    title: 'Household permissions',
    description: 'What each member can see and do.',
    related: [{ href: '/household', label: 'Members' }],
  },
  '/settings/integrations': {
    title: 'Integrations',
    description: 'Connected data sources, imports and their sync state.',
    related: [{ href: '/import', label: 'Import' }, { href: '/offers/automation?tab=sync', label: 'Sync status' }, { href: '/settings', label: 'Settings' }],
  },
};
