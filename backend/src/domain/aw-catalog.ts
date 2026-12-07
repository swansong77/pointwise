/**
 * The AwardWallet program catalog (ADR-035): turning a captured catalog file into PointWise programs, matching it to
 * PointWise's own registry, and reading AwardWallet's published point values. Pure functions; the import service
 * does the database work.
 *
 * The catalog file is a local capture (backend/data/awardwallet-catalog.json, not in git): this install may use it,
 * it is not redistributed. Point values come from AwardWallet's open values feed, which must be shown with
 * VALUES_ATTRIBUTION and a link to VALUES_SOURCE_URL.
 */

export type AwCategory = 'Credit Cards' | 'Airlines' | 'Hotels' | 'Rentals' | 'Trains' | 'Cruises' | 'Shopping' | 'Dining' | 'Surveys' | 'Parking' | 'Activities' | 'Other';
export type CatalogKind = 'AIRLINE' | 'HOTEL' | 'RENTAL_CAR' | 'TRAIN' | 'CRUISE' | 'SHOPPING' | 'DINING' | 'SURVEY' | 'PARKING' | 'ACTIVITY' | 'CARD_REWARDS' | 'OTHER';

export interface AwProgram {
  awId: number;
  code: string;
  name: string;
  shortName?: string | null;
  programName?: string | null;
  displayName: string;
  category: string;
  keywords?: string | null;
  corporate?: number | boolean | null;
  popularity?: number | null;
  updates?: { server?: boolean; extension?: boolean; checkInBrowser?: number; checkInMobileBrowser?: number; aiWebParsing?: number } | null;
}

export const VALUES_FEED_URL = 'https://loyalty.awardwallet.com/v1/point-mile-values/list';
export const VALUES_SOURCE_URL = 'https://awardwallet.com/point-mile-values';
export const VALUES_ATTRIBUTION = 'Point and mile values are calculated and managed by AwardWallet.';

/** AwardWallet's category order and the PointWise kind each maps to. */
export const CATEGORIES: Array<{ category: AwCategory; kind: CatalogKind; label: string }> = [
  { category: 'Credit Cards', kind: 'CARD_REWARDS', label: 'Credit Cards' },
  { category: 'Airlines', kind: 'AIRLINE', label: 'Airlines' },
  { category: 'Hotels', kind: 'HOTEL', label: 'Hotels' },
  { category: 'Rentals', kind: 'RENTAL_CAR', label: 'Rental Cars' },
  { category: 'Trains', kind: 'TRAIN', label: 'Trains' },
  { category: 'Cruises', kind: 'CRUISE', label: 'Cruises' },
  { category: 'Shopping', kind: 'SHOPPING', label: 'Shopping' },
  { category: 'Dining', kind: 'DINING', label: 'Dining' },
  { category: 'Surveys', kind: 'SURVEY', label: 'Surveys' },
  { category: 'Parking', kind: 'PARKING', label: 'Parking' },
  { category: 'Activities', kind: 'ACTIVITY', label: 'Activities' },
  { category: 'Other', kind: 'OTHER', label: 'Other' },
];

/** PointWise's older kinds, shown under the nearest catalog category. */
const KIND_CATEGORY: Record<string, AwCategory> = {
  AIRLINE: 'Airlines',
  HOTEL: 'Hotels',
  RENTAL_CAR: 'Rentals',
  TRAIN: 'Trains',
  CRUISE: 'Cruises',
  SHOPPING: 'Shopping',
  RETAIL: 'Shopping',
  MERCHANT: 'Shopping',
  GAS: 'Shopping',
  DINING: 'Dining',
  SURVEY: 'Surveys',
  PARKING: 'Parking',
  ACTIVITY: 'Activities',
  ENTERTAINMENT: 'Activities',
  CASINO: 'Activities',
  CARD_REWARDS: 'Credit Cards',
  OTHER: 'Other',
};

export const kindFor = (category: string): CatalogKind => CATEGORIES.find((c) => c.category === category)?.kind ?? 'OTHER';
export const categoryOfKind = (kind: string | null | undefined): AwCategory => KIND_CATEGORY[kind ?? 'OTHER'] ?? 'Other';

/** The catalog's text is HTML-escaped ("IHG Hotels &amp; Resorts"). */
export function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ');
}

const DOMAIN = /^(?:https?:\/\/)?(?:www\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,})(?:[/:?#].*)?$/i;

/** Splits the catalog's keyword list into other names (aliases) and the program's sites (domains). */
export function parseKeywords(keywords: string | null | undefined, displayName = ''): { aliases: string[]; domains: string[] } {
  const aliases: string[] = [];
  const domains: string[] = [];
  const seen = new Set([displayName.toLowerCase()]);
  for (const raw of decodeEntities(keywords ?? '').split(/[,\r\n]+/)) {
    const t = raw.trim().replace(/\s+/g, ' ');
    if (!t || t.length > 60) continue;
    const d = DOMAIN.exec(t);
    if (d && !t.includes(' ')) {
      const host = d[1].toLowerCase();
      if (!domains.includes(host)) domains.push(host);
      continue;
    }
    const k = t.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    aliases.push(t);
  }
  return { aliases: aliases.slice(0, 30), domains: domains.slice(0, 10) };
}

export function syncModesOf(u: AwProgram['updates']): string[] {
  const out: string[] = [];
  if (u?.server) out.push('server');
  if (u?.extension) out.push('extension');
  if ((u?.checkInBrowser ?? 0) > 0 || (u?.checkInMobileBrowser ?? 0) > 0) out.push('browser');
  return out;
}

/** A PointWise program code for a catalog entry: AW_ plus its code, A–Z/0–9/_ only, at most 40 characters. */
export const programCodeFor = (awCode: string) => `AW_${awCode.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`.slice(0, 40);

/** Names shorter than this after normalizing ("More Rewards" → "more") are too generic to match on. */
export const MIN_NAME = 6;

/** Lower-case letters and digits only, without words that do not tell programs apart. */
export function normalizeName(s: string): string {
  return decodeEntities(s)
    .toLowerCase()
    .replace(/[()®™]/g, ' ')
    .replace(/\b(the|rewards?|program|club|loyalty|points|miles|airlines?|airways|hotels?|group|inc)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, '');
}

/**
 * Catalog codes for programs and currencies already in PointWise's registry, where names alone would not match
 * (or would match the wrong one). Everything else is matched by name.
 */
export const KNOWN_LINKS: Record<string, { program?: string; currency?: string }> = {
  marriott: { program: 'MAR_BONVOY' },
  hhonors: { program: 'HH_HONORS' },
  goldpassport: { program: 'WOH_HYATT' },
  ichotelsgroup: { program: 'IHG_ONE' },
  triprewards: { program: 'WYN_REWARDS' },
  choice: { program: 'CHOICE_PRIV' },
  goldcrown: { program: 'BW_REWARDS' },
  aplus: { program: 'ACCOR_ALL' },
  delta: { program: 'DL_SKYMILES' },
  mileageplus: { program: 'UA_MILEAGEPLUS' },
  rapidrewards: { program: 'WN_RAPIDREWARDS' },
  alaskaair: { program: 'AS_MILEAGEPLAN' },
  jetblue: { program: 'B6_TRUEBLUE' },
  aeroplan: { program: 'AC_AEROPLAN' },
  british: { program: 'BA_AVIOS' },
  virgin: { program: 'VS_FLYINGCLUB' },
  skywards: { program: 'EK_SKYWARDS' },
  singaporeair: { program: 'SQ_KRISFLYER' },
  airfrance: { program: 'AF_FLYINGBLUE' },
  qmiles: { program: 'QR_PRIVILEGE' },
  etihad: { program: 'EY_GUEST' },
  hawaiian: { program: 'HA_HAWAIIANMILES' },
  hertz: { program: 'HERTZ_GOLD' },
  national: { program: 'NATIONAL_EC' },
  avis: { program: 'AVIS_PREFERRED' },
  ebates: { program: 'RAKUTEN' },
  starbucks: { program: 'SBUX_REWARDS' },
  cartwheel: { program: 'TARGET_CIRCLE' },
  walgreens: { program: 'WALGREENS_CASH' },
  cvs: { program: 'CVS_EXTRACARE' },
  kroger: { program: 'KROGER_REWARDS' },
  amc: { program: 'AMC_STUBS' },
  regal: { program: 'REGAL_CROWN' },
  amex: { currency: 'AMEX_MR' },
  chase: { currency: 'CHASE_UR' },
  capitalcards: { currency: 'C1_MILES' },
  citybank: { currency: 'CITI_TYP' },
  bilt: { currency: 'BILT_POINTS' },
  wellsfargo: { currency: 'WF_REWARDS' },
  bankofamerica: { currency: 'BOA_POINTS' },
  usbank: { currency: 'USB_REWARDS' },
  penfed: { currency: 'PENFED_POINTS' },
};

export interface Existing {
  code: string;
  name: string;
  awCode?: string | null;
}

export type CatalogAction =
  | { action: 'link-program'; aw: AwProgram; code: string; by: 'code' | 'known' | 'name' }
  | { action: 'link-currency'; aw: AwProgram; code: string; by: 'code' | 'known' | 'name' }
  | { action: 'create'; aw: AwProgram; code: string };

/**
 * Decides, for every catalog entry, whether it is a program or currency PointWise already has (linked, keeping
 * PointWise's own name, value and expiry policy) or a new program. A PointWise row is linked at most once.
 */
export function planCatalog(catalog: AwProgram[], programs: Existing[], currencies: Existing[]): CatalogAction[] {
  const byCode = new Map(programs.map((p) => [p.code, p]));
  const curByCode = new Map(currencies.map((c) => [c.code, c]));
  const used = new Set<string>();
  const nameIndex = (rows: Existing[], prefix: string) => {
    const m = new Map<string, string>();
    for (const r of rows) if (!r.code.startsWith('AW_')) m.set(normalizeName(r.name), `${prefix}${r.code}`);
    return m;
  };
  const progNames = nameIndex(programs, 'p:');
  const curNames = nameIndex(currencies, 'c:');
  const out: CatalogAction[] = [];
  for (const aw of [...catalog].sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0))) {
    const already = programs.find((p) => p.awCode === aw.code) ?? null;
    const alreadyCur = currencies.find((c) => c.awCode === aw.code) ?? null;
    if (already) {
      out.push({ action: 'link-program', aw, code: already.code, by: 'code' });
      used.add(`p:${already.code}`);
      continue;
    }
    if (alreadyCur) {
      out.push({ action: 'link-currency', aw, code: alreadyCur.code, by: 'code' });
      used.add(`c:${alreadyCur.code}`);
      continue;
    }
    const known = KNOWN_LINKS[aw.code];
    if (known?.program && byCode.has(known.program) && !used.has(`p:${known.program}`)) {
      out.push({ action: 'link-program', aw, code: known.program, by: 'known' });
      used.add(`p:${known.program}`);
      continue;
    }
    if (known?.currency && curByCode.has(known.currency) && !used.has(`c:${known.currency}`)) {
      out.push({ action: 'link-currency', aw, code: known.currency, by: 'known' });
      used.add(`c:${known.currency}`);
      continue;
    }
    const names = [aw.displayName, aw.programName ? `${aw.shortName ?? aw.name} ${aw.programName}` : null, aw.programName].filter((x): x is string => !!x).map(normalizeName).filter((x) => x.length >= MIN_NAME);
    const hit = names.map((n) => (aw.category === 'Credit Cards' ? curNames.get(n) ?? progNames.get(n) : progNames.get(n) ?? curNames.get(n))).find((h) => h && !used.has(h));
    if (hit) {
      used.add(hit);
      out.push(hit.startsWith('c:') ? { action: 'link-currency', aw, code: hit.slice(2), by: 'name' } : { action: 'link-program', aw, code: hit.slice(2), by: 'name' });
      continue;
    }
    out.push({ action: 'create', aw, code: programCodeFor(aw.code) });
  }
  return out;
}

/** The catalog fields a PointWise program row takes from its catalog entry. */
export function catalogFields(aw: AwProgram) {
  const displayName = decodeEntities(aw.displayName);
  const { aliases, domains } = parseKeywords(aw.keywords, displayName);
  for (const n of [aw.name, aw.shortName, aw.programName]) {
    const t = n ? decodeEntities(n).trim() : '';
    if (t && t.length <= 60 && t.toLowerCase() !== displayName.toLowerCase() && !aliases.some((a) => a.toLowerCase() === t.toLowerCase())) aliases.unshift(t);
  }
  return {
    awId: aw.awId,
    awCode: aw.code,
    displayName,
    shortName: aw.shortName ? decodeEntities(aw.shortName) : null,
    aliases: aliases.slice(0, 30),
    domains,
    popularity: Math.max(0, Math.min(100, Number(aw.popularity ?? 0))),
    syncModes: syncModesOf(aw.updates),
    corporate: !!aw.corporate,
  };
}

/** Reads a catalog capture ({ programs: [...] } or a bare array), dropping anything that is not catalog data. */
export function readCatalog(json: unknown): AwProgram[] {
  const list = Array.isArray(json) ? json : (json as { programs?: unknown })?.programs;
  if (!Array.isArray(list)) throw new Error('Not a catalog file: expected { programs: [...] }');
  const out: AwProgram[] = [];
  for (const r of list as Array<Record<string, unknown>>) {
    if (typeof r?.awId !== 'number' || typeof r.code !== 'string' || typeof r.displayName !== 'string' || typeof r.category !== 'string') continue;
    out.push({
      awId: r.awId,
      code: r.code,
      name: String(r.name ?? r.displayName),
      shortName: (r.shortName as string) ?? null,
      programName: (r.programName as string) ?? null,
      displayName: r.displayName,
      category: r.category,
      keywords: (r.keywords as string) ?? null,
      corporate: (r.corporate as number) ?? 0,
      popularity: Number(r.popularity ?? 0),
      updates: (r.updates as AwProgram['updates']) ?? null,
    });
  }
  return out;
}

// ───────────── the values feed ─────────────

export interface FeedProvider {
  category?: string;
  provider: string;
  average_value: string | number;
  bookings_sample_size?: number;
}

export interface FeedValue {
  provider: string;
  cents: number;
}

/** Reads the values feed, keeping each provider's average value in cents per point. */
export function readValuesFeed(json: unknown): { values: FeedValue[]; generatedAt: string | null; hash: string | null } {
  const j = json as { providers?: FeedProvider[]; meta?: { generated_at?: string; data_hash?: string } };
  if (!Array.isArray(j?.providers)) throw new Error('Not a values feed: expected { providers: [...] }');
  const values = j.providers
    .map((p) => ({ provider: decodeEntities(String(p.provider ?? '')).trim(), cents: Number(p.average_value) }))
    .filter((v) => v.provider && Number.isFinite(v.cents) && v.cents > 0 && v.cents < 100);
  return { values, generatedAt: j.meta?.generated_at ?? null, hash: j.meta?.data_hash ?? null };
}

/** Finds the catalog entry a feed provider names ("Amex (Membership Rewards)" is a catalog display name). */
export function matchFeedProvider(provider: string, rows: Array<{ awCode: string; displayName: string; aliases?: string[] }>): string | null {
  const want = normalizeName(provider);
  if (!want) return null;
  const exact = rows.find((r) => normalizeName(r.displayName) === want);
  if (exact) return exact.awCode;
  const alias = rows.find((r) => (r.aliases ?? []).some((a) => normalizeName(a) === want));
  return alias?.awCode ?? null;
}

/**
 * The value per point an account is shown at: the member's own value for this account, then the member's own value
 * for the program, then AwardWallet's published value, then the program's default.
 */
export function effectiveCentsPerPoint(v: { account?: number | null; member?: number | null; awardWallet?: number | null; program?: number | null }): { cents: number; source: 'ACCOUNT' | 'MEMBER' | 'AWARDWALLET' | 'PROGRAM' } {
  if (v.account != null) return { cents: v.account, source: 'ACCOUNT' };
  if (v.member != null) return { cents: v.member, source: 'MEMBER' };
  if (v.awardWallet != null) return { cents: v.awardWallet, source: 'AWARDWALLET' };
  return { cents: v.program ?? 1, source: 'PROGRAM' };
}

// ───────────── searching the catalog ─────────────

export interface SearchRow {
  code: string;
  name: string;
  category: AwCategory;
  aliases: string[];
  domains: string[];
  popularity: number;
}

/** Ranks catalog rows for a search: name start, word start, anywhere in the name, then other names and sites. */
export function searchCatalog<T extends SearchRow>(rows: T[], q: string, limit = 50): T[] {
  const query = q.trim().toLowerCase();
  if (!query) return [...rows].sort((a, b) => b.popularity - a.popularity).slice(0, limit);
  const scored: Array<{ r: T; s: number }> = [];
  for (const r of rows) {
    const name = decodeEntities(r.name).toLowerCase();
    let s = 0;
    if (name.startsWith(query)) s = 400;
    else if (name.split(/[\s(/-]+/).some((w) => w.startsWith(query))) s = 300;
    else if (name.includes(query)) s = 200;
    else if (r.aliases.some((a) => a.toLowerCase().includes(query))) s = 120;
    else if (r.domains.some((d) => d.includes(query))) s = 100;
    if (s) scored.push({ r, s: s + r.popularity / 1000 });
  }
  return scored.sort((a, b) => b.s - a.s).slice(0, limit).map((x) => x.r);
}

/** Masks a sign-in for display: all but the last 4 characters hidden (an e-mail keeps its domain's first letter). */
export function maskLogin(login: string): string {
  const s = login.trim();
  const at = s.indexOf('@');
  if (at > 0) {
    const domain = s.slice(at + 1);
    return `${'•'.repeat(Math.min(6, Math.max(2, at - 1)))}${s[at - 1]}@${domain.charAt(0)}…`.slice(0, 40);
  }
  if (s.length <= 4) return '•'.repeat(s.length);
  return `${'•'.repeat(Math.min(8, s.length - 4))}${s.slice(-4)}`;
}
