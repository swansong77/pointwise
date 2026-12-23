// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * Recipes: a provider's site script as data. A recipe says where to sign in, which pages to read and which element on
 * each page holds which value; the same recipe runs headless in a sync service or in the member's own browser through
 * the local runner. Recipes are written by hand (starters, unverified) or recorded by example ("teach mode"), which
 * keeps selectors only — never what the member typed.
 */
import { z } from 'zod';
import { RawRecord } from '../../core/types';

export const RECIPE_SCHEMA = 'pointwise-recipe@1';

const Css = z.string().min(1).max(500);

export const FieldSchema = z.object({
  selector: Css,
  /** read an attribute instead of the text */
  attr: z.string().max(60).optional(),
  parse: z.enum(['text', 'number', 'unsigned-number', 'money', 'date', 'percent', 'boolean']).default('text'),
  /** applied to the text first; group 1 is kept */
  regex: z.string().max(400).optional(),
  /** lower-case substring → value (for states such as "Added" → ADDED) */
  map: z.record(z.string(), z.string()).optional(),
  /** the only values this field can have (a program's tiers); the one the text names is kept, else nothing */
  oneOf: z.array(z.string().min(1).max(60)).min(1).max(30).optional(),
  /** when no element gives a value: patterns looked for in the page's visible text (single-value pages only) */
  pageText: z.array(z.string().min(1).max(600)).max(6).optional(),
  optional: z.boolean().default(false),
});
export type RecipeField = z.infer<typeof FieldSchema>;

export const RECORD_KINDS = ['BALANCE', 'STATUS', 'CERTIFICATE', 'CASHBACK', 'CARD', 'TRACKER', 'ENROLLMENT', 'OFFER'] as const;

export const PageSchema = z
  .object({
    /** the hint name a targeted refresh asks for (balance, status, certificates, credits, offers) */
    name: z.string().min(1).max(40),
    url: z.string().url(),
    record: z.enum(RECORD_KINDS),
    fields: z.record(z.string(), FieldSchema).optional(),
    list: z
      .object({
        item: Css,
        /** items whose text matches are not records (a checking account among the cards) */
        skip: z.string().max(400).optional(),
        fields: z.record(z.string(), FieldSchema),
      })
      .optional(),
    /** values added to every record from this page (for example { category: 'FREE_NIGHT' }) */
    constants: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
    /** a page that may be missing (for example no certificates) */
    optional: z.boolean().default(false),
  })
  .refine((p) => !!p.fields !== !!p.list, { message: 'a page has either fields or a list' });
export type RecipePage = z.infer<typeof PageSchema>;

export const RecipeSchema = z.object({
  schema: z.literal(RECIPE_SCHEMA),
  provider: z.string().regex(/^[A-Z][A-Z0-9_]{1,39}$/),
  service: z.enum(['loyaltysync', 'benefitsync']),
  name: z.string().min(1).max(80),
  hosts: z.array(z.string().regex(/^[a-z0-9.-]+$/)).min(1),
  defaultEngine: z.enum(['LOCAL', 'HEADLESS']),
  verified: z.boolean(),
  source: z.enum(['starter', 'recorded']),
  /** what is known about the provider's terms, shown before enabling */
  termsNote: z.string().max(600),
  /** the provider's terms explicitly forbid automated access (shown as a stronger warning) */
  prohibited: z.boolean().default(false),
  /**
   * How this provider can be read (docs/balance-refresh-research.md):
   *   agent      PointWise Sync or the headless engine may sign in and read it (when the owner turns it on)
   *   extension  the site refuses automated browsers: only the PointWise browser extension, in the member's own
   *              browser and on their click, reads it; no automated run is ever scheduled
   *   manual     the terms forbid automated access: the member captures the page by hand (or e-mail); never automated
   * Absent means agent.
   */
  method: z.enum(['agent', 'extension', 'manual']).optional(),
  login: z.object({
    url: z.string().url(),
    username: Css,
    password: Css,
    submit: Css,
    /** a two-step sign-in: the username page's continue button, before the password field appears */
    next: Css.optional(),
    mfa: z.object({ code: Css, submit: Css }).optional(),
    /** how to tell that the member is signed in: an element only signed-in pages have, or part of the address */
    signedIn: z.object({ selector: Css.optional(), urlIncludes: z.string().max(200).optional() }).refine((s) => !!s.selector || !!s.urlIncludes, { message: 'signedIn needs a selector or urlIncludes' }),
  }),
  pages: z.array(PageSchema).min(1).max(12),
  actions: z
    .object({
      ADD_OFFER: z.object({
        /** the offers page (by name) */
        page: z.string(),
        /** the offer's own add button, inside the offer's list item */
        button: Css,
      }),
    })
    .partial()
    .optional(),
  notes: z.string().max(1000).optional(),
  recordedAt: z.string().optional(),
});
export type Recipe = z.infer<typeof RecipeSchema>;

export function parseRecipe(json: unknown): Recipe {
  const r = RecipeSchema.safeParse(json);
  if (!r.success) throw new Error(`Invalid recipe: ${r.error.issues.map((i) => `${i.path.join('.') || 'recipe'}: ${i.message}`).join('; ')}`);
  for (const h of [r.data.login.url, ...r.data.pages.map((p) => p.url)]) {
    const host = new URL(h).hostname;
    if (!r.data.hosts.some((x) => host === x || host.endsWith(`.${x}`))) throw new Error(`Invalid recipe: ${host} is not one of its hosts`);
  }
  if (r.data.actions?.ADD_OFFER && !r.data.pages.some((p) => p.name === r.data.actions!.ADD_OFFER!.page && p.list)) throw new Error('Invalid recipe: ADD_OFFER needs a list page by that name');
  return r.data;
}

// ───────── values ─────────

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export function parseDate(s: string): string | null {
  const t = s.trim();
  let m = /(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /\b(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})\b/.exec(t);
  if (m) {
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return valid(y, Number(m[1]), Number(m[2]));
  }
  m = /\b([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})\b/.exec(t);
  if (m && MONTHS.includes(m[1].toLowerCase())) return valid(Number(m[3]), MONTHS.indexOf(m[1].toLowerCase()) + 1, Number(m[2]));
  m = /\b(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?\s+(\d{4})\b/.exec(t);
  if (m && MONTHS.includes(m[2].toLowerCase())) return valid(Number(m[3]), MONTHS.indexOf(m[2].toLowerCase()) + 1, Number(m[1]));
  return null;
}
function valid(y: number, mo: number, d: number): string | null {
  const x = new Date(Date.UTC(y, mo - 1, d));
  return x.getUTCFullYear() === y && x.getUTCMonth() === mo - 1 && x.getUTCDate() === d ? x.toISOString().slice(0, 10) : null;
}

/**
 * The first count (points, miles) in a text. Thousands may be grouped by a comma, a dot, a space or an apostrophe, but by
 * the same one throughout: "12,345 200 bonus" is 12,345, not 12,345,200. Dates, percentages and masked or labelled
 * account numbers are not counts.
 */
function countIn(text: string): { value: number; decimals: boolean } | null {
  const s = text
    .replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b|\b\d{4}-\d{2}-\d{2}\b/g, ' | ')
    .replace(/\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2},?\s+\d{4}\b/gi, ' | ')
    .replace(/\b\d+(?:\.\d+)?\s*%/g, ' | ')
    .replace(/(?:[*•●]+|#)\s*\d+/g, ' | ');
  const m = /([-−]?)(\d{1,3}(?:([,. '’])\d{3})(?:\3\d{3})*(?!\d)|\d+)(\.\d{1,2}(?!\d))?/.exec(s);
  if (!m) return null;
  const n = Number(m[2].replace(/\D/g, '') + (m[4] ?? ''));
  return Number.isFinite(n) ? { value: Math.round(m[1] ? -n : n), decimals: !!m[4] } : null;
}

const literal = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');

/**
 * The one of `values` a text names: whole words, the earliest, and of those the longest ("Platinum Pro", not "Platinum").
 * A tier still to be reached ("5 nights to Platinum") and a label ("Member since 2011") do not count.
 */
function namedIn(text: string, values: string[]): string | null {
  let best: { at: number; value: string } | null = null;
  for (const v of [...values].sort((a, b) => b.length - a.length)) {
    const m = new RegExp(`(?<![A-Za-z0-9])(?<!\\b(?:to|until|reach|earn|towards?|next|unlock)\\s(?:(?:tier|level|status)\\s?:?\\s)?)${literal(v)}(?![A-Za-z0-9])(?!\\s+(?:since|number|no\\.|#|id\\b|name|benefits|services))`, 'i').exec(text);
    if (m && (!best || m.index < best.at)) best = { at: m.index, value: v };
  }
  return best?.value ?? null;
}

/**
 * Which of the elements a selector matched holds the value: the first that parses, short texts first (a long one is
 * usually a whole panel). For a field with fixed values, elements that name three or more different ones (a table
 * of all tiers) say nothing about the member; with two, the first is the member's and the other the next to reach. Failing that, the page's visible text is searched with the field's own patterns.
 */
export function chooseText(candidates: Array<string | null>, f: RecipeField, pageText = ''): string | null {
  const texts = candidates.filter((x): x is string => !!x && !!x.trim());
  const good = [...texts.filter((x) => x.length <= 80), ...texts.filter((x) => x.length > 80)].filter((x) => parseValue(x, f) !== null);
  if (good.length && (!f.oneOf || new Set(good.map((x) => parseValue(x, f))).size <= 2)) return good[0];
  const page = pageText.replace(/\s+/g, ' ');
  for (const p of f.pageText ?? []) {
    const m = new RegExp(p, 'i').exec(page);
    if (m && parseValue(m[0], f) !== null) return m[0];
  }
  return null;
}

/** One raw string from the page → the field's value (null when it does not parse). */
export function parseValue(raw: string | null, f: RecipeField): string | number | boolean | null {
  if (raw === null) return null;
  let s = raw.replace(/\s+/g, ' ').trim();
  if (f.regex) {
    const m = new RegExp(f.regex, 'i').exec(s);
    if (!m) return null;
    s = (m[1] ?? m[0]).trim();
  }
  if (f.map) {
    const low = s.toLowerCase();
    // the longest key wins ("added" before "add"): a recipe stored as jsonb does not keep the order it was written in
    const hit = Object.entries(f.map)
      .sort(([a], [b]) => b.length - a.length)
      .find(([k]) => low.includes(k.toLowerCase()));
    if (hit) return hit[1];
  }
  if (f.oneOf) return namedIn(s, f.oneOf);
  switch (f.parse) {
    case 'unsigned-number': {
      if (/^\s*[-−$£€]/.test(s) || /[$£€]\s*\d/.test(s)) return null;
      const n = countIn(s);
      return n === null || n.value < 0 || n.decimals ? null : n.value;
    }
    case 'number':
      return countIn(s)?.value ?? null;
    case 'money': {
      const m = /(-?)[$£€]?(-?)(\d[\d,]*(?:\.\d{1,2})?)/.exec(s.replace(/\s/g, '').replace(/−/g, '-'));
      if (!m) return null;
      const n = Number(m[3].replace(/,/g, '')) * (m[1] || m[2] ? -1 : 1);
      return Number.isFinite(n) ? Math.round(n * 100) : null;
    }
    case 'percent': {
      const m = /(\d+(?:\.\d+)?)\s*%/.exec(s);
      return m ? Math.round(Number(m[1]) * 100) : null;
    }
    case 'date':
      return parseDate(s);
    case 'boolean':
      if (/^(true|yes|on|1|enrolled|active|added|activated)$/i.test(s)) return true;
      if (/^(false|no|off|0|not enrolled|inactive|enroll|add|activate)$/i.test(s)) return false;
      return null;
    default:
      return s || null;
  }
}

/** What the browser read for one page: single values, or one map per list item. */
export type PageRead = { values: Record<string, string | null> } | { items: Array<Record<string, string | null>> };

/** The key a list item's own text is read under (for `skip`); never part of a record. */
export const ITEM_TEXT = '__text';

export interface PageResult {
  records: RawRecord[];
  /** required fields that were not found (the recipe needs teaching) */
  missing: string[];
}

/** Raw strings from one page → records of the page's kind. */
export function recordsFromPage(page: RecipePage, read: PageRead, observedAt: Date): PageResult {
  const missing: string[] = [];
  const build = (vals: Record<string, string | null>, defs: Record<string, RecipeField>) => {
    const data: Record<string, unknown> = { ...(page.constants ?? {}) };
    for (const [name, f] of Object.entries(defs)) {
      const v = parseValue(vals[name] ?? null, f);
      if (v === null) {
        if (!f.optional) missing.push(`${page.name}.${name}`);
        continue;
      }
      data[name] = v;
    }
    return data;
  };
  if ('values' in read) {
    const data = build(read.values, page.fields ?? {});
    return { records: missing.length ? [] : [{ kind: page.record, data, observedAt }], missing };
  }
  const records: RawRecord[] = [];
  // an empty list is fine on an optional page (no certificates yet); otherwise the item selector probably broke
  if (!read.items.length && !page.optional) missing.push(`${page.name}.items`);
  const skip = page.list!.skip ? new RegExp(page.list!.skip, 'i') : null;
  for (const item of read.items) {
    if (skip?.test((item[ITEM_TEXT] ?? '').replace(/\s+/g, ' '))) continue;
    const before = missing.length;
    const data = build(item, page.list!.fields);
    if (missing.length === before) records.push({ kind: page.record, data, observedAt });
  }
  // a list where some items lack an optional-in-practice field still yields the good ones; report once per field
  return { records, missing: [...new Set(missing)] };
}
