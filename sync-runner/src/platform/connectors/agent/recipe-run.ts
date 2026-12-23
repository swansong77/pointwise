// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * Running a recipe on a BrowserSession. Shared by the headless engine (inside a sync service) and the local runner
 * (the member's own browser). The two differ only in how a sign-in, an MFA prompt or a CAPTCHA is met:
 *   - headless: a sign-in uses the vault credentials; MFA only with a code the member typed into an approval; a CAPTCHA
 *     stops the run (SyncSignalError) — the service then backs off and asks the member;
 *   - local runner: the window comes forward and the member signs in, answers MFA or completes the CAPTCHA themselves,
 *     and the run continues when the page shows they are signed in. When the member asked PointWise Sync to fill in
 *     their sign-in, it types the vault credential into the recipe's sign-in form first; a CAPTCHA or verification code
 *     still waits for the member, and a sign-in that is not accepted is left to them.
 */
import { RawRecord, SyncSignal, SyncSignalError } from '../../core/types';
import { BrowserSession, Snapshot } from './browser';
import { detectSignal, visibleText } from './driver';
import { chooseText, ITEM_TEXT, PageRead, Recipe, RecipePage, recordsFromPage } from './recipe';

export type HumanReason = 'SIGN_IN' | 'MFA' | 'CAPTCHA';

export interface HumanHelp {
  /** show the window and wait until `done()` is true (or give up); true when the member finished */
  wait(reason: HumanReason, message: string, done: () => Promise<boolean>): Promise<boolean>;
}

export interface RecipeRunOptions {
  credentials?: { username: string; password: string } | null;
  mfaCode?: string | null;
  human?: HumanHelp | null;
  /**
   * Headless only: the program asked for a verification code and the browser is still open. Asks the member (in
   * PointWise) and waits; the code, or null when none came in time. Never called for a CAPTCHA.
   */
  askCode?: ((message: string) => Promise<string | null>) | null;
  onLogin?(ok: boolean): Promise<void>;
  hintFields?: string[];
  now: Date;
}

export function pushBack(recipe: Recipe, s: Snapshot): SyncSignal | null {
  const host = new URL(s.url).hostname;
  if (!recipe.hosts.some((h) => host === h || host.endsWith(`.${h}`))) return 'ACCESS_DENIED';
  return detectSignal(s)?.signal ?? null;
}

/** Why a page counts as push-back, for the message the member sees. */
function why(recipe: Recipe, s: Snapshot): string {
  const host = new URL(s.url).hostname;
  if (!recipe.hosts.some((h) => host === h || host.endsWith(`.${h}`))) return `the page moved to ${host}, outside ${recipe.name}`;
  return detectSignal(s)?.evidence ?? '';
}

export async function isSignedIn(session: BrowserSession, recipe: Recipe, s?: Snapshot): Promise<boolean> {
  const snap = s ?? (await session.snapshot());
  const si = recipe.login.signedIn;
  if (si.urlIncludes && !snap.url.includes(si.urlIncludes)) return false;
  if (!si.selector) return true;
  if (await session.exists(si.selector)) return true;
  // many sites keep "sign out" in a menu that is not on the page until opened (Capital One): on one of the recipe's own
  // account pages with no sign-in form showing, the member is signed in
  // (an account address that answers "not found" shows no sign-in form either, and proves nothing)
  if (snap.status >= 400 || !onAccountPage(recipe, snap.url)) return false;
  // ...and no part of a sign-in form showing (a site may ask for the username first, on the account's own address)
  for (const sel of [recipe.login.password, ...recipe.login.username.split('||')].map((x) => x.trim()).filter(Boolean))
    if (await (session.visible ? session.visible(sel) : session.exists(sel))) return false;
  return true;
}

/** The URL is one of the recipe's account pages (same host, and the page's path or below it). */
export function onAccountPage(recipe: Recipe, url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  return recipe.pages.some((p) => {
    const q = new URL(p.url);
    const base = q.pathname.replace(/\/+$/, '');
    return u.hostname === q.hostname && (u.pathname.replace(/\/+$/, '') === base || u.pathname.startsWith(`${base}/`));
  });
}

/** Meets push-back: the local runner waits for the member; headless stops with a signal. */
async function meet(session: BrowserSession, recipe: Recipe, s: Snapshot, o: RecipeRunOptions, allowMfaCode: boolean): Promise<Snapshot> {
  let snap = s;
  for (let round = 0; round < 3; round++) {
    const sig = pushBack(recipe, snap);
    if (!sig) return snap;
    if (sig === 'MFA_REQUIRED' && allowMfaCode && o.mfaCode && recipe.login.mfa) {
      await session.fill(recipe.login.mfa.code, o.mfaCode);
      snap = await session.click(recipe.login.mfa.submit);
      allowMfaCode = false;
      continue;
    }
    if (sig === 'MFA_REQUIRED' && allowMfaCode && !o.human && o.askCode && recipe.login.mfa) {
      // the member types the code in PointWise while this browser waits; one code, then on
      const code = await o.askCode(`${recipe.name} sent you a verification code. Enter it to finish signing in.`);
      if (!code) throw new SyncSignalError('MFA_REQUIRED', 'no verification code in time');
      await session.fill(recipe.login.mfa.code, code);
      snap = await session.click(recipe.login.mfa.submit);
      allowMfaCode = false;
      continue;
    }
    if (o.human && (sig === 'CAPTCHA' || sig === 'MFA_REQUIRED')) {
      const reason: HumanReason = sig === 'CAPTCHA' ? 'CAPTCHA' : 'MFA';
      const msg = sig === 'CAPTCHA' ? `${recipe.name} is checking that you are a person. Complete it in this window.` : `${recipe.name} sent a verification code. Enter it in this window.`;
      const ok = await o.human.wait(reason, msg, async () => !pushBack(recipe, await session.snapshot()));
      if (!ok) throw new SyncSignalError(sig, `${reason.toLowerCase()} not completed in the window`);
      snap = await session.snapshot();
      continue;
    }
    throw new SyncSignalError(sig, `${sig} at ${new URL(snap.url).pathname}: ${why(recipe, snap)}`.slice(0, 400));
  }
  return snap;
}

/** Ends signed in, or throws. Returns how: an existing session, or a sign-in. */
export async function ensureSignedIn(session: BrowserSession, recipe: Recipe, o: RecipeRunOptions): Promise<'SESSION' | 'LOGIN'> {
  let snap = await meet(session, recipe, await session.goto(recipe.pages[0].url), o, false);
  if (await isSignedIn(session, recipe, snap)) return 'SESSION';

  if (o.human) {
    let ask = `Sign in to ${recipe.name} in this window. PointWise Sync continues by itself once you are in.`;
    if (o.credentials) {
      // the member asked for their sign-in to be filled in: the same form steps as headless, with the member there for
      // any CAPTCHA or code (meet waits for them). If the page does not show them signed in, the window stays exactly
      // where the site left it: that is often a step of its own ("confirm it's you", a choice of where to send a code),
      // and opening another page would abandon it. The password is not typed again.
      if (await fillSignIn(session, recipe, o, { stay: true })) {
        await o.onLogin?.(true);
        return 'LOGIN';
      }
      ask = `Finish signing in to ${recipe.name} in this window: it may want to confirm it is you. If it did not accept the saved password, sign in yourself (and update the password on the Connect page). PointWise Sync continues by itself once you are in.`;
    } else {
      // the member signs in themselves
      snap = await session.snapshot();
      if (!/login|sign/i.test(snap.url)) snap = await session.goto(recipe.login.url);
    }
    const ok = await o.human.wait('SIGN_IN', ask, async () => {
      const s = await session.snapshot();
      return !pushBack(recipe, s) && (await isSignedIn(session, recipe, s));
    });
    if (!ok) throw new SyncSignalError('SESSION_EXPIRED', 'the member did not sign in');
    await o.onLogin?.(true);
    return 'LOGIN';
  }

  if (!o.credentials) throw new SyncSignalError('SESSION_EXPIRED', 'no saved session and no credential');
  if (!(await fillSignIn(session, recipe, o))) {
    await o.onLogin?.(false);
    throw new SyncSignalError('LOGIN_FAILED', 'sign-in was not accepted');
  }
  await o.onLogin?.(true);
  return 'LOGIN';
}

/**
 * A sign-in selector may list alternatives in order of preference, separated by "||" (the sign-in button inside the
 * password's own form, else one labelled "Sign in", else any submit button): the first one with a visible match wins.
 * A comma list inside one alternative is matched in page order, as CSS is.
 */
export async function pick(session: BrowserSession, selector: string): Promise<string> {
  const parts = selector.split('||').map((x) => x.trim()).filter(Boolean);
  for (const p of parts) if (await (session.visible ? session.visible(p) : session.exists(p))) return p;
  return parts[parts.length - 1] ?? selector;
}

/**
 * Types the credential into the recipe's sign-in form and submits it once. True when the page then shows signed in.
 * Headless looks at the first page once more (some sites land elsewhere after signing in); with the member at the window
 * (`stay`) the page is left as it is, so a verification step the site shows next is not abandoned.
 */
async function fillSignIn(session: BrowserSession, recipe: Recipe, o: RecipeRunOptions, opts: { stay?: boolean } = {}): Promise<boolean> {
  const c = o.credentials!;
  const first = await meet(session, recipe, await session.goto(recipe.login.url), o, false);
  // still signed in: the sign-in address leads to the account and has no form to fill in
  if (await isSignedIn(session, recipe, first)) return true;
  await session.fill(await pick(session, recipe.login.username), c.username);
  if (recipe.login.next) await meet(session, recipe, await session.click(await pick(session, recipe.login.next)), o, false);
  await session.fill(await pick(session, recipe.login.password), c.password);
  let snap = await meet(session, recipe, await session.click(await pick(session, recipe.login.submit)), o, true);
  if (await isSignedIn(session, recipe, snap)) return true;
  if (opts.stay) return false;
  snap = await meet(session, recipe, await session.goto(recipe.pages[0].url), o, false);
  return isSignedIn(session, recipe, snap);
}

export interface ReadResult {
  records: RawRecord[];
  missing: string[];
  pages: number;
}

const specs = (fields: Record<string, { selector: string; attr?: string }>) => Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, { selector: f.selector, attr: f.attr }]));

async function readPage(session: BrowserSession, page: RecipePage, snap: Snapshot): Promise<PageRead> {
  if (page.fields) {
    const values: Record<string, string | null> = {};
    for (const [k, f] of Object.entries(page.fields)) {
      const spec = { selector: f.selector, attr: f.attr };
      values[k] = chooseText(session.readAll ? await session.readAll(spec) : [await session.read(spec)], f, f.pageText ? visibleText(snap) : '');
    }
    return { values };
  }
  return { items: await session.readList(page.list!.item, { ...specs(page.list!.fields), ...(page.list!.skip ? { [ITEM_TEXT]: { selector: ':scope' } } : {}) }) };
}

const gone = (s: Snapshot) => s.status === 404 || s.status === 410;

/**
 * Opens an account page. When the site has moved it (404), the page the sign-in led to is used instead, then wherever the
 * sign-in address leads a signed-in member: both usually show the balance. Null when neither is an account page.
 */
async function openPage(session: BrowserSession, recipe: Recipe, page: RecipePage, landing: string, o: RecipeRunOptions): Promise<Snapshot | null> {
  const snap = await meet(session, recipe, await session.goto(page.url), o, false);
  if (await isSignedIn(session, recipe, snap)) return snap;
  if (!gone(snap)) throw new SyncSignalError('SESSION_EXPIRED', 'signed out during the run');
  // an offers or cards list is not on the landing page: only single values are looked for there
  if (!page.fields) return null;
  for (const url of new Set([landing, recipe.login.url])) {
    if (url === page.url || !/^https?:/.test(url)) continue;
    const s = await meet(session, recipe, await session.goto(url), o, false);
    if (!gone(s) && (await isSignedIn(session, recipe, s))) return s;
  }
  return null;
}

/** Reads the recipe's pages (the first always; others when no hint or hinted). */
export async function readPages(session: BrowserSession, recipe: Recipe, o: RecipeRunOptions): Promise<ReadResult> {
  const hint = o.hintFields ?? [];
  // the first page's group (pages may share a name, for example cards and credits on one page) is always read
  const first = recipe.pages[0].name;
  const pages = recipe.pages.filter((p) => p.name === first || !hint.length || hint.includes(p.name));
  const out: ReadResult = { records: [], missing: [], pages: 0 };
  let at: string | null = null;
  let snap: Snapshot | null = null;
  // where the sign-in ended
  const landing = (await session.snapshot()).url;
  for (const page of pages) {
    // several record kinds can come from one page: open it once
    if (page.url !== at) {
      snap = await openPage(session, recipe, page, landing, o);
      at = page.url;
    }
    if (!snap) {
      if (!page.optional) out.missing.push(`${page.name} (page not found)`);
      continue;
    }
    const r = recordsFromPage(page, await readPage(session, page, snap), o.now);
    out.pages++;
    out.records.push(...r.records);
    if (!page.optional) out.missing.push(...r.missing);
  }
  if (!out.records.length && out.missing.length) throw new SyncSignalError('UNAVAILABLE', `Recipe needs teaching: ${out.missing.slice(0, 4).join(', ')} not found`);
  return out;
}

/** Adds one approved offer with the offer's own button, then reads the page again to confirm. */
export async function addOffer(session: BrowserSession, recipe: Recipe, key: string, o: RecipeRunOptions): Promise<{ confirmed: boolean }> {
  const a = recipe.actions?.ADD_OFFER;
  const page = a && recipe.pages.find((p) => p.name === a.page && p.list);
  if (!a || !page) throw new Error(`${recipe.provider} has no ADD_OFFER action`);
  const keyField = page.list!.fields.externalKey;
  if (!keyField) throw new Error('the offers list needs an externalKey field');
  await meet(session, recipe, await session.goto(page.url), o, false);
  const after = await session.clickInItem(page.list!.item, { selector: keyField.selector, attr: keyField.attr }, key, a.button);
  if (!after) return { confirmed: false };
  await meet(session, recipe, after, o, false);
  const again = await meet(session, recipe, await session.goto(page.url), o, false);
  void again;
  const r = recordsFromPage(page, { items: await session.readList(page.list!.item, specs(page.list!.fields)) }, o.now);
  return { confirmed: r.records.some((x) => x.data.externalKey === key && x.data.state === 'ADDED') };
}
