/**
 * The extension's background worker: runs a "Refresh" the member started in the popup (refresh.ts explains the flow),
 * so it carries on when the popup closes. One program at a time, in tabs the member can see.
 */
import { buildPayload, hostMatches, pageTextScript, postSnapshot, type CaptureFor, type ProgramInfo } from './capture.js';
import { statusKey } from './household.js';
import { PROGRAMS } from './programs.generated.js';
import { classifyPage, nextStep, pageUrlFor, POLL_MS, refreshable, type RefreshStatus } from './refresh.js';

interface Tab { id?: number; url?: string; status?: string; windowId?: number }
declare const chrome: {
  permissions: { contains(p: { origins: string[] }): Promise<boolean>; onAdded: { addListener(f: () => void): void } };
  runtime: { onMessage: { addListener(f: (msg: unknown, sender: unknown, reply: (r: unknown) => void) => boolean | void): void } };
  storage: { local: { get(k: string[]): Promise<Record<string, unknown>>; set(v: Record<string, unknown>): Promise<void> } };
  tabs: { create(o: { url: string; active: boolean }): Promise<Tab>; get(id: number): Promise<Tab>; update(id: number, o: { active?: boolean; url?: string }): Promise<Tab>; remove(id: number): Promise<void> };
  windows: { update(id: number, o: { focused: boolean }): Promise<unknown> };
  scripting: { executeScript(o: { target: { tabId: number }; func: () => string }): Promise<Array<{ result?: string }>> };
  notifications: { create(id: string, o: { type: 'basic'; iconUrl: string; title: string; message: string; requireInteraction?: boolean }): Promise<string>; clear(id: string): Promise<boolean> };
  action: { setBadgeText(o: { text: string }): Promise<void>; setBadgeBackgroundColor(o: { color: string }): Promise<void> };
  sidePanel?: { setPanelBehavior(o: { openPanelOnActionClick: boolean }): Promise<void> };
};

// the toolbar icon opens the popup (a card for the open tab); the popup opens the side panel
void chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => undefined);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let running = false;

/** Results are kept per household member and program: one member's refresh never replaces another's results. */
async function setStatus(s: RefreshStatus) {
  const saved = await chrome.storage.local.get(['refreshStatus']);
  const list = ((saved.refreshStatus as RefreshStatus[]) ?? []).filter((x) => statusKey(x.memberId, x.code) !== statusKey(s.memberId, s.code));
  list.push(s);
  await chrome.storage.local.set({ refreshStatus: list });
}

/** The member the running refresh is for (fixed when it starts; switching member in the popup does not change it). */
let runFor: CaptureFor | null = null;
const status = (p: ProgramInfo, state: RefreshStatus['state'], message: string) => setStatus({ code: p.code, name: p.name, memberId: runFor?.householdMemberId ?? null, state, message, at: new Date().toISOString() });

/** The page's visible text, only when the tab is on the program's own secure site (otherwise nothing is read). */
async function readText(tab: Tab, p: ProgramInfo): Promise<string | null> {
  if (!tab.id || !tab.url) return null;
  try {
    const u = new URL(tab.url);
    if (u.protocol !== 'https:' || !hostMatches(u.hostname, p.domains)) return null;
    const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: pageTextScript });
    return res?.result ?? null;
  } catch {
    return null;
  }
}

async function refreshOne(p: ProgramInfo, server: string, token: string, learned: Record<string, string> | undefined) {
  const url = pageUrlFor(p, learned);
  const home = new URL(url).pathname === '/';
  await status(p, 'opening', 'Opening the account page…');
  let tab = await chrome.tabs.create({ url, active: false });
  const tabId = tab.id!;
  const started = Date.now();
  let askedAt: number | null = null;
  let wentBack = false;
  const notifyId = `pw-refresh-${p.code}`;
  try {
    for (;;) {
      await sleep(POLL_MS);
      try {
        tab = await chrome.tabs.get(tabId);
      } catch {
        await status(p, 'skipped', 'The tab was closed; skipped.');
        return;
      }
      if (tab.status === 'loading') continue;
      const text = await readText(tab, p);
      const state = classifyPage(tab.url ?? '', text, p);
      // after signing in, sites usually land on a dashboard: go back to the account page once
      if (askedAt !== null && state === 'loading' && !wentBack && !home && tab.url && new URL(tab.url).pathname !== new URL(url).pathname) {
        wentBack = true;
        await chrome.tabs.update(tabId, { url });
        continue;
      }
      const step = nextStep(state, Date.now() - started, askedAt, p);
      if (step.do === 'wait') {
        if (step.ask) {
          askedAt = Date.now();
          await chrome.tabs.update(tabId, { active: true });
          if (tab.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true });
          await chrome.action.setBadgeText({ text: '!' });
          await chrome.notifications.create(notifyId, { type: 'basic', iconUrl: 'icons/icon-128.png', title: `Sign in to ${p.name}`, message: 'Your browser can fill in your saved sign-in. Finish any verification code; PointWise then reads the balance.', requireInteraction: true });
          await status(p, 'sign-in', 'Waiting for you to sign in, in the tab that came forward.');
        }
        continue;
      }
      if (step.do === 'stop') {
        await status(p, step.outcome, step.message);
        return; // the tab stays open, so the member can see what the site showed
      }
      await status(p, 'reading', 'Reading the balance…');
      const payload = await buildPayload(p, text ?? '', new Date(), runFor);
      if ('error' in payload) {
        await status(p, 'failed', payload.error);
        return;
      }
      const sent = await postSnapshot(server, token, payload);
      // another member's page: nothing was saved; the tab stays open for Capture this page with the right member
      await status(p, sent.ok ? 'read' : sent.mismatch ? 'mismatch' : 'failed', sent.message);
      if (sent.ok) await chrome.tabs.remove(tabId).catch(() => undefined);
      return;
    }
  } finally {
    await chrome.notifications.clear(notifyId).catch(() => false);
  }
}

async function refreshAll(codes: string[], member: CaptureFor | null) {
  if (running) return;
  running = true;
  runFor = member;
  try {
    await chrome.storage.local.set({ pendingRefresh: null });
    const saved = await chrome.storage.local.get(['server', 'token', 'acked', 'refreshUrls']);
    const server = saved.server as string | undefined;
    const token = saved.token as string | undefined;
    const acked = new Set((saved.acked as string[]) ?? []);
    if (!server || !token) {
      await setStatus({ code: '-', name: 'Refresh', memberId: member?.householdMemberId ?? null, state: 'failed', message: 'Enter your PointWise address and token in the panel (Settings) first.', at: new Date().toISOString() });
      return;
    }
    const list = refreshable(PROGRAMS, codes).filter((p) => acked.has(p.code));
    for (const p of list) await status(p, 'waiting', 'Waiting…');
    await chrome.action.setBadgeBackgroundColor({ color: '#2563eb' });
    for (const p of list) {
      await chrome.action.setBadgeText({ text: '…' });
      try {
        await refreshOne(p, server, token, saved.refreshUrls as Record<string, string> | undefined);
      } catch (e) {
        await status(p, 'failed', `Something went wrong: ${(e as Error).message}`);
      }
    }
  } finally {
    running = false;
    runFor = null;
    await chrome.action.setBadgeText({ text: '' });
  }
}

/** A member as the popup sends it; anything else means no member was chosen. */
const asMember = (v: unknown): CaptureFor | null => {
  const m = v as { householdMemberId?: unknown; householdMemberRole?: unknown } | null;
  return m && typeof m.householdMemberId === 'string' ? { householdMemberId: m.householdMemberId, householdMemberRole: typeof m.householdMemberRole === 'string' ? m.householdMemberRole : '' } : null;
};

/** How long a refresh the member asked for stays pending while Chrome's permission prompt is open. */
const PENDING_MS = 5 * 60_000;

/**
 * Chrome closes the popup when it shows the permission prompt, so the popup leaves the refresh it was asked for in
 * storage; it starts here once the member allows the sites (and only then: nothing starts without that click).
 */
async function startPending() {
  const saved = await chrome.storage.local.get(['pendingRefresh']);
  const p = saved.pendingRefresh as { codes?: unknown; origins?: unknown; at?: unknown; member?: unknown } | null | undefined;
  if (!p || !Array.isArray(p.codes) || !Array.isArray(p.origins) || typeof p.at !== 'number') return;
  if (Date.now() - p.at > PENDING_MS) {
    await chrome.storage.local.set({ pendingRefresh: null });
    return;
  }
  if (!(await chrome.permissions.contains({ origins: p.origins as string[] }))) return;
  if (running) return;
  await refreshAll((p.codes as unknown[]).filter((c): c is string => typeof c === 'string'), asMember(p.member));
}

chrome.permissions.onAdded.addListener(() => void startPending().catch(() => undefined));

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  const m = msg as { type?: string; codes?: unknown; member?: unknown };
  if (m?.type === 'refresh' && Array.isArray(m.codes)) {
    if (running) {
      reply({ started: false, reason: 'A refresh is already running.' });
      return;
    }
    void refreshAll(m.codes.filter((c): c is string => typeof c === 'string'), asMember(m.member));
    reply({ started: true });
  }
});
