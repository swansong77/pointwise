/**
 * PointWise navigation model (see docs/navigation-review.md and docs/information-architecture-review.md).
 *
 * The sidebar shows only the nine SECTIONS. Each section's pages appear as top tabs (and, under a tab, a second row of sub-links)
 * while you are inside that section. Routes did not move: a section is a grouping of existing addresses, so backend deep links,
 * bookmarks and notification links keep working.
 */

export interface NavItem {
  href: string;
  label: string;
  icon: string;
}

export interface NavTab {
  href: string;
  label: string;
  /** what the search bar calls this page when the short tab label is ambiguous ("Expirations" → "Offer Expirations") */
  searchLabel?: string;
  /** other path prefixes that belong to this tab (detail pages) */
  match?: string[];
  /** a "coming soon" page */
  stub?: true;
  adminOnly?: true;
  /** a second row shown while this tab is active */
  children?: NavTab[];
  testId?: string;
}

export interface NavSection {
  id: string;
  label: string;
  icon: string;
  /** the section's hub (overview dashboard) */
  href: string;
  tabs: NavTab[];
  adminOnly?: true;
}

export const SECTIONS: NavSection[] = [
  {
    id: 'home',
    label: 'Home',
    icon: '🏠',
    href: '/dashboard',
    tabs: [
      { href: '/dashboard', label: 'Today', searchLabel: 'Dashboard' },
      { href: '/action-center', label: 'Action Center' },
      { href: '/chief-of-staff', label: 'Chief of Staff' },
      { href: '/notifications', label: 'Notifications' },
    ],
  },
  {
    id: 'cards',
    label: 'Cards & Benefits',
    icon: '💳',
    href: '/cards',
    tabs: [
      { href: '/cards', label: 'Overview', searchLabel: 'Cards & Benefits' },
      { href: '/wallet', label: 'Wallet', match: ['/categories'] },
      { href: '/portfolio', label: 'Portfolio' },
      {
        href: '/benefits',
        label: 'Benefits',
        children: [
          { href: '/benefits', label: 'All benefits' },
          { href: '/benefits/audit', label: 'Audit', searchLabel: 'Benefit Audit' },
          { href: '/benefits/reconciliation', label: 'Reconcile', searchLabel: 'Benefit Reconciliation' },
        ],
      },
      {
        href: '/offers',
        label: 'Offers',
        match: ['/merchants'],
        children: [
          { href: '/offers', label: 'My offers', searchLabel: 'Offers' },
          { href: '/offers/inventory', label: 'Inventory', searchLabel: 'Offer Inventory' },
          { href: '/offers/expirations', label: 'Expirations', searchLabel: 'Expirations' },
          { href: '/offers/savings', label: 'Savings', searchLabel: 'Savings' },
          { href: '/offers/automation', label: 'Automation', searchLabel: 'Offer Automation' },
          { href: '/offers/market', label: 'Market', searchLabel: 'Offer Market' },
          { href: '/offers/intel', label: 'Intelligence', searchLabel: 'Offer Intelligence' },
          { href: '/merchants', label: 'Merchants' },
        ],
      },
      { href: '/cards/credits', label: 'Credits', searchLabel: 'Card Credits', stub: true },
      { href: '/cards/annual-fees', label: 'Annual Fees', stub: true },
      { href: '/next-card', label: 'Applications', searchLabel: 'Next Card' },
      { href: '/five24', label: '5/24' },
      { href: '/spending', label: 'Spending' },
    ],
  },
  {
    id: 'loyalty',
    label: 'Loyalty',
    icon: '✈️',
    href: '/loyalty',
    // one level only: the Loyalty page has no tab bar of its own (docs/navigation-review.md, "Loyalty")
    tabs: [
      // the accounts dashboard opens first (docs/awardwallet-parity-spec.md); the overview of values and expirations is next
      { href: '/loyalty', label: 'Accounts', searchLabel: 'Loyalty Accounts', match: ['/loyalty/accounts'] },
      { href: '/loyalty?tab=overview', label: 'Overview', searchLabel: 'Loyalty Assets' },
      // the old Hotels, Bank Rewards and Directory pages redirect here; Shopping Programs (/cashback) is its own page
      { href: '/loyalty?tab=programs', label: 'Programs & Balances', match: ['/loyalty/hotels', '/loyalty/bank-rewards', '/loyalty/directory', '/cashback'] },
      { href: '/loyalty?tab=credits', label: 'Program Credits' },
      { href: '/loyalty?tab=status', label: 'Status & Memberships', searchLabel: 'Elite Status & Memberships' },
      { href: '/loyalty?tab=transfers', label: 'Transfer Bonuses' },
      { href: '/loyalty?tab=sync', label: 'Sync & Imports', searchLabel: 'Loyalty Sync & Imports' },
    ],
  },
  {
    id: 'certificates',
    label: 'Certificates',
    icon: '🎟️',
    href: '/certificates',
    tabs: [
      { href: '/certificates', label: 'Overview', searchLabel: 'Certificates' },
      { href: '/certificates/free-nights', label: 'Free Nights' },
      { href: '/certificates/companion', label: 'Companion', searchLabel: 'Companion Certificates' },
      { href: '/certificates/upgrades', label: 'Upgrades', searchLabel: 'Upgrade Certificates' },
      { href: '/certificates/travel-credits', label: 'Travel Credits' },
      { href: '/certificates/expirations', label: 'Expirations', searchLabel: 'Certificate Deadlines' },
      { href: '/certificates/opportunities', label: 'Redemption Opportunities' },
    ],
  },
  {
    id: 'planning',
    label: 'Planning',
    icon: '🗺️',
    href: '/planning',
    tabs: [
      { href: '/planning', label: 'Overview', searchLabel: 'Planning' },
      { href: '/offers/plan', label: 'Shopping Planner', searchLabel: 'Plan a Purchase' },
      { href: '/travel', label: 'Travel Planner', searchLabel: 'Travel' },
      { href: '/travel/trips', label: 'Trips & Bookings', searchLabel: 'Trips' },
      { href: '/loyalty?tab=award', label: 'Award Planner' },
      { href: '/planning/goals', label: 'Goals', stub: true },
      { href: '/planning/opportunities', label: 'Opportunities', searchLabel: 'Opportunity Center', stub: true },
      { href: '/nearby', label: 'Nearby' },
      { href: '/calculator', label: 'Calculator' },
    ],
  },
  {
    id: 'analytics',
    label: 'Analytics',
    icon: '📈',
    href: '/analytics',
    tabs: [
      { href: '/analytics', label: 'Overview', searchLabel: 'Analytics' },
      { href: '/analytics/value-created', label: 'Value Created' },
      { href: '/analytics/household', label: 'Household', searchLabel: 'Household Performance', stub: true },
      { href: '/analytics/offers', label: 'Offers', searchLabel: 'Offer Analytics', stub: true },
      { href: '/analytics/rewards', label: 'Rewards', searchLabel: 'Rewards Analytics', stub: true },
      { href: '/analytics/spending', label: 'Spending', searchLabel: 'Spend Analysis' },
      { href: '/analytics/forecasting', label: 'Forecasting', stub: true },
    ],
  },
  {
    id: 'copilot',
    label: 'AI Copilot',
    icon: '🧭',
    href: '/copilot',
    tabs: [
      { href: '/copilot', label: 'Copilot' },
      { href: '/assistant', label: 'AI Chat', searchLabel: 'Assistant' },
      { href: '/copilot/recommendations', label: 'Recommendations', stub: true },
      { href: '/copilot/reports', label: 'Reports', searchLabel: 'AI Reports', stub: true },
      { href: '/copilot/agents', label: 'Agent Center', stub: true },
      { href: '/search', label: 'Search History' },
    ],
  },
  {
    id: 'household',
    label: 'Household',
    icon: '👪',
    href: '/household',
    tabs: [
      { href: '/household', label: 'Members', searchLabel: 'Household' },
      { href: '/offers/household', label: 'Shared Offers', searchLabel: 'Household Offers' },
      { href: '/household/dashboard', label: 'Family Dashboard', stub: true },
      { href: '/household/permissions', label: 'Permissions', searchLabel: 'Household Permissions', stub: true },
    ],
  },
  {
    id: 'settings',
    label: 'Settings',
    icon: '⚙️',
    href: '/settings',
    tabs: [
      { href: '/settings', label: 'Settings' },
      { href: '/import', label: 'Import' },
      { href: '/settings/integrations', label: 'Integrations' },
      { href: '/offers/automation?tab=sync', label: 'Sync Status' },
      { href: '/brands', label: 'Brand Logos' },
      { href: '/admin', label: 'Admin', adminOnly: true },
      { href: '/admin/ai', label: 'AI & MCP', adminOnly: true },
      { href: '/admin/catalog', label: 'Card Data', adminOnly: true },
      { href: '/admin/cashback', label: 'Cash-back Admin', searchLabel: 'Cash-back sites admin', adminOnly: true },
      { href: '/admin/ops', label: 'System Health', searchLabel: 'Operations', adminOnly: true },
      { href: '/admin/backup', label: 'Backup', searchLabel: 'Backup & Migration', adminOnly: true },
    ],
  },
];

/**
 * Search-only names for pages that are now a filter or a part of another page, so "hotels" or "refresh health" still
 * finds them. They are not tabs.
 */
export const SEARCH_ALIASES: Array<NavItem & { section: string }> = [
  { href: '/loyalty?tab=programs&type=airlines', label: 'Airline Miles', icon: '✈️', section: 'loyalty' },
  { href: '/loyalty?tab=programs&type=hotels', label: 'Hotel Programs', icon: '✈️', section: 'loyalty' },
  { href: '/loyalty?tab=programs&type=bank', label: 'Bank Rewards', icon: '✈️', section: 'loyalty' },
  { href: '/loyalty?tab=programs&type=directory', label: 'Program Directory', icon: '✈️', section: 'loyalty' },
  { href: '/cashback', label: 'Shopping Programs (cash-back sites)', icon: '✈️', section: 'loyalty' },
  { href: '/loyalty?tab=overview#valuation', label: 'Asset Valuation', icon: '✈️', section: 'loyalty' },
  { href: '/loyalty?tab=overview#expirations', label: 'Points Expirations', icon: '✈️', section: 'loyalty' },
  { href: '/loyalty?tab=overview#by-member', label: 'Household Points', icon: '✈️', section: 'loyalty' },
];

/** The phone's bottom bar; "More" opens the full section list. */
export const BOTTOM_NAV: NavItem[] = [
  { href: '/dashboard', label: 'Home', icon: '🏠' },
  { href: '#search', label: 'Search', icon: '🔍' },
  { href: '/action-center', label: 'Actions', icon: '⚡' },
  { href: '/copilot', label: 'Copilot', icon: '🧭' },
];

const pathOf = (href: string) => href.split(/[?#]/)[0];
const tabParam = (href: string) => new URLSearchParams(href.split('?')[1]?.split('#')[0] ?? '').get('tab');
const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);

export function visibleSections(isAdmin: boolean): NavSection[] {
  return SECTIONS.filter((s) => isAdmin || !s.adminOnly).map((s) => ({ ...s, tabs: visibleTabs(s.tabs, isAdmin) }));
}

function visibleTabs(tabs: NavTab[], isAdmin: boolean): NavTab[] {
  return tabs.filter((t) => isAdmin || !t.adminOnly).map((t) => (t.children ? { ...t, children: visibleTabs(t.children, isAdmin) } : t));
}

/**
 * How well a tab matches the current address: longer path wins; a matching ?tab= beats none; a different ?tab= never
 * matches the tab's own address. Its `match` prefixes are other pages, so they match whatever their ?tab= is.
 */
function score(t: NavTab, path: string, tab: string | null): number {
  const want = tabParam(t.href);
  const own = under(path, pathOf(t.href)) && (!want || want === tab) ? pathOf(t.href).length * 2 + (want ? 1 : 0) : -1;
  const other = Math.max(-1, ...(t.match ?? []).map((p) => (under(path, p) && path !== pathOf(t.href) ? p.length * 2 : -1)));
  return Math.max(own, other);
}

export interface Located {
  section: NavSection;
  tab: NavTab | null;
  child: NavTab | null;
}

/** Which section, tab and sub-link the address belongs to. Admin pages belong to Settings. */
export function locate(pathname: string, search = '', isAdmin = true): Located | null {
  const tab = new URLSearchParams(search).get('tab');
  let best: { s: number; section: NavSection; tab: NavTab; child: NavTab | null } | null = null;
  for (const section of visibleSections(isAdmin)) {
    for (const t of section.tabs) {
      const own = score(t, pathname, tab);
      const kids = (t.children ?? []).map((c) => ({ c, s: score(c, pathname, tab) })).filter((x) => x.s >= 0).sort((a, b) => b.s - a.s);
      const s = Math.max(own, kids[0]?.s ?? -1);
      if (s >= 0 && (!best || s > best.s)) best = { s, section, tab: t, child: kids[0]?.c ?? null };
    }
  }
  if (best) return { section: best.section, tab: best.tab, child: best.child };
  if (under(pathname, '/admin')) {
    const section = visibleSections(isAdmin).find((s) => s.id === 'settings');
    return section ? { section, tab: null, child: null } : null;
  }
  return null;
}

/** Every page as a search entry, labelled unambiguously. */
export function allPages(isAdmin: boolean): NavItem[] {
  const out: NavItem[] = [];
  const seen = new Set<string>();
  const add = (t: NavTab, icon: string) => {
    if (seen.has(t.href)) return;
    seen.add(t.href);
    out.push({ href: t.href, label: t.searchLabel ?? t.label, icon });
  };
  for (const s of visibleSections(isAdmin)) {
    for (const t of s.tabs) {
      add(t, s.icon);
      t.children?.forEach((c) => add(c, s.icon));
    }
  }
  for (const a of SEARCH_ALIASES) {
    if (seen.has(a.href)) continue;
    seen.add(a.href);
    out.push({ href: a.href, label: a.label, icon: a.icon });
  }
  return out;
}

/** The section a search result's page lives in, for the badge next to it. */
export function sectionLabel(href: string): string | undefined {
  const [p, q] = href.split('#')[0].split('?');
  return locate(p, q ?? '')?.section.label;
}

/** Compatibility: every page a member can open, and the admin-only pages, as flat lists (search and tests use them). */
export const NAV: NavItem[] = allPages(false);
export const ADMIN_NAV: NavItem[] = allPages(true).filter((p) => !NAV.some((n) => n.href === p.href));

/** What a household member's own sign-in sees. The household overview is added only when the owner shares it. */
export const MEMBER_NAV: NavItem[] = [
  { href: '/my', label: 'My view', icon: '🏠' },
  { href: '/my/briefings', label: 'Briefings', icon: '🗞️' },
  { href: '/my/notifications', label: 'Notifications', icon: '🔔' },
  { href: '/my/mail', label: 'Mail & alerts', icon: '📬' },
  { href: '/my/settings', label: 'Settings', icon: '⚙️' },
];
export const MEMBER_HOUSEHOLD_NAV: NavItem = { href: '/my/household', label: 'Household', icon: '👪' };
