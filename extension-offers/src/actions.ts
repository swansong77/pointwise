/**
 * What the Cards side panel and popup do with the browser and the member's PointWise server: settings, site access,
 * reading the open page, fetching a statement file from it, and the extension endpoints. Everything here runs on the
 * member's click; nothing runs on a timer.
 */
import { fetchFileScript, joinFrames, normalizeServer, pageAddScript, pageTextScript, type PageRead, statementLinksScript, tokenLooksValid, type AddRequest, type AddResult, type FetchedFile, type LinkCandidate } from './capture.js';
import type { CardsContext } from './household.js';
import { pickServer, serversFrom } from './common/servers.js';
import { MAX_FILE_BYTES, type Caught, type Watch } from './statements.js';
import type { LastOutcome } from './view-model.js';

export interface Tab {
  id?: number;
  url?: string;
  windowId?: number;
}

/** The parts of the browser extension API the pages use (no external type package needed). */
export interface ChromeApi {
  storage: { local: { get(k: string[]): Promise<Record<string, unknown>>; set(v: Record<string, unknown>): Promise<void> }; onChanged: { addListener(f: (changes: Record<string, unknown>) => void): void } };
  tabs: { query(q: { active: boolean; lastFocusedWindow?: boolean }): Promise<Tab[]>; update(id: number, o: { url: string }): Promise<Tab>; onActivated: { addListener(f: () => void): void }; onUpdated: { addListener(f: (id: number, info: { url?: string; status?: string }) => void): void } };
  scripting: { executeScript<T>(o: { target: { tabId: number; allFrames?: boolean }; func: (...a: never[]) => T; args?: unknown[] }): Promise<Array<{ result?: Awaited<T> }>> };
  permissions: { request(p: { origins: string[]; permissions?: string[] }): Promise<boolean>; contains(p: { origins: string[] }): Promise<boolean> };
  sidePanel?: { open(o: { windowId: number }): Promise<void> };
  windows: { getCurrent(): Promise<{ id?: number }> };
}

export const chromeApi = () => (globalThis as unknown as { chrome: ChromeApi }).chrome;

export interface ActivityEntry {
  memberId: string | null;
  issuerCode: string | null;
  issuerName: string;
  kind: 'statement' | 'credits' | 'offers';
  outcome: LastOutcome | 'SAVED' | 'NOTHING' | 'ENROLLED';
  message: string;
  walletCardId?: string;
  at: string;
}

export interface Saved {
  servers: string[];
  token: string;
  household: CardsContext | null;
  memberId: string | null;
  /** banks whose terms note the member has read */
  acked: string[];
  /** banks whose statements import without the preview when the match is clean */
  autoImport: Record<string, boolean>;
  activity: ActivityEntry[];
  watch: Watch | null;
  caught: Caught | null;
  /** persisted per-(member, issuer) active card choice */
  cardFor: Record<string, string>;
}

export async function loadSaved(): Promise<Saved & Record<string, unknown>> {
  const s = await chromeApi().storage.local.get(['server', 'servers', 'token', 'household', 'memberId', 'acked', 'autoImport', 'activity', 'watch', 'caught', 'notice', 'cardFor']);
  return {
    ...s,
    servers: serversFrom(s),
    token: typeof s.token === 'string' ? s.token : '',
    household: (s.household as CardsContext | undefined) ?? null,
    memberId: typeof s.memberId === 'string' ? s.memberId : null,
    acked: Array.isArray(s.acked) ? (s.acked as string[]) : [],
    autoImport: s.autoImport && typeof s.autoImport === 'object' ? (s.autoImport as Record<string, boolean>) : {},
    activity: Array.isArray(s.activity) ? (s.activity as ActivityEntry[]) : [],
    watch: (s.watch as Watch | undefined) ?? null,
    caught: (s.caught as Caught | undefined) ?? null,
    cardFor: s.cardFor && typeof s.cardFor === 'object' ? (s.cardFor as Record<string, string>) : {},
  };
}

/** Adds one line to Activity (newest first, at most 100 across members). */
export async function logActivity(e: Omit<ActivityEntry, 'at'>) {
  const s = await chromeApi().storage.local.get(['activity']);
  const list = [{ ...e, at: new Date().toISOString() }, ...((s.activity as ActivityEntry[]) ?? [])].slice(0, 100);
  await chromeApi().storage.local.set({ activity: list });
  return list;
}

/** The address to use now: the first of yours that answers (Tailscale https first, then LAN http). */
export async function activeServer(servers: string[]): Promise<string | null> {
  const s = await pickServer(servers);
  if (s) await chromeApi().storage.local.set({ server: s, activeServer: s });
  return s;
}

/** Asks for site access. Storage writes in `before` go first, in the same click, so they survive a popup closing. */
export async function askAccess(origins: string[], before: Record<string, unknown> = {}): Promise<boolean | 'error'> {
  if (Object.keys(before).length) void chromeApi().storage.local.set(before);
  try {
    if (await chromeApi().permissions.contains({ origins })) return true;
    return await chromeApi().permissions.request({ origins });
  } catch {
    return 'error';
  }
}

export const serverOrigins = (servers: string[]) => servers.map((s) => `${normalizeServer(s)}/*`);
export const bankOrigins = (domains: string[]) => domains.flatMap((d) => [`https://${d}/*`, `https://*.${d}/*`]);

export async function currentTab(): Promise<Tab | undefined> {
  const [tab] = await chromeApi().tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

/**
 * The open page's text: every frame of the tab reads itself (pageTextScript), and only frames on the bank's own
 * domains are kept, the top frame first. Also returns the page's path and counts of what was read, for the hint
 * PointWise gives when it finds nothing.
 */
export async function readPage(tabId: number, domains: string[]): Promise<ReturnType<typeof joinFrames>> {
  const res = await chromeApi().scripting.executeScript({ target: { tabId, allFrames: true }, func: pageTextScript });
  return joinFrames(res.map((r) => r.result as PageRead | undefined), domains);
}

export async function statementLinks(tabId: number): Promise<LinkCandidate[]> {
  const [res] = await chromeApi().scripting.executeScript({ target: { tabId }, func: statementLinksScript });
  return res?.result ?? [];
}

export async function fetchInTab(tabId: number, url: string): Promise<FetchedFile> {
  const [res] = await chromeApi().scripting.executeScript({ target: { tabId }, func: fetchFileScript as never, args: [url, MAX_FILE_BYTES] });
  return (res?.result as FetchedFile | undefined) ?? { ok: false, message: 'The page did not answer.' };
}

export async function pressAdd(tabId: number, requests: AddRequest[]): Promise<AddResult[]> {
  const frames = await chromeApi().scripting.executeScript({ target: { tabId, allFrames: true }, func: pageAddScript as never, args: [requests] });
  const lists = frames.map((f) => f.result as AddResult[] | undefined).filter((x): x is AddResult[] => Array.isArray(x) && x.length > 0);
  if (!lists.length) return [];
  const rank = (r: AddResult) => (r.outcome === 'SUCCESS' ? 3 : r.outcome === 'ALREADY_ADDED' ? 2 : r.message && !r.message.includes('not found') ? 1 : 0);
  return requests.map((req, idx) => {
    let best: AddResult = { externalId: req.externalId, cardKey: req.cardKey, outcome: 'FAILURE', message: 'The offer was not found on this page.' };
    for (const list of lists) {
      const cand = list[idx];
      if (cand && rank(cand) > rank(best)) best = cand;
    }
    return best;
  });
}

export type ApiResult<T> = { ok: true; body: T } | { ok: false; status: number; message: string };

async function answer<T>(r: Response): Promise<ApiResult<T>> {
  const body = (await r.json().catch(() => ({}))) as T & { message?: string | string[] };
  if (r.status === 401) return { ok: false, status: 401, message: 'PointWise did not accept the token. Create a new one in PointWise → Offers → Automation → Browser Extension.' };
  if (!r.ok) return { ok: false, status: r.status, message: (Array.isArray(body.message) ? body.message.join('; ') : body.message) ?? `PointWise answered ${r.status}.` };
  return { ok: true, body };
}

export async function getJson<T>(server: string, token: string, path: string): Promise<ApiResult<T>> {
  if (!tokenLooksValid(token)) return { ok: false, status: 0, message: 'Paste the extension token from PointWise (it starts with pw_pat_) in Settings.' };
  try {
    return await answer<T>(await fetch(`${server}/api/v1/${path}`, { method: 'GET', headers: { authorization: `Bearer ${token}` } }));
  } catch {
    return { ok: false, status: 0, message: 'Could not reach your PointWise server.' };
  }
}

export async function postJson<T>(server: string, token: string, path: string, payload: unknown): Promise<ApiResult<T>> {
  if (!tokenLooksValid(token)) return { ok: false, status: 0, message: 'Paste the extension token from PointWise (it starts with pw_pat_) in Settings.' };
  try {
    return await answer<T>(await fetch(`${server}/api/v1/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(payload) }));
  } catch {
    return { ok: false, status: 0, message: 'Could not reach your PointWise server.' };
  }
}

/** Sends a statement file (multipart) with its fields. The bytes go to the member's own server only. */
export async function postFile<T>(server: string, token: string, path: string, fields: Record<string, string | undefined>, file: { bytes: Uint8Array; name: string; mime: string }): Promise<ApiResult<T>> {
  if (!tokenLooksValid(token)) return { ok: false, status: 0, message: 'Paste the extension token from PointWise (it starts with pw_pat_) in Settings.' };
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) form.append(k, v);
  form.append('file', new Blob([file.bytes as BlobPart], { type: file.mime || 'application/octet-stream' }), file.name);
  try {
    return await answer<T>(await fetch(`${server}/api/v1/${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: form }));
  } catch {
    return { ok: false, status: 0, message: 'Could not reach your PointWise server.' };
  }
}
