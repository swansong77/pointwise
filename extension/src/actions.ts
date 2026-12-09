/**
 * What the side panel and the popup both do with the browser: read settings, ask for site access, read the open page
 * and send it to PointWise. Everything here runs on the member's click; nothing runs on a timer.
 */
import { buildPayload, type CardBalanceCandidate, type CaptureFor, normalizeServer, pageRewardsExtractionScript, pageTextScript, type ParsedRewardsExtraction, parseRewardsExtraction, postSnapshot, tokenLooksValid, type PostResult, type ProgramInfo, type RawPageExtraction, type ReviewFields } from './capture.js';
import type { HouseholdContext } from './household.js';
import { originsFor } from './refresh.js';
import { pickServer, serversFrom } from './servers.js';
import type { SiteLink } from './view-model.js';

export interface Tab {
  id?: number;
  url?: string;
  windowId?: number;
}

/** The parts of the browser extension API the pages use (no external type package needed). */
export interface ChromeApi {
  storage: { local: { get(k: string[]): Promise<Record<string, unknown>>; set(v: Record<string, unknown>): Promise<void> }; onChanged: { addListener(f: (changes: Record<string, unknown>) => void): void } };
  runtime: { sendMessage(m: unknown): Promise<{ started?: boolean; reason?: string } | undefined>; getURL(p: string): string };
  tabs: { query(q: { active: boolean; currentWindow?: boolean; lastFocusedWindow?: boolean }): Promise<Tab[]>; onActivated: { addListener(f: () => void): void }; onUpdated: { addListener(f: (id: number, info: { url?: string; status?: string }) => void): void } };
  scripting: { executeScript<A extends unknown[], R>(o: { target: { tabId: number; allFrames?: boolean }; func: (...args: A) => R; args?: A }): Promise<Array<{ result?: R }>> };
  permissions: { request(p: { origins: string[] }): Promise<boolean>; contains(p: { origins: string[] }): Promise<boolean> };
  sidePanel?: { open(o: { windowId: number }): Promise<void> };
  windows: { getCurrent(): Promise<{ id?: number }> };
}

export const chromeApi = () => (globalThis as unknown as { chrome: ChromeApi }).chrome;

export interface Saved {
  servers: string[];
  token: string;
  household: HouseholdContext | null;
  memberId: string | null;
  acked: string[];
  links: SiteLink[];
}

/** Settings and state as stored (older versions kept one `server`). */
export async function loadSaved(): Promise<Saved & Record<string, unknown>> {
  const s = await chromeApi().storage.local.get(['server', 'servers', 'token', 'household', 'memberId', 'acked', 'links', 'refreshCodes', 'refreshStatus', 'refreshUrls', 'notice', 'lastRead', 'activeServer']);
  return {
    ...s,
    servers: serversFrom(s),
    token: typeof s.token === 'string' ? s.token : '',
    household: (s.household as HouseholdContext | undefined) ?? null,
    memberId: typeof s.memberId === 'string' ? s.memberId : null,
    acked: Array.isArray(s.acked) ? (s.acked as string[]) : [],
    links: Array.isArray(s.links) ? (s.links as SiteLink[]) : [],
  };
}

/**
 * The address to use now: the first of yours that answers, kept as `server` for the background worker. Null when
 * none answers (off the home network with Tailscale down, or the server is off).
 */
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

/** The open tab of the window the page belongs to. */
export async function currentTab(): Promise<Tab | undefined> {
  const [tab] = await chromeApi().tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

/** The page's visible text (form fields, scripts and passwords stripped by pageTextScript). */
export async function readPage(tabId: number): Promise<string> {
  const [res] = await chromeApi().scripting.executeScript({ target: { tabId }, func: pageTextScript });
  return res?.result ?? '';
}

export async function readPageExtraction(tabId: number): Promise<ParsedRewardsExtraction> {
  const merge = (frames: Array<{ result?: RawPageExtraction }>): RawPageExtraction => {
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
  };
  const runOnce = async () => parseRewardsExtraction(merge(await chromeApi().scripting.executeScript({ target: { tabId, allFrames: true }, func: pageRewardsExtractionScript })));
  const first = await runOnce();
  if (first.cards.length > 0 || first.reportedTotal !== undefined) return first;
  await new Promise((r) => setTimeout(r, 350));
  return runOnce();
}

export interface CaptureInput {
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
}

/** Sends one reading (with the member's reviewed values, when given) and keeps what was read for Settings → Debug. */
export async function sendCapture(c: CaptureInput): Promise<PostResult> {
  if (!tokenLooksValid(c.token)) return { ok: false, message: 'Paste the extension token from PointWise (it starts with pw_pat_) in Settings.' };
  const payload = await buildPayload(c.program, c.text, new Date(), c.member);
  if ('error' in payload) return { ok: false, message: payload.error };
  if (c.fields) payload.fields = c.fields;
  if (c.cards?.length) payload.cards = c.cards;
  if (c.reportedTotal !== undefined) payload.reportedTotal = c.reportedTotal;
  if (c.captureSessionId) payload.captureSessionId = c.captureSessionId;
  if (c.confirmOverride) payload.confirmOverride = true;
  const sent = await postSnapshot(c.server, c.token, payload);
  // only the fields read, never the page text
  void chromeApi().storage.local.set({ lastRead: { program: c.program.name, at: new Date().toISOString(), parsed: sent.parsed ?? [], message: sent.message } });
  return sent;
}

/** Site access a capture needs: the PointWise server and the program's own sites (asked once per program). */
export const captureOrigins = (server: string, program: ProgramInfo) => [`${server}/*`, ...originsFor([program])];
