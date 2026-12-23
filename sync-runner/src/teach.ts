/**
 * Teach mode, the runner's side: opens the program in that account's profile, collects what you point at in the page
 * (teach-page.ts), turns it into a recipe, shows what the recipe reads, saves it and (with your yes) uploads it.
 */
import { writeFileSync } from 'fs';
import { join } from 'path';
import { openProfile } from './browser';
import { ask } from './prompt';
import { parseRecipe, Recipe, RECIPE_SCHEMA, RecipeField, RecipePage } from './platform/connectors/agent/recipe';
import { readPages } from './platform/connectors/agent/recipe-run';
import { windowHelp } from './browser';
import { TeachField, TeachMessage, teachScript } from './teach-page';
import { RECORDED, ServiceName } from './settings';

type Kind = RecipePage['record'];
interface FieldDef extends TeachField {
  record?: Kind;
  /** the record field this mark fills */
  key: string;
  parse: RecipeField['parse'];
  regex?: string;
  /** extra record fields read from the same element (for example a card's last four digits) */
  also?: Array<{ key: string; parse: RecipeField['parse']; regex: string; optional: boolean }>;
}

const LAST4 = '(?:ending in|ending|\\.\\.\\.|•+|-|x+)\\s*(\\d{4})\\b';

export const FIELDS: Record<ServiceName, FieldDef[]> = {
  loyaltysync: [
    { id: 'signedIn', label: 'Something only shown when signed in (your name, Sign out)', key: '', parse: 'text' },
    { id: 'balance', label: 'Points or miles balance', record: 'BALANCE', key: 'balance', parse: 'number' },
    { id: 'expiry', label: 'Points expiry date', record: 'BALANCE', key: 'expiresAt', parse: 'date', optional: true },
    { id: 'account', label: 'Member number', record: 'BALANCE', key: 'accountNumber', parse: 'text', optional: true },
    { id: 'status', label: 'Elite status', record: 'STATUS', key: 'level', parse: 'text', optional: true },
    { id: 'statusThrough', label: 'Status valid through', record: 'STATUS', key: 'validThrough', parse: 'date', optional: true },
    { id: 'cashback', label: 'Cash-back balance ($)', record: 'CASHBACK', key: 'balanceCents', parse: 'money', optional: true },
    { id: 'certificates', label: 'Certificate list (click one)', record: 'CERTIFICATE', key: 'name', parse: 'text', list: true, optional: true },
    { id: 'certExpiry', label: 'certificate expiry date', within: 'certificates', key: 'expiresAt', parse: 'date', optional: true },
  ],
  benefitsync: [
    { id: 'signedIn', label: 'Something only shown when signed in (your name, Sign out)', key: '', parse: 'text' },
    { id: 'cards', label: 'Card list (click one card)', record: 'CARD', key: 'product', parse: 'text', list: true, also: [{ key: 'key', parse: 'text', regex: LAST4, optional: false }, { key: 'last4', parse: 'text', regex: LAST4, optional: true }] },
    { id: 'cardName', label: 'card name', within: 'cards', key: 'product', parse: 'text', optional: true },
    { id: 'credits', label: 'Credit list (click one credit)', record: 'TRACKER', key: 'name', parse: 'text', list: true, optional: true },
    { id: 'creditUsed', label: 'credit used ($)', within: 'credits', key: 'usedCents', parse: 'money', optional: true },
    { id: 'creditTotal', label: 'credit total ($)', within: 'credits', key: 'totalCents', parse: 'money', optional: true },
    { id: 'offers', label: 'Offer list (click one offer)', record: 'OFFER', key: 'title', parse: 'text', list: true, optional: true },
    { id: 'offerMerchant', label: 'offer merchant name', within: 'offers', key: 'merchant', parse: 'text', optional: true },
    { id: 'offerExpiry', label: 'offer expiry date', within: 'offers', key: 'expiresAt', parse: 'date', optional: true },
    { id: 'offerButton', label: 'offer "Add" button', within: 'offers', key: 'state', parse: 'text', optional: true },
  ],
};

const STATE_MAP = { added: 'ADDED', enrolled: 'ADDED', activated: 'ADDED', 'not added': 'AVAILABLE', 'not enrolled': 'AVAILABLE', 'not activated': 'AVAILABLE', 'added to card': 'ADDED', add: 'AVAILABLE', enroll: 'AVAILABLE', activate: 'AVAILABLE', select: 'AVAILABLE', used: 'USED', redeemed: 'USED', expired: 'EXPIRED' };
const PAGE_NAME: Record<Kind, string> = { BALANCE: 'balance', STATUS: 'balance', CASHBACK: 'balance', CERTIFICATE: 'certificates', CARD: 'credits', TRACKER: 'credits', ENROLLMENT: 'credits', OFFER: 'offers' };
const ORDER: Kind[] = ['BALANCE', 'CASHBACK', 'STATUS', 'CERTIFICATE', 'CARD', 'TRACKER', 'ENROLLMENT', 'OFFER'];
const GENERIC_SIGNED_IN = 'a[href*="logout" i], a[href*="signout" i], a[href*="sign-out" i]';

export interface Marks {
  username?: string;
  password?: string;
  submit?: string;
  loginUrl?: string;
  single: Record<string, { selector: string; url: string; text: string }>;
  lists: Record<string, { item: string; url: string; text: string; count: number }>;
  within: Record<string, { list: string; selector: string; text: string }>;
}

export const emptyMarks = (): Marks => ({ single: {}, lists: {}, within: {} });

export function onMessage(m: Marks, msg: TeachMessage, log: (s: string) => void) {
  if (msg.type === 'username') {
    if (!m.password) m.username = msg.selector;
    m.loginUrl ??= msg.url;
  } else if (msg.type === 'password') {
    m.password = msg.selector;
    m.loginUrl ??= msg.url;
  } else if (msg.type === 'submit') {
    m.submit = msg.selector;
    log('  sign-in button noted (what you typed was not read)');
  } else if (msg.type === 'mark') {
    m.single[msg.field] = { selector: msg.selector, url: msg.url, text: msg.text };
    log(`  ${msg.field}: "${msg.text.slice(0, 60)}"  →  ${msg.selector}${msg.count !== 1 ? `  (matches ${msg.count} elements)` : ''}`);
  } else if (msg.type === 'list') {
    m.lists[msg.field] = { item: msg.item, url: msg.url, text: msg.text, count: msg.count };
    log(`  ${msg.field}: ${msg.count} item(s), e.g. "${msg.text.slice(0, 60)}"  →  ${msg.item}`);
  } else if (msg.type === 'within') {
    m.within[msg.field] = { list: msg.list, selector: msg.selector, text: msg.text };
    log(`  ${msg.field}: "${msg.text.slice(0, 60)}"  →  ${msg.selector}`);
  }
}

export interface RecipeMeta {
  service: ServiceName;
  provider: string;
  name: string;
  hosts: string[];
  loginUrl: string;
  defaultEngine: 'LOCAL' | 'HEADLESS';
  termsNote: string;
  prohibited: boolean;
  /** CERTIFICATE category, or the card the offers/credits are for */
  constants?: Partial<Record<Kind, Record<string, string>>>;
  base?: Recipe | null;
}

/** Marks → a recipe (validated). Pages are grouped by record kind and address. */
export function buildRecipe(meta: RecipeMeta, m: Marks, now = new Date()): Recipe {
  const defs = FIELDS[meta.service];
  const pages: RecipePage[] = [];
  const pageFor = (kind: Kind, url: string) => {
    let p = pages.find((x) => x.record === kind && x.url === url);
    if (!p) {
      p = { name: PAGE_NAME[kind], url, record: kind, optional: false, constants: meta.constants?.[kind] };
      if (!p.constants) delete p.constants;
      pages.push(p);
    }
    return p;
  };
  for (const d of defs) {
    if (!d.record || d.within) continue;
    if (d.list) {
      const l = m.lists[d.id];
      if (!l) continue;
      const p = pageFor(d.record, l.url);
      const fields: Record<string, RecipeField> = { [d.key]: { selector: ':scope', parse: d.parse, optional: false } };
      for (const a of d.also ?? []) fields[a.key] = { selector: ':scope', parse: a.parse, regex: a.regex, optional: a.optional };
      for (const w of defs.filter((x) => x.within === d.id)) {
        const mk = m.within[w.id];
        if (!mk) continue;
        fields[w.key] = { selector: mk.selector, parse: w.parse, optional: !!w.optional, ...(w.id === 'offerButton' ? { map: STATE_MAP } : {}) };
      }
      if (d.record === 'OFFER') {
        fields.merchant ??= { selector: ':scope', parse: 'text', regex: '^(.{1,80}?)(?:\\s[-–:|]|$)', optional: false };
        // the merchant names the offer at the program (no offer id is visible on most pages)
        fields.externalKey = { ...fields.merchant, optional: false };
        fields.state ??= { selector: ':scope', parse: 'text', map: STATE_MAP, regex: '((?:not )?(?:added|enrolled|activated)|used|redeemed|expired|add|enroll|activate)', optional: false };
      }
      if (d.record === 'TRACKER') fields.usedCents ??= { selector: ':scope', parse: 'money', optional: false };
      p.list = { item: l.item, fields };
      p.optional = !!d.optional;
      continue;
    }
    const mk = m.single[d.id];
    if (!mk) continue;
    const p = pageFor(d.record, mk.url);
    p.fields = { ...(p.fields ?? {}), [d.key]: { selector: mk.selector, parse: d.parse, optional: !!d.optional } };
  }
  // a STATUS page needs its level, a BALANCE page its balance; the rest is optional
  for (const p of pages) if (p.record === 'STATUS' || p.record === 'CERTIFICATE' || p.record === 'TRACKER' || p.record === 'OFFER') p.optional = true;
  pages.sort((a, b) => ORDER.indexOf(a.record) - ORDER.indexOf(b.record));
  if (!pages.length) throw new Error('Nothing was marked: press a toolbar button, then click the value on the page.');
  const base = meta.base;
  const signedIn = m.single.signedIn?.selector;
  const recipe = {
    schema: RECIPE_SCHEMA,
    provider: meta.provider,
    service: meta.service,
    name: meta.name,
    hosts: meta.hosts,
    defaultEngine: meta.defaultEngine,
    verified: true,
    source: 'recorded',
    termsNote: meta.termsNote,
    prohibited: meta.prohibited,
    login: {
      url: m.loginUrl ?? meta.loginUrl,
      username: m.username ?? base?.login.username ?? 'input[autocomplete="username"], input[type="email"]',
      password: m.password ?? base?.login.password ?? 'input[type="password"]',
      submit: m.submit ?? base?.login.submit ?? 'button[type="submit"]',
      signedIn: { selector: signedIn ? `${signedIn}, ${GENERIC_SIGNED_IN}` : (base?.login.signedIn.selector ?? GENERIC_SIGNED_IN) },
    },
    pages,
    ...(m.within.offerButton && pages.some((p) => p.record === 'OFFER') ? { actions: { ADD_OFFER: { page: 'offers', button: m.within.offerButton.selector } } } : {}),
    notes: `Recorded with teach mode on ${now.toISOString().slice(0, 10)}.`,
    recordedAt: now.toISOString(),
  };
  return parseRecipe(recipe);
}

export interface TeachResult {
  recipe: Recipe;
  file: string;
}

/** The whole session: opens the window, collects marks until Save, previews, writes the file. */
export async function teach(meta: RecipeMeta, profile: string, log: (s: string) => void = console.log): Promise<TeachResult | null> {
  const ls = await openProfile(profile);
  const marks = emptyMarks();
  let finish: (v: 'save' | 'quit') => void = () => undefined;
  const done = new Promise<'save' | 'quit'>((r) => (finish = r));
  await ls.context.exposeBinding('__pwTeachSend', (_src: unknown, msg: TeachMessage) => {
    if (msg.type === 'save' || msg.type === 'quit') return finish(msg.type);
    onMessage(marks, msg, log);
  });
  const fields: TeachField[] = FIELDS[meta.service].map(({ id, label, list, within, optional }) => ({ id, label, list, within, optional }));
  await ls.context.addInitScript({ content: `(${teachScript.toString()})(${JSON.stringify(fields)});` });
  log(`\nA window opened on ${meta.name}.`);
  log('  1. Sign in there yourself (PointWise Sync notes which fields you use, never what you type).');
  log('  2. Use the toolbar in the bottom-right corner: press a button, then click that value on the page.');
  log('     Go to other pages of your account (certificates, offers) and mark those too.');
  log('  3. Press Save in the toolbar.\n');
  await ls.page.goto(meta.base?.pages[0].url ?? meta.loginUrl, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
  const closed = new Promise<'quit'>((r) => ls.context.on('close', () => r('quit')));
  const how = await Promise.race([done, closed]);
  if (how === 'quit') {
    await ls.session.close().catch(() => undefined);
    return null;
  }
  let recipe: Recipe;
  try {
    if (marks.lists.certificates && !meta.constants?.CERTIFICATE) {
      const c = await ask('What are the certificates? 1 free night, 2 companion, 3 upgrade, 4 travel credit, 5 other [1]: ');
      meta.constants = { ...meta.constants, CERTIFICATE: { category: ['FREE_NIGHT', 'COMPANION', 'UPGRADE', 'TRAVEL_CREDIT', 'OTHER'][Number(c || '1') - 1] ?? 'OTHER' } };
    }
    if ((marks.lists.offers || marks.lists.credits) && meta.service === 'benefitsync') {
      const k = await ask('Which card are these offers and credits for? Its last 4 digits: ');
      const key = /^\d{4}$/.test(k.trim()) ? k.trim() : 'primary';
      meta.constants = { ...meta.constants, OFFER: { cardKey: key }, TRACKER: { cardKey: key } };
    }
    recipe = buildRecipe(meta, marks);
  } catch (e) {
    log(`Could not build the recipe: ${(e as Error).message}`);
    await ls.session.close().catch(() => undefined);
    return null;
  }
  log('\nChecking what the recipe reads…');
  try {
    const r = await readPages(ls.session, recipe, { human: windowHelp(ls, recipe.name, 5 * 60_000, log), hintFields: [], now: new Date() });
    for (const x of r.records) log(`  ${x.kind}: ${JSON.stringify(x.data)}`);
    if (r.missing.length) log(`  not found: ${r.missing.join(', ')} (optional values can be left out)`);
  } catch (e) {
    log(`  The check stopped: ${(e as Error).message}`);
  }
  await ls.session.close().catch(() => undefined);
  const file = join(RECORDED, `${recipe.provider}.json`);
  writeFileSync(file, JSON.stringify(recipe, null, 2) + '\n', { mode: 0o600 });
  log(`\nSaved ${file}`);
  return { recipe, file };
}
