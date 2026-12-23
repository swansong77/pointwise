import { RecipeConnector, RunnerBridge, RunnerResult, RunnerResultSchema } from '../../src/connectors/agent/recipe.connector';
import { BrowserSession, ReadSpec, Snapshot } from '../../src/connectors/agent/browser';
import { StoredCookie } from '../../src/connectors/agent/driver';
import { chooseText, ITEM_TEXT, parseDate, parseRecipe, parseValue, Recipe, RECIPE_SCHEMA, recordsFromPage, RecipePage } from '../../src/connectors/agent/recipe';
import { addOffer, ensureSignedIn, HumanHelp, isSignedIn, onAccountPage, pick, readPages } from '../../src/connectors/agent/recipe-run';
import { RawRecord, SyncSignalError } from '../../src/core/types';
import { testContext } from '../support/context';

const B = 'https://program.example';

function recipe(over: Partial<Recipe> = {}): Recipe {
  return parseRecipe({
    schema: RECIPE_SCHEMA,
    provider: 'TEST_PROGRAM',
    service: 'loyaltysync',
    name: 'Test Program',
    hosts: ['program.example'],
    defaultEngine: 'HEADLESS',
    verified: true,
    source: 'starter',
    termsNote: 'fixture',
    login: { url: `${B}/login`, username: '#user', password: '#pass', submit: '#go', mfa: { code: '#code', submit: '#verify' }, signedIn: { selector: '#me' } },
    pages: [
      { name: 'balance', url: `${B}/account`, record: 'BALANCE', fields: { balance: { selector: '#points', parse: 'number' }, expiresAt: { selector: '#exp', parse: 'date', optional: true } } },
      { name: 'balance', url: `${B}/account`, record: 'STATUS', optional: true, fields: { level: { selector: '#tier' } } },
      { name: 'certificates', url: `${B}/certs`, record: 'CERTIFICATE', optional: true, constants: { category: 'FREE_NIGHT' }, list: { item: 'li.cert', fields: { name: { selector: ':scope' }, expiresAt: { selector: '.exp', parse: 'date', optional: true } } } },
      { name: 'offers', url: `${B}/offers`, record: 'OFFER', optional: true, constants: { cardKey: 'c1' }, list: { item: 'li.offer', fields: { externalKey: { selector: ':scope', attr: 'data-id' }, merchant: { selector: 'h3' }, state: { selector: 'button', map: { added: 'ADDED', add: 'AVAILABLE' } } } } },
    ],
    actions: { ADD_OFFER: { page: 'offers', button: 'button' } },
    ...over,
  });
}

/** A fake program site: pages by address, values by selector, a sign-in that may ask for MFA or a CAPTCHA. */
class FakeSite {
  signedIn = false;
  mode: 'normal' | 'mfa' | 'captcha' | 'captcha-later' = 'normal';
  typed: Record<string, string> = {};
  url = 'about:blank';
  gotos: string[] = [];
  logins = 0;
  added = new Set<string>();
  waitingMfa = false;
  values: Record<string, Record<string, string | null>> = {
    [`${B}/account`]: { '#points': '485,000 points', '#exp': 'Expires Dec 31, 2027', '#tier': 'Diamond' },
  };
  lists: Record<string, Array<Record<string, string | null>>> = {
    [`${B}/certs`]: [{ name: 'Free Night Reward', expiresAt: '03/15/2027' }],
  };

  html(): string {
    if (this.mode === 'captcha' && this.url.startsWith(`${B}/login`)) return '<div class="g-recaptcha"></div>';
    if (this.mode === 'captcha-later' && this.url === `${B}/certs`) return '<div class="cf-turnstile"></div>';
    if (this.waitingMfa) return '<form data-mfa>Enter the code we sent</form>';
    if (this.url.startsWith(`${B}/login`)) return '<form><input id="user"><input id="pass" type="password"><button id="go">Sign in</button></form>';
    return this.signedIn ? '<nav id="me">You</nav>' : '<p>Please sign in</p>';
  }

  session(): BrowserSession {
    const snap = (): Snapshot => ({ url: this.url, status: 200, html: this.html() });
    const offers = () => [
      { externalKey: 'o1', merchant: 'Coffee', state: this.added.has('o1') ? 'Added' : 'Add' },
      { externalKey: 'o2', merchant: 'Books', state: this.added.has('o2') ? 'Added' : 'Add' },
    ];
    return {
      goto: async (url) => {
        this.gotos.push(url);
        this.url = !this.signedIn && !url.startsWith(`${B}/login`) ? `${B}/login?next=1` : url;
        return snap();
      },
      fill: async (sel, v) => {
        this.typed[sel] = v;
      },
      click: async (sel) => {
        if (sel === '#go') {
          this.logins++;
          if (this.typed['#user'] !== 'me' || this.typed['#pass'] !== 'pw') return snap();
          if (this.mode === 'mfa') this.waitingMfa = true;
          else {
            this.signedIn = true;
            this.url = `${B}/account`;
          }
        }
        if (sel === '#verify' && this.typed['#code'] === '123456') {
          this.waitingMfa = false;
          this.signedIn = true;
          this.url = `${B}/account`;
        }
        return snap();
      },
      exists: async (sel) => sel === '#me' && this.signedIn && !this.url.startsWith(`${B}/login`),
      read: async (s: ReadSpec) => this.values[this.url]?.[s.selector] ?? null,
      readList: async (item) => (item === 'li.offer' ? offers() : item === 'li.cert' ? (this.lists[this.url] ?? []) : []),
      clickInItem: async (_item, _k, key) => {
        if (!['o1', 'o2'].includes(key)) return null;
        this.added.add(key);
        return snap();
      },
      snapshot: async () => snap(),
      cookies: async (): Promise<StoredCookie[]> => (this.signedIn ? [{ name: 'sid', value: 'x', domain: 'program.example', expires: Date.now() / 1000 + 3600 }] : []),
      setCookies: async (c) => {
        if (c.some((x) => x.name === 'sid')) this.signedIn = true;
      },
      close: async () => undefined,
    };
  }
}

const sig = async (p: Promise<unknown>, s: string) => {
  const e = await p.catch((x) => x);
  expect(e).toBeInstanceOf(SyncSignalError);
  expect((e as SyncSignalError).signal).toBe(s);
  return e as SyncSignalError;
};

describe('recipe format', () => {
  it('accepts a full recipe and fills the defaults', () => {
    const r = recipe();
    expect(r.prohibited).toBe(false);
    expect(r.pages[0].fields!.balance.optional).toBe(false);
    expect(r.pages[0].fields!.balance.parse).toBe('number');
  });

  it('refuses pages on other hosts, a page with fields and a list, and ADD_OFFER without its list page', () => {
    expect(() => recipe({ pages: [{ name: 'b', url: 'https://evil.example/x', record: 'BALANCE', optional: false, fields: { balance: { selector: '#p', parse: 'number', optional: false } } }] })).toThrow(/evil.example is not one of its hosts/);
    expect(() => parseRecipe({ ...recipe(), pages: [{ name: 'b', url: `${B}/a`, record: 'BALANCE', fields: { a: { selector: 'x' } }, list: { item: 'li', fields: {} } }] })).toThrow(/either fields or a list/);
    expect(() => parseRecipe({ ...recipe(), actions: { ADD_OFFER: { page: 'nope', button: 'b' } } })).toThrow(/ADD_OFFER needs a list page/);
    expect(() => parseRecipe({ ...recipe(), provider: 'lower' })).toThrow(/provider/);
    expect(() => parseRecipe({ ...recipe(), login: { ...recipe().login, signedIn: {} } })).toThrow(/signedIn needs/);
  });

  it('parses numbers, money, percentages, dates and yes/no the way account pages show them', () => {
    const f = (parse: 'number' | 'money' | 'date' | 'percent' | 'boolean' | 'text', extra = {}) => ({ selector: 'x', parse, optional: false, ...extra });
    expect(parseValue('485,000 points', f('number'))).toBe(485000);
    expect(parseValue('1.234.567 Meilen', f('number'))).toBe(1234567);
    expect(parseValue('no digits', f('number'))).toBeNull();
    expect(parseValue('$1,234.56 back', f('money'))).toBe(123456);
    expect(parseValue('$15', f('money'))).toBe(1500);
    expect(parseValue('nothing', f('money'))).toBeNull();
    expect(parseValue('Earn 5% back', f('percent'))).toBe(500);
    expect(parseValue('none', f('percent'))).toBeNull();
    expect(parseValue('Enrolled', f('boolean'))).toBe(true);
    expect(parseValue('Enroll', f('boolean'))).toBe(false);
    expect(parseValue('maybe', f('boolean'))).toBeNull();
    expect(parseValue('  Gold  Elite ', f('text'))).toBe('Gold Elite');
    expect(parseValue('', f('text'))).toBeNull();
    expect(parseValue(null, f('text'))).toBeNull();
    expect(parseValue('Status: Diamond through 2027', f('text', { regex: 'Status: (\\w+)' }))).toBe('Diamond');
    expect(parseValue('Status unknown', f('text', { regex: 'Status: (\\w+)' }))).toBeNull();
    expect(parseValue('Added to Card', f('text', { map: { added: 'ADDED', add: 'AVAILABLE' } }))).toBe('ADDED');
    expect(parseDate('2027-03-15')).toBe('2027-03-15');
    expect(parseDate('3/15/27')).toBe('2027-03-15');
    expect(parseDate('Expires Mar 15, 2027')).toBe('2027-03-15');
    expect(parseDate('15 March 2027')).toBe('2027-03-15');
    expect(parseDate('Feb 30, 2027')).toBeNull();
    expect(parseDate('soon')).toBeNull();
  });

  it('turns page reads into records, and reports what a broken selector left out', () => {
    const r = recipe();
    const now = new Date('2026-12-01T00:00:00Z');
    const bal = recordsFromPage(r.pages[0], { values: { balance: '12,000', expiresAt: null } }, now);
    expect(bal.records).toEqual([{ kind: 'BALANCE', data: { balance: 12000 }, observedAt: now }]);
    expect(recordsFromPage(r.pages[0], { values: { balance: null } }, now)).toEqual({ records: [], missing: ['balance.balance'] });
    const certs = recordsFromPage(r.pages[2], { items: [{ name: 'Free night', expiresAt: '1/2/2027' }, { name: null, expiresAt: null }] }, now);
    expect(certs.records).toEqual([{ kind: 'CERTIFICATE', data: { category: 'FREE_NIGHT', name: 'Free night', expiresAt: '2027-01-02' }, observedAt: now }]);
    expect(certs.missing).toEqual(['certificates.name']);
    const required: RecipePage = { ...r.pages[2], optional: false };
    expect(recordsFromPage(required, { items: [] }, now).missing).toEqual(['certificates.items']);
    expect(recordsFromPage(r.pages[2], { items: [] }, now).missing).toEqual([]);
  });
});

describe('reading values the way real account pages show them', () => {
  const f = (parse: 'number' | 'unsigned-number' | 'money' | 'text', extra = {}) => ({ selector: 'x', parse, optional: false, ...extra });

  it('keeps numbers next to each other apart, and skips dates, percentages and masked numbers', () => {
    expect(parseValue('12,345 10 nights', f('number'))).toBe(12345);
    expect(parseValue('12,345 200 bonus', f('unsigned-number'))).toBe(12345);
    expect(parseValue('1 234 567 miles', f('number'))).toBe(1234567);
    expect(parseValue('As of 12/01/2026: 45,000', f('number'))).toBe(45000);
    expect(parseValue('As of Dec 1, 2026 45,000', f('number'))).toBe(45000);
    expect(parseValue('Card ••••1234 · 8,000 points', f('unsigned-number'))).toBe(8000);
    expect(parseValue('10% bonus on 500', f('number'))).toBe(500);
    expect(parseValue('-1,200', f('number'))).toBe(-1200);
    expect(parseValue('1234.56', f('unsigned-number'))).toBeNull();
    expect(parseValue('12,345 points ($61)', f('unsigned-number'))).toBeNull();
    expect(parseValue('-$5.25', f('money'))).toBe(-525);
  });

  it('maps states by the longest word, in whatever order the database returned the map', () => {
    // Postgres jsonb sorts keys by length: "add" comes back before "added"
    const map = { add: 'AVAILABLE', used: 'USED', added: 'ADDED', activate: 'AVAILABLE', activated: 'ADDED', 'not added': 'AVAILABLE' };
    expect(['Added', 'Add', 'Activated', 'Activate', 'Not added', 'Used'].map((s) => parseValue(s, f('text', { map })))).toEqual(['ADDED', 'AVAILABLE', 'ADDED', 'AVAILABLE', 'AVAILABLE', 'USED']);
  });

  it('names a tier as a whole word, the longest one, and not a label or a tier still to reach', () => {
    const t = (s: string) => parseValue(s, f('text', { oneOf: ['Member', 'Gold', 'Platinum', 'Platinum Pro', 'Titanium Elite'] }));
    expect(t('Platinum Pro')).toBe('Platinum Pro');
    expect(t('PLATINUM member')).toBe('Platinum');
    expect(t('Member since 2011 · Titanium Elite')).toBe('Titanium Elite');
    expect(t('10 nights to Platinum. You are Gold')).toBe('Gold');
    expect(t('Next tier: Platinum')).toBeNull();
    expect(t('Goldman')).toBeNull();
    expect(t('Member number 123')).toBeNull();
  });

  it('takes the first element that parses, and the page text only when none does', () => {
    const bal = f('unsigned-number', { pageText: ['available points:? [\\d,]+'] });
    expect(chooseText(['Points balance', '', null, '12,345'], bal)).toBe('12,345');
    expect(chooseText(['a long panel '.repeat(10) + '99', '12,345'], bal)).toBe('12,345');
    expect(chooseText(['Points balance'], bal, 'Hello.  Available\npoints: 7,500 ')).toBe('Available points: 7,500');
    expect(chooseText(['Points balance'], bal, 'nothing here')).toBeNull();
    // a table of every tier says nothing about the member; one name repeated does
    const tier = f('text', { oneOf: ['Gold', 'Silver', 'Diamond'], pageText: ['your status: \\w+'] });
    expect(chooseText(['Silver', 'Gold', 'Diamond'], tier, '')).toBeNull();
    expect(chooseText(['Silver', 'Gold', 'Diamond'], tier, 'Your status: Gold')).toBe('Your status: Gold');
    expect(chooseText(['Gold', 'Diamond'], tier)).toBe('Gold'); // the member's tier, then the next one
    expect(chooseText(['Gold', 'Gold member'], tier)).toBe('Gold');
  });

  it('leaves out list items the recipe skips, without calling the list broken', () => {
    const page: RecipePage = { name: 'c', url: `${B}/a`, record: 'CARD', optional: false, list: { item: 'li', skip: 'checking', fields: { product: { selector: 'h2', parse: 'text', optional: false } } } };
    const r = recordsFromPage(page, { items: [{ product: 'Everyday', [ITEM_TEXT]: 'Everyday\nChecking' }, { product: 'Gold', [ITEM_TEXT]: 'Gold Card' }] }, new Date());
    expect(r.records.map((x) => x.data)).toEqual([{ product: 'Gold' }]);
    expect(recordsFromPage(page, { items: [{ product: 'E', [ITEM_TEXT]: 'Checking' }] }, new Date())).toEqual({ records: [], missing: [] });
  });
});

describe('an account address the site no longer has (404)', () => {
  const now = new Date();
  /** signed in or not, `/account` is gone; signing in leads to `/home`, which shows the balance */
  const moved = (signedIn: boolean, home = true) => {
    let url = `${B}/home`;
    const gotos: string[] = [];
    const snap = (): Snapshot => ({ url, status: url === `${B}/account` || (!home && url === `${B}/home`) ? 404 : 200, html: '' });
    const s = {
      goto: async (u: string) => (gotos.push((url = u)), snap()),
      snapshot: async () => snap(),
      exists: async (sel: string) => sel === '#me' && signedIn && snap().status === 200,
      read: async (x: ReadSpec) => (url === `${B}/home` && x.selector === '#points' ? '9,000' : null),
      readList: async () => [],
    } as unknown as BrowserSession;
    return { s, gotos };
  };

  it('is not a signed-in page', async () => {
    const m = moved(false);
    await m.s.goto(`${B}/account`);
    expect(await isSignedIn(m.s, recipe())).toBe(false);
    await sig(ensureSignedIn(moved(false).s, recipe(), { now }), 'SESSION_EXPIRED');
  });

  it('reads the page the sign-in led to instead, and says so when there is none', async () => {
    const m = moved(true);
    const out = await readPages(m.s, { ...recipe(), pages: [recipe().pages[0]] }, { now });
    expect(out.records[0].data).toEqual({ balance: 9000 });
    expect(m.gotos).toEqual([`${B}/account`, `${B}/home`]);
    const e = await sig(readPages(moved(true, false).s, { ...recipe(), pages: [recipe().pages[0]] }, { now }), 'UNAVAILABLE');
    expect(e.message).toMatch(/balance|page not found/);
  });

  it('does not fill in a sign-in form when the sign-in address shows the member signed in', async () => {
    const m = moved(true);
    expect(await ensureSignedIn(m.s, recipe(), { credentials: { username: 'me', password: 'pw' }, now })).toBe('LOGIN');
  });
});

describe('running a recipe (headless)', () => {
  const now = new Date();

  it('signs in with the credential, reads every page, and opens a shared page once', async () => {
    const site = new FakeSite();
    const s = site.session();
    const logins: boolean[] = [];
    expect(await ensureSignedIn(s, recipe(), { credentials: { username: 'me', password: 'pw' }, now, onLogin: async (ok) => void logins.push(ok) })).toBe('LOGIN');
    expect(logins).toEqual([true]);
    site.gotos = [];
    const out = await readPages(s, recipe(), { now });
    expect(out.records.map((x) => x.kind)).toEqual(['BALANCE', 'STATUS', 'CERTIFICATE', 'OFFER', 'OFFER']);
    expect(out.records[0].data).toEqual({ balance: 485000, expiresAt: '2027-12-31' });
    expect(site.gotos).toEqual([`${B}/account`, `${B}/certs`, `${B}/offers`]);
  });

  it('reuses a session without signing in, and reads only hinted pages besides the first', async () => {
    const site = new FakeSite();
    site.signedIn = true;
    const s = site.session();
    expect(await ensureSignedIn(s, recipe(), { now })).toBe('SESSION');
    expect(site.logins).toBe(0);
    site.gotos = [];
    await readPages(s, recipe(), { now, hintFields: ['certificates'] });
    expect(site.gotos).toEqual([`${B}/account`, `${B}/certs`]);
  });

  it('stops on a wrong password, with no credential, on a CAPTCHA, and on MFA without a code', async () => {
    const r = recipe();
    const fails: boolean[] = [];
    await sig(ensureSignedIn(new FakeSite().session(), r, { credentials: { username: 'me', password: 'wrong' }, now, onLogin: async (ok) => void fails.push(ok) }), 'LOGIN_FAILED');
    expect(fails).toEqual([false]);
    await sig(ensureSignedIn(new FakeSite().session(), r, { now }), 'SESSION_EXPIRED');
    const cap = new FakeSite();
    cap.mode = 'captcha';
    await sig(ensureSignedIn(cap.session(), r, { credentials: { username: 'me', password: 'pw' }, now }), 'CAPTCHA');
    const mfa = new FakeSite();
    mfa.mode = 'mfa';
    await sig(ensureSignedIn(mfa.session(), r, { credentials: { username: 'me', password: 'pw' }, now }), 'MFA_REQUIRED');
  });

  it('submits an MFA code only when the member typed one into an approval', async () => {
    const site = new FakeSite();
    site.mode = 'mfa';
    expect(await ensureSignedIn(site.session(), recipe(), { credentials: { username: 'me', password: 'pw' }, mfaCode: '123456', now })).toBe('LOGIN');
    expect(site.typed['#code']).toBe('123456');
  });

  it('stops when a later page pushes back, and when a host leaves the recipe', async () => {
    const site = new FakeSite();
    site.signedIn = true;
    site.mode = 'captcha-later';
    await sig(readPages(site.session(), recipe(), { now }), 'CAPTCHA');
    const s = new FakeSite();
    s.signedIn = true;
    const sess = s.session();
    const away = { ...sess, goto: async () => ({ url: 'https://elsewhere.example/', status: 200, html: '' }) };
    await sig(readPages(away, recipe(), { now }), 'ACCESS_DENIED');
  });

  it('says the recipe needs teaching when nothing could be read', async () => {
    const site = new FakeSite();
    site.signedIn = true;
    site.values[`${B}/account`] = {};
    const e = await sig(readPages(site.session(), { ...recipe(), pages: [recipe().pages[0]] }, { now }), 'UNAVAILABLE');
    expect(e.message).toMatch(/Recipe needs teaching: balance.balance/);
  });

  it('adds one offer with its own button and confirms it on the page', async () => {
    const site = new FakeSite();
    site.signedIn = true;
    expect(await addOffer(site.session(), recipe(), 'o2', { now })).toEqual({ confirmed: true });
    expect([...site.added]).toEqual(['o2']);
    expect(await addOffer(site.session(), recipe(), 'missing', { now })).toEqual({ confirmed: false });
    await expect(addOffer(site.session(), { ...recipe(), actions: undefined }, 'o1', { now })).rejects.toThrow(/no ADD_OFFER/);
  });
});

describe('running a recipe in the member\'s own browser (human help)', () => {
  const now = new Date();

  it('never types a password: the member signs in in the window and the run continues', async () => {
    const site = new FakeSite();
    const s = site.session();
    const asked: string[] = [];
    const human: HumanHelp = {
      async wait(reason, _msg, done) {
        asked.push(reason);
        site.signedIn = true; // the member signs in
        site.url = `${B}/account`;
        return done();
      },
    };
    const logins: boolean[] = [];
    expect(await ensureSignedIn(s, recipe(), { human, now, onLogin: async (ok) => void logins.push(ok) })).toBe('LOGIN');
    expect(asked).toEqual(['SIGN_IN']);
    expect(site.typed).toEqual({});
    expect(logins).toEqual([true]);
  });

  it('asks the member to complete a CAPTCHA, and stops when they do not', async () => {
    const site = new FakeSite();
    site.signedIn = true;
    site.mode = 'captcha-later';
    const solved: HumanHelp = {
      async wait(reason, _m, done) {
        expect(reason).toBe('CAPTCHA');
        site.mode = 'normal';
        return done();
      },
    };
    expect((await readPages(site.session(), recipe(), { human: solved, now })).records.length).toBeGreaterThan(0);
    site.mode = 'captcha-later';
    await sig(readPages(site.session(), recipe(), { human: { wait: async () => false }, now }), 'CAPTCHA');
    await sig(ensureSignedIn(new FakeSite().session(), recipe(), { human: { wait: async () => false }, now }), 'SESSION_EXPIRED');
  });

  it('fills in the saved sign-in when the member asked for it, without asking them', async () => {
    const site = new FakeSite();
    const asked: string[] = [];
    const logins: boolean[] = [];
    const human: HumanHelp = { wait: async (reason) => (asked.push(reason), false) };
    expect(await ensureSignedIn(site.session(), recipe(), { human, credentials: { username: 'me', password: 'pw' }, now, onLogin: async (ok) => void logins.push(ok) })).toBe('LOGIN');
    expect(asked).toEqual([]);
    expect(logins).toEqual([true]);
    expect(site.logins).toBe(1);
  });

  it('a verification code still waits for the member, after the sign-in was filled in', async () => {
    const site = new FakeSite();
    site.mode = 'mfa';
    const asked: string[] = [];
    const human: HumanHelp = {
      async wait(reason, _m, done) {
        asked.push(reason);
        site.waitingMfa = false; // the member types the code in the window
        site.signedIn = true;
        site.url = `${B}/account`;
        return done();
      },
    };
    expect(await ensureSignedIn(site.session(), recipe(), { human, credentials: { username: 'me', password: 'pw' }, now })).toBe('LOGIN');
    expect(asked).toEqual(['MFA']);
  });

  it('when the filled-in sign-in does not end signed in, the window stays where the site left it and the member finishes', async () => {
    const site = new FakeSite();
    const messages: string[] = [];
    const logins: boolean[] = [];
    let gotosAtWait: string[] = [];
    const human: HumanHelp = {
      async wait(reason, msg, done) {
        messages.push(`${reason}: ${msg}`);
        gotosAtWait = [...site.gotos];
        site.signedIn = true;
        site.url = `${B}/account`;
        return done();
      },
    };
    expect(await ensureSignedIn(site.session(), recipe(), { human, credentials: { username: 'me', password: 'wrong' }, now, onLogin: async (ok) => void logins.push(ok) })).toBe('LOGIN');
    expect(site.logins).toBe(1); // submitted once, never again
    expect(messages).toEqual([expect.stringMatching(/^SIGN_IN: Finish signing in to .+ it may want to confirm it is you/)]);
    // nothing was opened after the submit: a verification step the site shows next would have been abandoned
    expect(gotosAtWait[gotosAtWait.length - 1]).toMatch(/\/login/);
    expect(logins).toEqual([true]);
  });
});

describe('RecipeConnector', () => {
  const model = {
    validate: (raw: RawRecord[]) => ({ ok: raw, rejected: [] }),
    normalize: (provider: string, raw: RawRecord[]) => raw.map((r) => ({ provider, entity: 'ACCOUNT', field: r.kind, value: r.data, rule: 'recipe', ruleConfidence: 90, observedAt: r.observedAt })),
  };
  const result = (over: Partial<RunnerResult> = {}): RunnerResult => RunnerResultSchema.parse(over);

  it('describes itself: actions, engines, and the recipe it runs', () => {
    const c = new RecipeConnector(recipe(), model, ['HOTEL'], { headless: null, runner: null }, { ADD_OFFER: 'ADD_OFFERS' });
    expect(c.meta).toMatchObject({ provider: 'TEST_PROGRAM', tier: 'AGENT', actions: ['ADD_OFFER'], engines: ['LOCAL', 'HEADLESS'], defaultEngine: 'HEADLESS', recipe: { verified: true, source: 'starter', prohibited: false } });
    expect(c.engineFor({})).toBe('HEADLESS');
    expect(c.engineFor({ engine: 'LOCAL' })).toBe('LOCAL');
  });

  it('LOCAL: connects with consent only and hands reads and actions to the runner', async () => {
    const calls: string[] = [];
    let next = result({ records: [{ kind: 'BALANCE', data: { balance: 5, expiresAt: null } }], signedIn: true, missing: ['balance.expiresAt'] });
    const runner: RunnerBridge = {
      run: async (_ctx, r, spec) => {
        calls.push(`${r.provider}:${spec.kind}:${spec.hintFields.join(',')}:${spec.action?.key ?? ''}`);
        return next;
      },
    };
    const c = new RecipeConnector(recipe(), model, ['HOTEL'], { headless: null, runner }, { ADD_OFFER: 'ADD_OFFERS' });
    const ctx = testContext(undefined, { engine: 'LOCAL', hintFields: ['certificates'], permissions: ['ADD_OFFERS'] });
    expect(await c.connect(ctx, {})).toEqual({ runner: 'local' });
    expect(ctx.vaultRefs).toEqual({ runner: 'local' });
    expect(await c.authenticate(ctx, 'SESSION')).toEqual({ step: 'SESSION', sessionExpiresAt: null });
    const raw = await c.sync(ctx, null);
    expect(raw).toEqual([{ kind: 'BALANCE', data: { balance: 5 }, observedAt: ctx.now }]);
    expect(ctx.rec.logins).toEqual([true]);
    expect(ctx.rec.audits).toContainEqual(['RECIPE', 'INCOMPLETE']);
    next = result({ confirmed: true });
    expect(await c.act(ctx, { type: 'ADD_OFFER', key: 'o1' })).toEqual({ confirmed: true });
    expect(calls).toEqual(['TEST_PROGRAM:READ:certificates:', 'TEST_PROGRAM:ACTION::o1']);
    next = result({ signal: 'CAPTCHA', message: 'not completed' });
    await sig(c.sync(ctx, null), 'CAPTCHA');
    await c.disconnect(ctx);
  });

  it('refuses an action the member did not allow, and engines the service does not have', async () => {
    const c = new RecipeConnector(recipe(), model, ['HOTEL'], { headless: null, runner: null }, { ADD_OFFER: 'ADD_OFFERS' });
    await expect(c.act(testContext(undefined, { engine: 'LOCAL' }), { type: 'ADD_OFFER', key: 'o1' })).rejects.toThrow(/has not allowed ADD_OFFERS/);
    await expect(c.act(testContext(), { type: 'REMOVE', key: 'o1' })).rejects.toThrow(/no REMOVE action/);
    await sig(c.sync(testContext(undefined, { engine: 'LOCAL' }), null), 'UNAVAILABLE');
    await sig(c.authenticate(testContext(), 'LOGIN'), 'UNAVAILABLE');
    await expect(c.connect(testContext(), { username: 'me' })).rejects.toThrow(/username and password/);
  });

  it('HEADLESS: signs in once with the vault credential, then reuses the saved session', async () => {
    const site = new FakeSite();
    const c = new RecipeConnector(recipe(), model, ['HOTEL'], { headless: async () => site.session(), runner: null }, { ADD_OFFER: 'ADD_OFFERS' });
    const ctx = testContext(undefined, { permissions: ['ADD_OFFERS'] });
    await c.connect(ctx, { username: 'me', password: 'pw' });
    await sig(c.authenticate(ctx, 'SESSION'), 'SESSION_EXPIRED');
    await sig(c.authenticate(ctx, 'REFRESH'), 'SESSION_EXPIRED');
    await c.authenticate(ctx, 'LOGIN');
    expect(ctx.rec.logins).toEqual([true]);
    expect(ctx.vaultRefs.session).toBeTruthy();
    expect((await c.sync(ctx, null)).length).toBe(5);
    expect(await c.act(ctx, { type: 'ADD_OFFER', key: 'o1' })).toEqual({ confirmed: true });
    await c.release(ctx);
    // a new run: a fresh browser, the saved cookies, no sign-in
    site.signedIn = false;
    const before = site.logins;
    const ctx2 = testContext(ctx.vault, { vaultRefs: { ...ctx.vaultRefs } });
    await c.authenticate(ctx2, 'SESSION');
    expect(site.logins).toBe(before);
    expect(ctx2.rec.audits).toContainEqual(['SESSION_REFRESH', 'REUSED']);
    // the session is gone at the program
    site.signedIn = false;
    const fresh = new FakeSite();
    const c2 = new RecipeConnector(recipe(), model, ['HOTEL'], { headless: async () => ({ ...fresh.session(), setCookies: async () => undefined }), runner: null });
    await sig(c2.authenticate(testContext(ctx.vault, { vaultRefs: { ...ctx.vaultRefs } }), 'SESSION'), 'SESSION_EXPIRED');
    await sig(c2.authenticate(testContext(ctx.vault, { vaultRefs: {} }), 'LOGIN'), 'SESSION_EXPIRED');
  });

  it('only accepts plain values from a runner', () => {
    expect(RunnerResultSchema.safeParse({ records: [{ kind: 'BALANCE', data: { balance: { nested: 1 } } }] }).success).toBe(false);
    expect(RunnerResultSchema.safeParse({ records: [{ kind: 'PASSWORD', data: {} }] }).success).toBe(false);
    expect(RunnerResultSchema.safeParse({ signal: 'SOLVED' }).success).toBe(false);
    expect(RunnerResultSchema.parse({})).toEqual({ records: [], signal: null, message: null, signedIn: false, confirmed: false, missing: [] });
  });
});

describe('the live MFA wait (headless, the browser stays open)', () => {
  const now = new Date();

  it('asks for the code once, enters it in the same session, and carries on', async () => {
    const site = new FakeSite();
    site.mode = 'mfa';
    const asked: string[] = [];
    const s = site.session();
    expect(await ensureSignedIn(s, recipe(), { credentials: { username: 'me', password: 'pw' }, askCode: async (m) => (asked.push(m), '123456'), now })).toBe('LOGIN');
    expect(asked).toEqual([expect.stringMatching(/Test Program sent you a verification code/)]);
    expect(site.logins).toBe(1);
    expect(site.typed['#code']).toBe('123456');
    expect((await readPages(s, recipe(), { now })).records[0].data.balance).toBe(485000);
  });

  it('stops on MFA when no code comes, a wrong code is not retried, and a recipe without an MFA form never asks', async () => {
    const r = recipe();
    const a = new FakeSite();
    a.mode = 'mfa';
    await sig(ensureSignedIn(a.session(), r, { credentials: { username: 'me', password: 'pw' }, askCode: async () => null, now }), 'MFA_REQUIRED');
    const b = new FakeSite();
    b.mode = 'mfa';
    let n = 0;
    await sig(ensureSignedIn(b.session(), r, { credentials: { username: 'me', password: 'pw' }, askCode: async () => (n++, '000000'), now }), 'MFA_REQUIRED');
    expect(n).toBe(1);
    const c = new FakeSite();
    c.mode = 'mfa';
    let asked = false;
    await sig(ensureSignedIn(c.session(), { ...r, login: { ...r.login, mfa: undefined } }, { credentials: { username: 'me', password: 'pw' }, askCode: async () => ((asked = true), '123456'), now }), 'MFA_REQUIRED');
    expect(asked).toBe(false);
  });

  it('the connector passes the live wait to the headless sign-in', async () => {
    const site = new FakeSite();
    site.mode = 'mfa';
    const model = { validate: (raw: RawRecord[]) => ({ ok: raw, rejected: [] }), normalize: () => [] };
    const c = new RecipeConnector(recipe(), model, ['HOTEL'], { headless: async () => site.session(), runner: null });
    const ctx = testContext(undefined, { askCode: async () => '123456' });
    await c.connect(ctx, { username: 'me', password: 'pw' });
    await c.authenticate(ctx, 'LOGIN');
    expect(ctx.rec.logins).toEqual([true]);
  });
});

describe('SyncResult, its snapshot hash, and queue priorities', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { canonical, snapshotHash, SYNC_METHOD } = require('../../src/events/contract') as typeof import('../../src/events/contract');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { PRIORITY } = require('../../src/sync/scheduler.service') as typeof import('../../src/sync/scheduler.service');
  const base = {
    balances: { primary: 485000, pending: null, unit: 'POINTS' as const },
    eliteStatus: { tier: 'Diamond', progress: { nights: 40 }, expiresAt: '2027-12-31' },
    benefits: [
      { kind: 'FREE_NIGHT', name: 'Free Night', expiresAt: '2027-03-15', valueCents: null },
      { kind: 'COMPANION', name: 'Companion', expiresAt: null, valueCents: null },
    ],
  };

  it('hashes the content, not the key order or the order the page listed benefits in', () => {
    const shuffled = { benefits: [...base.benefits].reverse().map((b) => ({ valueCents: b.valueCents, name: b.name, expiresAt: b.expiresAt, kind: b.kind })), eliteStatus: { expiresAt: '2027-12-31', progress: { nights: 40 }, tier: 'Diamond' }, balances: { unit: 'POINTS' as const, pending: null, primary: 485000 } };
    expect(snapshotHash(shuffled)).toBe(snapshotHash(base));
    expect(snapshotHash(base)).toMatch(/^[a-f0-9]{64}$/);
    expect(snapshotHash({ ...base, balances: { ...base.balances, primary: 485001 } })).not.toBe(snapshotHash(base));
    expect(snapshotHash({ ...base, benefits: base.benefits.slice(1) })).not.toBe(snapshotHash(base));
    expect(canonical({ b: 1, a: [new Date('2027-01-01T00:00:00Z'), undefined] })).toBe('{"a":["2027-01-01T00:00:00.000Z",null],"b":1}');
  });

  it('names the pipeline after the tier, and a person waiting goes first in the queue', () => {
    expect(SYNC_METHOD).toEqual({ AGENT: 'SCRAPE', API: 'OAUTH', EMAIL: 'EMAIL' });
    expect(PRIORITY.MANUAL).toBe(1);
    expect(PRIORITY.RESUME).toBe(1);
    expect(PRIORITY.HINT).toBeLessThan(PRIORITY.SCHEDULED);
    expect(PRIORITY.SCHEDULED).toBe(10);
  });
});

describe('sign-in selectors with fallbacks', () => {
  const page = (present: string[]) => ({ visible: async (sel: string) => present.includes(sel), exists: async () => false }) as unknown as Parameters<typeof pick>[0];
  it('takes the first alternative with a visible match, in the order written', async () => {
    const sel = 'form:has(input[type="password"]) button[type="submit"] || button:has-text("Sign in") || button[type="submit"]';
    // TopCashback: the site search is the first submit button on the page; the form's own button wins
    expect(await pick(page(['form:has(input[type="password"]) button[type="submit"]', 'button[type="submit"]']), sel)).toBe('form:has(input[type="password"]) button[type="submit"]');
    // Bank of America, Wells Fargo, Citi: the sign-in button is not a submit button
    expect(await pick(page(['button:has-text("Sign in")', 'button[type="submit"]']), sel)).toBe('button:has-text("Sign in")');
    // nothing visible: the last alternative, so the error names a real selector
    expect(await pick(page([]), sel)).toBe('button[type="submit"]');
    // a plain selector is used as written
    expect(await pick(page(['#user']), '#user')).toBe('#user');
  });
});

describe('signed in without a sign-out link on the page', () => {
  const page = (url: string, has: string[]) => ({ snapshot: async () => ({ url, status: 200, html: '' }), exists: async (sel: string) => has.includes(sel), visible: async (sel: string) => has.includes(sel) }) as unknown as Parameters<typeof isSignedIn>[0];
  it('counts an account page with no sign-in form (Capital One keeps "sign out" in a closed menu)', async () => {
    const r = recipe();
    const acct = r.pages[0].url;
    expect(onAccountPage(r, acct)).toBe(true);
    expect(onAccountPage(r, `${acct}/details?x=1`)).toBe(true);
    expect(onAccountPage(r, `${B}/login`)).toBe(false);
    expect(onAccountPage(r, 'https://elsewhere.test/account')).toBe(false);
    expect(await isSignedIn(page(acct, []), r)).toBe(true);
    // the account address, but the site shows its sign-in form there: not signed in
    expect(await isSignedIn(page(acct, [r.login.password]), r)).toBe(false);
    // ...or only its username box (sites that ask for the username first)
    expect(await isSignedIn(page(acct, [r.login.username.split('||')[0].trim()]), r)).toBe(false);
    // the sign-in page: not signed in; a sign-out link anywhere: signed in
    expect(await isSignedIn(page(`${B}/login`, []), r)).toBe(false);
    expect(await isSignedIn(page(`${B}/login`, [r.login.signedIn.selector!]), r)).toBe(true);
  });
});
