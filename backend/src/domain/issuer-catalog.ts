/**
 * The bank and card issuer catalog: every issuer PointWise knows, in one list, for the Cards browser extension and its
 * endpoints (GET /card-extension/context, statements, benefit credits, offers). Pure.
 *
 * Merged, by name and alias, from:
 *  1. the issuer registry (seed/real-catalog.data.ts ISSUER_REGISTRY): name, website, aliases, kind;
 *  2. the BenefitSync recipes (issuer-sites.generated.ts): each bank's own sites, its credits and offers pages, its terms
 *     note, and whether its terms forbid scripted access;
 *  3. ISSUER_EXTRAS below: a known statements page.
 *
 * A domain belongs to one issuer only (the first that claims it), so a page is never two banks. An issuer with no recipe
 * still gets its website's domain, so every bank in the registry can be detected; a bank PointWise does not list at all
 * is handled by the extension's generic path (drop the statement file).
 */
import { ISSUER_REGISTRY } from '../seed/real-catalog.data';
import { ISSUER_SITES } from './issuer-sites.generated';

export type IssuerCategory = 'BANK' | 'CREDIT_UNION' | 'CARD_COMPANY' | 'FINTECH';

export interface IssuerSite {
  code: string;
  name: string;
  hosts: string[];
  creditsUrl: string | null;
  offersUrl: string | null;
  termsNote: string;
  prohibited: boolean;
  /** how the issuer may be read (ADR-031): manual = the terms forbid automated access */
  method: 'agent' | 'extension' | 'manual';
}

export interface CatalogIssuer {
  code: string;
  name: string;
  /** other names the issuer goes by (statement headers, card catalog rows) */
  aliases: string[];
  category: IssuerCategory;
  /** the issuer's own sites (and their subdomains) */
  domains: string[];
  /** the page with the card's benefit credits (or the account summary), opened on the member's click */
  creditsUrl: string | null;
  /** the merchant offers page, when the issuer has one */
  offersUrl: string | null;
  /** where statements are listed, when known; else the credits / account page */
  statementsUrl: string | null;
  termsNote: string;
  /**
   * May the extension look for the newest statement link on the open page and fetch it, on the member's click?
   * False when the issuer's terms forbid scripts (Chase) or its recipe is manual-only: then only a download the member
   * starts, or a dropped file, is imported.
   */
  scripted: boolean;
  /**
   * Does the issuer have a page that tracks each credit's progress ("$X earned", "$Y to go")? Only American Express
   * does. For the others, creditsUrl is just the account page: the extension reads whatever credit lines a page shows,
   * and otherwise offers the card's credits as a checklist (with statement credits seen on the page filled in).
   */
  creditTracker: 'TRACKER' | 'NONE';
}

/** Statements pages known for an issuer (opened only on the member's click; never read automatically). */
const ISSUER_EXTRAS: Record<string, { statementsUrl?: string; creditTracker?: 'TRACKER' | 'NONE' }> = {
  AMEX: { statementsUrl: 'https://global.americanexpress.com/activity/statements', creditTracker: 'TRACKER' },
};

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
};
const codeOf = (name: string) =>
  name
    .toUpperCase()
    .replace(/[’'.]/g, '')
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_|_$/g, '');

function build(): CatalogIssuer[] {
  const out: CatalogIssuer[] = [];
  const owner = new Map<string, string>();
  const claim = (code: string, domains: string[]) =>
    domains.filter((d) => {
      const k = d.toLowerCase();
      if (owner.has(k)) return false;
      owner.set(k, code);
      return true;
    });
  const usedSites = new Set<string>();
  for (const r of ISSUER_REGISTRY) {
    const names = [r.name, ...r.aliases].map(norm);
    const site = hostOf(r.website);
    const recipe = ISSUER_SITES.find((s) => !usedSites.has(s.code) && (names.includes(norm(s.name)) || (site && s.hosts.includes(site))));
    if (recipe) usedSites.add(recipe.code);
    const code = recipe?.code ?? codeOf(r.name);
    const domains = claim(code, [...new Set([...(recipe?.hosts ?? []), ...(site ? [site] : [])])]);
    const extra = ISSUER_EXTRAS[code] ?? {};
    out.push({
      code,
      name: r.name,
      aliases: [...new Set([...r.aliases, ...(recipe && norm(recipe.name) !== norm(r.name) ? [recipe.name] : [])])],
      category: (r.kind ?? 'BANK') as IssuerCategory,
      domains,
      creditsUrl: recipe?.creditsUrl ?? null,
      offersUrl: recipe?.offersUrl ?? null,
      statementsUrl: extra.statementsUrl ?? recipe?.creditsUrl ?? null,
      termsNote: recipe?.termsNote || 'Check this bank’s online terms before using the extension on its pages. Using it is your decision, for your own account.',
      scripted: recipe ? !recipe.prohibited && recipe.method !== 'manual' : true,
      creditTracker: extra.creditTracker ?? 'NONE',
    });
  }
  // recipes for banks the registry does not list yet
  for (const s of ISSUER_SITES.filter((x) => !usedSites.has(x.code))) {
    out.push({ code: s.code, name: s.name, aliases: [], category: 'BANK', domains: claim(s.code, s.hosts), creditsUrl: s.creditsUrl, offersUrl: s.offersUrl, statementsUrl: ISSUER_EXTRAS[s.code]?.statementsUrl ?? s.creditsUrl, termsNote: s.termsNote, scripted: !s.prohibited && s.method !== 'manual', creditTracker: ISSUER_EXTRAS[s.code]?.creditTracker ?? 'NONE' });
  }
  return out;
}

export const ISSUER_CATALOG: CatalogIssuer[] = build();

export const issuerByCode = (code: string | null | undefined): CatalogIssuer | undefined => (code ? ISSUER_CATALOG.find((i) => i.code === code.toUpperCase()) : undefined);

/** The catalog issuer a stored issuer name (or alias) is, if any. */
export function issuerForName(name: string | null | undefined): CatalogIssuer | undefined {
  if (!name) return undefined;
  const n = norm(name);
  return ISSUER_CATALOG.find((i) => norm(i.name) === n || i.aliases.some((a) => norm(a) === n));
}

/** The issuer whose own site a host is (subdomains included), if any. */
export function issuerForHost(host: string): CatalogIssuer | undefined {
  const h = host.toLowerCase().replace(/^www\./, '');
  let best: { i: CatalogIssuer; len: number } | undefined;
  for (const i of ISSUER_CATALOG)
    for (const d of i.domains)
      if ((h === d || h.endsWith(`.${d}`)) && (!best || d.length > best.len)) best = { i, len: d.length };
  return best?.i;
}
