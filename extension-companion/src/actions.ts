/**
 * Browser actions & unified API bridge for PointWise Companion (Loyalty + Cards + Checkout Advisor).
 */
import {
  fetchFileScript,
  joinFrames,
  pageAddScript,
  pageTextScript as cardsPageTextScript,
  statementLinksScript,
  type AddRequest,
  type AddResult,
  type FetchedFile,
  type LinkCandidate,
  type PageRead,
} from './cards-capture.js';
import {
  buildPayload,
  normalizeServer,
  pageRewardsExtractionScript,
  pageTextScript as loyaltyPageTextScript,
  parseRewardsExtraction,
  postSnapshot,
  tokenLooksValid,
  type CardBalanceCandidate,
  type CaptureFor,
  type ParsedRewardsExtraction,
  type PostResult,
  type ProgramInfo,
  type RawPageExtraction,
  type ReviewFields,
} from './loyalty-capture.js';
import type { CompanionAdvice } from './checkout-advisor.js';
import type { CardsContext, LoyaltyHouseholdContext } from './household.js';
import { originsFor, type RefreshStatus } from './refresh.js';
import { pickServer, serversFrom } from './common/servers.js';
import { MAX_FILE_BYTES, type Caught, type Watch } from './statements.js';

export interface Tab {
  id?: number;
  url?: string;
  windowId?: number;
}

export interface ChromeApi {
  storage: {
    local: { get(k: string[]): Promise<Record<string, unknown>>; set(v: Record<string, unknown>): Promise<void> };
    onChanged: { addListener(f: (changes: Record<string, unknown>) => void): void };
  };
  runtime: {
    sendMessage(m: unknown): Promise<{ started?: boolean; reason?: string } | undefined>;
    getURL(p: string): string;
  };
  tabs: {
    query(q: { active: boolean; currentWindow?: boolean; lastFocusedWindow?: boolean }): Promise<Tab[]>;
    create(o: { url: string; active?: boolean }): Promise<Tab>;
    update(id: number, o: { url: string }): Promise<Tab>;
    onActivated: { addListener(f: () => void): void };
    onUpdated: { addListener(f: (id: number, info: { url?: string; status?: string }) => void): void };
  };
  scripting: {
    executeScript<T>(o: { target: { tabId: number; allFrames?: boolean }; func: (...a: never[]) => T; args?: unknown[] }): Promise<Array<{ result?: Awaited<T> }>>;
  };
  permissions: {
    request(p: { origins: string[]; permissions?: string[] }): Promise<boolean>;
    contains(p: { origins: string[] }): Promise<boolean>;
  };
  sidePanel?: { open(o: { windowId: number }): Promise<void> };
  windows: { getCurrent(): Promise<{ id?: number }> };
}

export const chromeApi = () => (globalThis as unknown as { chrome: ChromeApi }).chrome;

export interface ActivityEntry {
  memberId: string | null;
  subjectCode: string | null;
  subjectName: string;
  kind: 'advisor' | 'statement' | 'credits' | 'offers' | 'loyalty';
  outcome: string;
  message: string;
  at: string;
}

export interface SiteLink {
  host: string;
  accountId: string;
  label: string;
}

export interface Saved {
  servers: string[];
  token: string;
  loyaltyHousehold: LoyaltyHouseholdContext | null;
  cardsHousehold: CardsContext | null;
  memberId: string | null;
  acked: string[];
  autoImport: Record<string, boolean>;
  checkoutOverlay: boolean;
  activity: ActivityEntry[];
  links: SiteLink[];
  refreshStatus: RefreshStatus[];
  watch: Watch | null;
  caught: Caught | null;
  cardFor: Record<string, string>;
  offerAccountFor: Record<string, string>;
}

export async function loadSaved(): Promise<Saved & Record<string, unknown>> {
  const s = await chromeApi().storage.local.get([
    'server',
    'servers',
    'token',
    'household',
    'cardsHousehold',
    'memberId',
    'acked',
    'autoImport',
    'checkoutOverlay',
    'activity',
    'links',
    'refreshStatus',
    'watch',
    'caught',
    'notice',
    'cardFor',
    'offerAccountFor',
    'autoCapture',
  ]);
  return {
    ...s,
    servers: serversFrom(s),
    token: typeof s.token === 'string' ? s.token : '',
    loyaltyHousehold: (s.household as LoyaltyHouseholdContext | undefined) ?? null,
    cardsHousehold: (s.cardsHousehold as CardsContext | undefined) ?? null,
    memberId: typeof s.memberId === 'string' ? s.memberId : null,
    acked: Array.isArray(s.acked) ? (s.acked as string[]) : [],
    autoImport: s.autoImport && typeof s.autoImport === 'object' ? (s.autoImport as Record<string, boolean>) : {},
    checkoutOverlay: typeof s.checkoutOverlay === 'boolean' ? s.checkoutOverlay : true,
    activity: Array.isArray(s.activity) ? (s.activity as ActivityEntry[]) : [],
    links: Array.isArray(s.links) ? (s.links as SiteLink[]) : [],
    refreshStatus: Array.isArray(s.refreshStatus) ? (s.refreshStatus as RefreshStatus[]) : [],
    watch: (s.watch as Watch | undefined) ?? null,
    caught: (s.caught as Caught | undefined) ?? null,
    cardFor: s.cardFor && typeof s.cardFor === 'object' ? (s.cardFor as Record<string, string>) : {},
    offerAccountFor: s.offerAccountFor && typeof s.offerAccountFor === 'object' ? (s.offerAccountFor as Record<string, string>) : {},
  };
}

export async function logActivity(e: Omit<ActivityEntry, 'at'>) {
  const s = await chromeApi().storage.local.get(['activity']);
  const list = [{ ...e, at: new Date().toISOString() }, ...((s.activity as ActivityEntry[]) ?? [])].slice(0, 100);
  await chromeApi().storage.local.set({ activity: list });
  return list;
}

export async function activeServer(servers: string[]): Promise<string | null> {
  const s = await pickServer(servers);
  if (s) await chromeApi().storage.local.set({ server: s, activeServer: s });
  return s;
}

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
export const loyaltyCaptureOrigins = (server: string, program: ProgramInfo) => [`${server}/*`, ...originsFor([program])];

export async function currentTab(): Promise<Tab | undefined> {
  const [tab] = await chromeApi().tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

/** Cross-browser helper: Chrome/Edge sidePanel, Firefox browser.sidebarAction, or Safari tab fallback. */
export async function openCompanionPanel(): Promise<boolean> {
  const browserApi = (globalThis as unknown as { browser?: { sidebarAction?: { open?: () => Promise<void> } } }).browser;
  try {
    const w = await chromeApi().windows.getCurrent();
    const sp = chromeApi().sidePanel;
    if (sp && w.id !== undefined) {
      await sp.open({ windowId: w.id });
      return true;
    }
  } catch {
    // fall through
  }
  try {
    if (browserApi?.sidebarAction?.open) {
      await browserApi.sidebarAction.open();
      return true;
    }
  } catch {
    // fall through
  }
  try {
    await chromeApi().tabs.create({ url: chromeApi().runtime.getURL('panel.html'), active: true });
    return true;
  } catch {
    return false;
  }
}

export async function readLoyaltyPage(tabId: number): Promise<string> {
  const [res] = await chromeApi().scripting.executeScript({ target: { tabId }, func: loyaltyPageTextScript });
  return res?.result ?? '';
}

function mergeFrameExtractions(frames: Array<{ result?: RawPageExtraction }>): RawPageExtraction {
  const texts: string[] = [];
  const switcherLabels: string[] = [];
  const tileSnippets: string[] = [];
  const switcherAccountIds: Record<string, string> = {};
  const holderNames: string[] = [];
  let selectedSwitcherLabel: string | null = null;
  for (const f of frames) {
    const r = f.result;
    if (!r) continue;
    if (r.text) texts.push(r.text);
    if (r.switcherLabels?.length) switcherLabels.push(...r.switcherLabels);
    if (r.tileSnippets?.length) tileSnippets.push(...r.tileSnippets);
    if (r.switcherAccountIds) Object.assign(switcherAccountIds, r.switcherAccountIds);
    if (r.holderNames?.length) holderNames.push(...r.holderNames);
    if (r.selectedSwitcherLabel && !selectedSwitcherLabel) selectedSwitcherLabel = r.selectedSwitcherLabel;
  }
  return {
    text: texts.join('\n'),
    switcherLabels,
    ...(Object.keys(switcherAccountIds).length ? { switcherAccountIds } : {}),
    tileSnippets,
    selectedSwitcherLabel,
    ...(holderNames.length ? { holderNames } : {}),
  };
}

export async function readLoyaltyExtraction(tabId: number): Promise<ParsedRewardsExtraction> {
  const runOnce = async () => {
    const frames = await chromeApi().scripting.executeScript({ target: { tabId, allFrames: true }, func: pageRewardsExtractionScript });
    return parseRewardsExtraction(mergeFrameExtractions(frames));
  };
  const first = await runOnce();
  if (first.cards.length > 0 || first.reportedTotal !== undefined) return first;
  // Give React/Angular reward widgets one brief paint/hydration window when nothing was parsed on initial pass
  await new Promise((r) => setTimeout(r, 350));
  return runOnce();
}

export async function sendLoyaltyCapture(c: {
  server: string;
  token: string;
  program: ProgramInfo;
  text: string;
  member: CaptureFor | null;
  fields?: ReviewFields;
  cards?: CardBalanceCandidate[];
  reportedTotal?: number;
  captureSessionId?: string;
  confirmOverride?: boolean;
}): Promise<PostResult> {
  if (!tokenLooksValid(c.token)) return { ok: false, message: 'Paste your Companion token (starts with pw_pat_) in Settings.' };
  const payload = await buildPayload(c.program, c.text, new Date(), c.member);
  if ('error' in payload) return { ok: false, message: payload.error };
  if (c.fields) payload.fields = c.fields;
  if (c.cards?.length) payload.cards = c.cards;
  if (c.reportedTotal !== undefined) payload.reportedTotal = c.reportedTotal;
  if (c.captureSessionId) payload.captureSessionId = c.captureSessionId;
  if (c.confirmOverride) payload.confirmOverride = true;
  const sent = await postSnapshot(c.server, c.token, payload);
  await logActivity({
    memberId: c.member?.householdMemberId ?? null,
    subjectCode: c.program.code,
    subjectName: c.program.name,
    kind: 'loyalty',
    outcome: sent.ok ? 'SAVED' : 'FAILED',
    message: sent.message,
  });
  return sent;
}

export async function readBankPage(tabId: number, domains: string[]): Promise<ReturnType<typeof joinFrames>> {
  const res = await chromeApi().scripting.executeScript({ target: { tabId, allFrames: true }, func: cardsPageTextScript });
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
  if (r.status === 401) return { ok: false, status: 401, message: 'PointWise did not accept the token. Create a Companion token in Settings → Integrations.' };
  if (!r.ok) return { ok: false, status: r.status, message: (Array.isArray(body.message) ? body.message.join('; ') : body.message) ?? `PointWise answered ${r.status}.` };
  return { ok: true, body };
}

export async function getJson<T>(server: string, token: string, path: string): Promise<ApiResult<T>> {
  if (!tokenLooksValid(token)) return { ok: false, status: 0, message: 'Paste your Companion token (starts with pw_pat_) in Settings.' };
  try {
    return await answer<T>(await fetch(`${server}/api/v1/${path}`, { method: 'GET', headers: { authorization: `Bearer ${token}` } }));
  } catch {
    return { ok: false, status: 0, message: 'Could not reach your PointWise server.' };
  }
}

export async function postJson<T>(server: string, token: string, path: string, payload: unknown): Promise<ApiResult<T>> {
  if (!tokenLooksValid(token)) return { ok: false, status: 0, message: 'Paste your Companion token (starts with pw_pat_) in Settings.' };
  try {
    return await answer<T>(await fetch(`${server}/api/v1/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(payload) }));
  } catch {
    return { ok: false, status: 0, message: 'Could not reach your PointWise server.' };
  }
}

export async function postFile<T>(server: string, token: string, path: string, fields: Record<string, string | undefined>, file: { bytes: Uint8Array; name: string; mime: string }): Promise<ApiResult<T>> {
  if (!tokenLooksValid(token)) return { ok: false, status: 0, message: 'Paste your Companion token (starts with pw_pat_) in Settings.' };
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) form.append(k, v);
  form.append('file', new Blob([file.bytes as BlobPart], { type: file.mime || 'application/octet-stream' }), file.name);
  try {
    return await answer<T>(await fetch(`${server}/api/v1/${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: form }));
  } catch {
    return { ok: false, status: 0, message: 'Could not reach your PointWise server.' };
  }
}

export async function fetchCompanionAdvice(server: string, token: string, host: string, amountCents = 10_000): Promise<ApiResult<CompanionAdvice>> {
  return getJson<CompanionAdvice>(server, token, `companion/recommend?host=${encodeURIComponent(host)}&amountCents=${Math.round(amountCents)}`);
}
