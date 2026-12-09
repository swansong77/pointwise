/**
 * Auto-login (ADR-036): for an account whose member turned Auto-login on and stored the sign-in on their PointWise
 * server, the extension fetches it with a `loyalty:autologin` token and fills the program's own sign-in form in the
 * open tab. It never presses Sign in (the member does), never runs on a site other than the program's own (https,
 * same domain), and never keeps the sign-in: it is used once and dropped.
 */

export interface Credential {
  login: string;
  login2: string | null;
  login3: string | null;
  password: string;
  /** the program's site, from the catalog */
  site: string | null;
}

export type FetchFn = (url: string, init?: { headers?: Record<string, string> }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** The tab is the program's own site: https, and the host is the site or one of its subdomains. */
export function siteMatches(tabUrl: string | undefined, site: string | null): boolean {
  if (!tabUrl || !site) return false;
  let u: URL;
  try {
    u = new URL(tabUrl);
  } catch {
    return false;
  }
  const host = u.hostname.toLowerCase();
  const s = site.toLowerCase().replace(/^www\./, '');
  return u.protocol === 'https:' && (host === s || host.endsWith(`.${s}`));
}

/** Asks the member's PointWise server for the stored sign-in. Messages say what to do when it is refused. */
export async function fetchCredential(server: string, token: string, accountId: string, fetchFn: FetchFn = fetch as unknown as FetchFn): Promise<{ ok: true; credential: Credential } | { ok: false; message: string }> {
  let r: Awaited<ReturnType<FetchFn>>;
  try {
    r = await fetchFn(`${server}/api/v1/loyalty/ingest/credential/${encodeURIComponent(accountId)}`, { headers: { authorization: `Bearer ${token}` } });
  } catch {
    return { ok: false, message: 'PointWise could not be reached.' };
  }
  if (r.status === 401) return { ok: false, message: 'This extension token cannot fill sign-ins. In PointWise, create an extension token with Auto-login and paste it in Settings.' };
  if (r.status === 403) return { ok: false, message: 'Auto-login is off for this account (or it is archived or set to Don’t update). Turn it on in the account’s edit form.' };
  if (r.status === 404) return { ok: false, message: 'No sign-in is stored for this account in PointWise.' };
  if (!r.ok) return { ok: false, message: `PointWise answered ${r.status}.` };
  const c = (await r.json()) as Credential;
  if (!c?.login || !c?.password) return { ok: false, message: 'PointWise sent no sign-in.' };
  return { ok: true, credential: c };
}

interface FieldLike {
  type?: string;
  disabled?: boolean;
  readOnly?: boolean;
  value: string;
  form?: unknown;
  offsetWidth?: number;
  offsetHeight?: number;
  getClientRects?: () => { length: number };
  dispatchEvent(e: unknown): boolean;
}
interface DocLike {
  querySelectorAll(sel: string): ArrayLike<FieldLike>;
}

/**
 * Runs inside the program's page (chrome.scripting.executeScript): finds the visible password field and the sign-in
 * field before it in the same form, and fills both the way typing would (so React and Angular pages see it).
 * Self-contained on purpose: Chrome serialises this function into the page.
 */
export function fillLoginForm(login: string, password: string, doc?: DocLike): { filled: boolean; reason?: string } {
  const d = doc ?? (globalThis as unknown as { document: DocLike }).document;
  const shown = (i: FieldLike) => !i.disabled && !i.readOnly && i.type !== 'hidden' && ((i.offsetWidth ?? 0) > 0 || (i.offsetHeight ?? 0) > 0 || (i.getClientRects?.().length ?? 0) > 0);
  const inputs = Array.from(d.querySelectorAll('input')).filter(shown);
  const pw = inputs.find((i) => i.type === 'password');
  if (!pw) return { filled: false, reason: 'No sign-in form is showing on this page.' };
  const before = inputs.slice(0, inputs.indexOf(pw)).filter((i) => ['text', 'email', 'tel', '', undefined].includes(i.type) && (!pw.form || i.form === pw.form));
  const user = before[before.length - 1];
  const put = (el: FieldLike, v: string) => {
    const proto = Object.getPrototypeOf(el) as object | null;
    const setter = proto ? Object.getOwnPropertyDescriptor(proto, 'value')?.set : undefined;
    if (setter) setter.call(el, v);
    else el.value = v;
    const Ev = (globalThis as unknown as { Event: new (t: string, o: { bubbles: boolean }) => unknown }).Event;
    el.dispatchEvent(new Ev('input', { bubbles: true }));
    el.dispatchEvent(new Ev('change', { bubbles: true }));
  };
  if (user) put(user, login);
  put(pw, password);
  return user ? { filled: true } : { filled: true, reason: 'Only the password field was found; type the sign-in name yourself.' };
}

export interface AutoFillDeps {
  fetchFn?: FetchFn;
  /** chrome.scripting.executeScript with args */
  run(tabId: number, login: string, password: string): Promise<{ filled: boolean; reason?: string } | undefined>;
}

/** The whole flow for the panel's "Fill sign-in" button. */
export async function autoFill(server: string, token: string, accountId: string, tab: { id?: number; url?: string } | undefined, deps: AutoFillDeps): Promise<{ ok: boolean; message: string }> {
  if (!tab?.id) return { ok: false, message: 'Open the program’s sign-in page in this tab first.' };
  const got = await fetchCredential(server, token, accountId, deps.fetchFn);
  if (!got.ok) return got;
  let { credential } = got;
  if (!siteMatches(tab.url, credential.site)) return { ok: false, message: `This tab is not ${credential.site ?? 'the program’s site'} over https, so the sign-in was not filled.` };
  const res = await deps.run(tab.id, credential.login, credential.password).catch(() => undefined);
  // drop the sign-in as soon as it has been used
  credential = { ...credential, login: '', password: '' };
  void credential;
  if (!res?.filled) return { ok: false, message: res?.reason ?? 'The sign-in form could not be filled on this page.' };
  return { ok: true, message: res.reason ?? 'Filled. Check it and press the site’s Sign in button.' };
}
