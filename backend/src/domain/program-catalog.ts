/**
 * The loyalty program catalog: every program PointWise knows, in one list, for the browser extension and the
 * extension endpoints (GET /loyalty/ingest/context, POST /loyalty/ingest/snapshot). Pure.
 *
 * Merged, by code and alias, from:
 *  1. the parsing rules (loyalty-email.ts PROGRAM_RULES): tuned page and e-mail reading, tiers, Refresh settings;
 *  2. the LoyaltySync recipes (program-sites.generated.ts): each program's own sites and account page, and whether
 *     its terms forbid automated access;
 *  3. the registry (seed/loyalty-registry.ts): programs with their kind, and bank reward currencies;
 *  4. EXTRA_PROGRAMS below: programs members hold that none of those list yet.
 *
 * The same program often has two codes: the registry's program (HH_HONORS) and the reward currency a co-brand card
 * earns (HILTON_POINTS), or the registry's and a recipe's (HERTZ_GOLD, HERTZ). ALIASES ties them, so an account linked
 * to either is the same program to the extension.
 *
 * A domain belongs to one program only (the first that claims it, tuned rules first), so a page is never two programs.
 * Programs without tuned rules are read by a generic rule (genericRule): a balance next to "points" or "miles" and
 * the program's tiers, which the extension shows for review before anything is saved.
 */
import { PROGRAM_RULES, type ProgramRule } from './loyalty-email';
import { currencyKind } from './currency-kind';
import { RECIPE_SITES } from './program-sites.generated';
import { REGISTRY_CURRENCIES, REGISTRY_PROGRAMS } from '../seed/loyalty-registry';

export type CatalogCategory = 'AIRLINE' | 'HOTEL' | 'BANK' | 'OTHER';

export interface RecipeSite {
  code: string;
  name: string;
  hosts: string[];
  accountUrl: string | null;
  prohibited: boolean;
  /** how the program may be read (ADR-031): manual = the terms forbid automated access; extension and agent may be opened on the member's click */
  method: 'agent' | 'extension' | 'manual';
}

export interface CatalogProgram {
  code: string;
  name: string;
  category: CatalogCategory;
  unit: 'miles' | 'points';
  /** the program's own sites (and their subdomains) */
  domains: string[];
  /** the other codes of the same program (a co-brand currency, a recipe's code) */
  aliases: string[];
  /** the extension's Refresh: the account page, and whether it may be opened and read on the member's click */
  refresh?: { url: string; auto: boolean; note?: string };
  /** true when tuned parsing rules exist; false = the generic rule, and the extension asks for review */
  tuned: boolean;
  /** status tiers, longest first */
  tiers: string[];
}

/** Other codes of the same program: registry or recipe code → the catalog code. */
export const ALIASES: Record<string, string> = {
  // co-brand reward currencies (RewardCurrency) → the program
  AA_MILES: 'AA_AADVANTAGE',
  AEROPLAN_POINTS: 'AC_AEROPLAN',
  ATMOS_POINTS: 'AS_MILEAGEPLAN',
  AVIOS: 'BA_AVIOS',
  CHOICE_POINTS: 'CHOICE_PRIV',
  DELTA_MILES: 'DL_SKYMILES',
  EMIRATES_MILES: 'EK_SKYWARDS',
  FLYING_BLUE_MILES: 'AF_FLYINGBLUE',
  FRONTIER_MILES: 'F9_FRONTIER',
  HILTON_POINTS: 'HH_HONORS',
  HYATT_POINTS: 'WOH_HYATT',
  IHG_POINTS: 'IHG_ONE',
  JETBLUE_POINTS: 'B6_TRUEBLUE',
  MARRIOTT_POINTS: 'MAR_BONVOY',
  MILES_AND_MORE: 'LH_MILESMORE',
  SOUTHWEST_POINTS: 'WN_RAPIDREWARDS',
  UNITED_MILES: 'UA_MILEAGEPLUS',
  WYNDHAM_POINTS: 'WYN_REWARDS',
  // registry program → recipe code
  HERTZ_GOLD: 'HERTZ',
  NATIONAL_EC: 'NATIONAL',
  SBUX_REWARDS: 'STARBUCKS',
  SHELL_FUEL: 'FUEL_REWARDS',
};

/** Programs members hold that neither the rules, the recipes nor the registry list yet. */
const EXTRA_PROGRAMS: Array<Omit<CatalogProgram, 'aliases' | 'tuned'>> = [
  { code: 'KE_SKYPASS', name: 'Korean Air SKYPASS', category: 'AIRLINE', unit: 'miles', domains: ['koreanair.com'], tiers: ['Million Miler', 'Morning Calm Premium', 'Morning Calm'] },
  { code: 'IB_CLUB', name: 'Iberia Club', category: 'AIRLINE', unit: 'points', domains: ['iberia.com'], tiers: ['Infinita Prime', 'Infinita', 'Platino', 'Oro', 'Plata', 'Clásica'] },
  { code: 'NFCU_POINTS', name: 'Navy Federal Rewards', category: 'BANK', unit: 'points', domains: ['navyfederal.org'], tiers: [] },
  { code: 'DISCOVER_CB', name: 'Discover Cashback Bonus', category: 'BANK', unit: 'points', domains: ['discover.com'], tiers: [] },
  { code: 'SAMSUNG_REWARDS', name: 'Samsung Rewards', category: 'OTHER', unit: 'points', domains: ['samsung.com'], tiers: [] },
];

/** Registry kinds that are not airline or hotel are Other; the generic "(other)" placeholders have no site. */
const kindCategory = (kind: string): CatalogCategory => (kind === 'AIRLINE' ? 'AIRLINE' : kind === 'HOTEL' ? 'HOTEL' : 'OTHER');
const unitOf = (name: string, category: CatalogCategory): 'miles' | 'points' => (/\bmiles?\b|skypass|krisflyer|skymiles|mileage/i.test(name) ? 'miles' : category === 'AIRLINE' && !/points|avios|club|rewards|privilege|guest|spirit/i.test(name) ? 'miles' : 'points');
const norm = (d: string) => d.toLowerCase().replace(/^www\./, '');

/** Programs whose name says nothing about their category. */
const CATEGORY_FIX: Record<string, CatalogCategory> = { NH_ANA: 'AIRLINE', CX_ASIAMILES: 'AIRLINE', TK_MILESSMILES: 'AIRLINE', LH_MILESMORE: 'AIRLINE', CAPONE_SHOPPING: 'OTHER', PENFED_POINTS: 'BANK' };
const registryCodes = new Set(REGISTRY_PROGRAMS.map((r) => ALIASES[r.code] ?? r.code));

function build(): CatalogProgram[] {
  const out = new Map<string, CatalogProgram>();
  const owner = new Map<string, string>(); // domain → program code
  const claim = (p: CatalogProgram, domains: string[]) => {
    for (const d of domains.map(norm)) {
      const o = owner.get(d);
      if (o && o !== p.code) continue;
      owner.set(d, p.code);
      if (!p.domains.includes(d)) p.domains.push(d);
    }
  };
  const canonical = (code: string) => ALIASES[code] ?? code;

  // 1. tuned rules
  for (const r of PROGRAM_RULES) {
    const p: CatalogProgram = { code: r.programCode, name: r.name, category: 'OTHER', unit: r.unit, domains: [], aliases: [], refresh: r.refresh, tuned: true, tiers: r.tiers };
    out.set(p.code, p);
    claim(p, r.domains);
  }
  // 2. recipes: sites, account page, terms
  for (const s of RECIPE_SITES) {
    const code = canonical(s.code);
    let p = out.get(code);
    if (!p) {
      p = { code, name: s.name, category: 'OTHER', unit: 'points', domains: [], aliases: [], tuned: false, tiers: [] };
      out.set(code, p);
    }
    claim(p, s.hosts);
    if (!p.refresh && s.accountUrl) p.refresh = s.prohibited || s.method === 'manual' ? { url: s.accountUrl, auto: false, note: `${p.name}'s terms forbid automated access. Open the page yourself and capture it.` } : { url: s.accountUrl, auto: true };
  }
  // 3. registry programs (kind) and bank currencies
  for (const r of REGISTRY_PROGRAMS) {
    const p = out.get(canonical(r.code));
    if (p) p.category = kindCategory(r.kind);
  }
  for (const c of REGISTRY_CURRENCIES) {
    const p = out.get(canonical(c.code));
    if (p) p.category = currencyKind({ code: c.code, name: c.name }) === 'BANK' ? 'BANK' : p.category;
  }
  // 4. programs no other source lists
  for (const e of EXTRA_PROGRAMS) {
    if (out.has(e.code)) continue;
    const p: CatalogProgram = { ...e, domains: [], aliases: [], tuned: false };
    out.set(p.code, p);
    claim(p, e.domains);
  }
  // categories the registry does not give: airline and hotel names (currency-kind.ts); Bank only for a bank currency
  // code, never from a name ("Capital One Shopping" is a shopping portal)
  for (const p of out.values()) {
    if (CATEGORY_FIX[p.code]) p.category = CATEGORY_FIX[p.code];
    else if (p.category === 'OTHER' && !registryCodes.has(p.code)) {
      const k = currencyKind({ code: p.code, name: p.name });
      if (k === 'AIRLINE' || k === 'HOTEL' || (k === 'BANK' && currencyKind({ code: p.code, name: '' }) === 'BANK')) p.category = k;
    }
    if (!p.tuned) p.unit = EXTRA_PROGRAMS.find((e) => e.code === p.code)?.unit ?? unitOf(p.name, p.category);
  }
  for (const [alias, code] of Object.entries(ALIASES)) out.get(code)?.aliases.push(alias);
  const order: CatalogCategory[] = ['AIRLINE', 'HOTEL', 'BANK', 'OTHER'];
  return [...out.values()].filter((p) => p.domains.length).sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category) || a.name.localeCompare(b.name));
}

export const PROGRAM_CATALOG: CatalogProgram[] = build();

const BY_CODE = new Map<string, CatalogProgram>();
for (const p of PROGRAM_CATALOG) {
  BY_CODE.set(p.code, p);
  for (const a of p.aliases) BY_CODE.set(a, p);
}

/** The catalog program for a code or any of its aliases (FRONTIER_MILES → Frontier Miles). */
export const catalogByCode = (code: string | null | undefined): CatalogProgram | null => (code ? (BY_CODE.get(code.toUpperCase()) ?? null) : null);

/** Every code the program goes by: its own and its aliases. */
export const codesOf = (p: CatalogProgram): string[] => [p.code, ...p.aliases];

const nameKey = (s: string) => s.toLowerCase().replace(/\(.*?\)/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();

/** The catalog program a custom account's name refers to ("Korean Air SKYPASS"), when it is unambiguous. */
export function catalogForName(name: string | null | undefined): CatalogProgram | null {
  if (!name) return null;
  const k = nameKey(name);
  if (!k) return null;
  const hits = PROGRAM_CATALOG.filter((p) => {
    const pk = nameKey(p.name);
    return pk === k || (k.length >= 6 && pk.includes(k)) || (pk.length >= 6 && k.includes(pk));
  });
  return hits.length === 1 ? hits[0] : null;
}

/** Labels a generic page reading looks for, next to a number. */
const GENERIC_LABELS: Record<'miles' | 'points', string[]> = {
  miles: ['available miles', 'miles available', 'total miles', 'award miles', 'miles balance', 'mileage balance', 'miles'],
  points: ['available points', 'points available', 'total points', 'points balance', 'reward points', 'points'],
};

/** The generic rule: a balance next to the unit word, and the program's tiers. Its reads are reviewed before saving. */
export function genericRule(p: Pick<CatalogProgram, 'code' | 'name' | 'unit' | 'domains' | 'tiers'>): ProgramRule {
  return { programCode: p.code, name: p.name, unit: p.unit, domains: p.domains, tiers: p.tiers, verified: false, balanceLabels: GENERIC_LABELS[p.unit], generic: true };
}

/** The parsing rules for a catalog program: its tuned rules, else the generic rule. */
export function ruleFor(p: CatalogProgram): ProgramRule {
  return PROGRAM_RULES.find((r) => r.programCode === p.code) ?? genericRule(p);
}

/** What a page reading found, field by field, for the extension's review form. */
export interface ReadField {
  field: 'balance' | 'pendingBalance' | 'statusLevel' | 'statusDeadline' | 'expiresAt' | 'memberDigits';
  value: string | number;
  confidence: number;
}

const SHOWN = ['balance', 'pendingBalance', 'statusLevel', 'statusDeadline', 'expiresAt'] as const;

/**
 * The fields of a reading, and whether it is complete enough to save without review: a balance read by tuned rules.
 * Anything less (no balance, the generic rule, an unknown program) is shown to the member first.
 */
export function readFields(rule: ProgramRule, observations: Array<{ entity: string; field: string; value: unknown; ruleConfidence: number }>, memberDigits: string | null): { fields: ReadField[]; complete: boolean } {
  const fields: ReadField[] = [];
  for (const f of SHOWN) {
    const o = observations.find((x) => x.entity === 'ACCOUNT' && x.field === f);
    if (o) fields.push({ field: f, value: o.value instanceof Date ? o.value.toISOString().slice(0, 10) : (o.value as string | number), confidence: o.ruleConfidence });
  }
  // the last 4 characters at most
  const d = memberDigits?.replace(/[^a-z0-9]/gi, '').slice(-4);
  if (d) fields.push({ field: 'memberDigits', value: d, confidence: 60 });
  const balance = fields.find((f) => f.field === 'balance');
  return { fields, complete: !rule.generic && !!balance && balance.confidence >= 75 };
}
