/**
 * The extension's background worker: runs a "Refresh" the member started in the popup (refresh.ts explains the flow),
 * so it carries on when the popup closes. One program at a time, in tabs the member can see.
 */
import { buildPayload, hostMatches, pageTextScript, postSnapshot, type CaptureFor, type ProgramInfo } from './capture.js';
import { statusKey } from './household.js';
import { PROGRAMS } from './programs.generated.js';
import { classifyPage, nextStep, pageUrlFor, POLL_MS, refreshable, type RefreshStatus } from './refresh.js';
import { bridgeMatches, parsePageRequest, senderAllowed, targetsToRefresh } from './common/bridge-protocol.js';
import { autoKey, cleanAutoSettings, visitDecision, type DueTarget } from './common/visit.js';
import { serversFrom } from './common/servers.js';

interface Tab { id?: number; url?: string; status?: string; windowId?: number }
declare const chrome: {
  permissions: { contains(p: { origins: string[] }): Promise<boolean>; onAdded: { addListener(f: () => void): void } };
  runtime: {
    onMessage: { addListener(f: (msg: unknown, sender: { origin?: string; url?: string; tab?: Tab }, reply: (r: unknown) => void) => boolean | void): void };
    onStartup: { addListener(f: () => void): void };
    onInstalled: { addListener(f: () => void): void };
    getManifest(): { version: string };
  };
  storage: { local: { get(k: string[]): Promise<Record<string, unknown>>; set(v: Record<string, unknown>): Promise<void> }; onChanged: { addListener(f: (changes: Record<string, unknown>, area: string) => void): void } };
  tabs: { create(o: { url: string; active: boolean }): Promise<Tab>; get(id: number): Promise<Tab>; update(id: number, o: { active?: boolean; url?: string }): Promise<Tab>; remove(id: number): Promise<void>; onUpdated: { addListener(f: (id: number, info: { status?: string }, tab: Tab) => void): void } };
  windows: { update(id: number, o: { focused: boolean }): Promise<unknown> };
  scripting: {
    executeScript(o: { target: { tabId: number }; func: () => string }): Promise<Array<{ result?: string }>>;
    registerContentScripts(s: Array<{ id: string; matches: string[]; js: string[]; runAt: string; persistAcrossSessions?: boolean }>): Promise<void>;
    unregisterContentScripts(f?: { ids: string[] }): Promise<void>;
    getRegisteredContentScripts(f?: { ids: string[] }): Promise<Array<{ id: string; matches?: string[] }>>;
  };
  notifications: { create(id: string, o: { type: 'basic'; iconUrl: string; title: string; message: string; requireInteraction?: boolean }): Promise<string>; clear(id: string): Promise<boolean> };
  action: { setBadgeText(o: { text: string; tabId?: number }): Promise<void>; setBadgeBackgroundColor(o: { color: string; tabId?: number }): Promise<void>; setTitle(o: { title: string; tabId?: number }): Promise<void> };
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
/** Targets a refresh started from PointWise reports to (program code → sync target id). */
const progressFor = new Map<string, string>();
const PROGRESS: Partial<Record<RefreshStatus['state'], string>> = { opening: 'RUNNING', reading: 'RUNNING', 'sign-in': 'SIGN_IN', read: 'DONE', failed: 'FAILED', skipped: 'SKIPPED', mismatch: 'MISMATCH', blocked: 'REFUSED', 'not-signed-in': 'SIGN_IN', 'no-balance': 'FAILED', 'no-page': 'FAILED' };
async function reportProgress(code: string, state: RefreshStatus['state'], message: string) {
  const targetId = progressFor.get(code);
  const s = PROGRESS[state];
  if (!targetId || !s) return;
  const saved = await chrome.storage.local.get(['server', 'token']);
  if (!saved.server || !saved.token) return;
  await fetch(`${saved.server}/api/v1/sync-status/extension/progress`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${saved.token}` }, body: JSON.stringify({ targetId, householdMemberId: runFor?.householdMemberId, state: s, message: message.slice(0, 300) }) }).catch(() => undefined);
}
const status = async (p: ProgramInfo, state: RefreshStatus['state'], message: string) => {
  await setStatus({ code: p.code, name: p.name, memberId: runFor?.householdMemberId ?? null, state, message, at: new Date().toISOString() });
  await reportProgress(p.code, state, message);
};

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
    progressFor.clear();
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

// ───────── PointWise pages: the relay, "Refresh stale accounts", badges and opt-in automatic reading ─────────

const BRIDGE_ID = 'pw-bridge-loyalty';
const DUE_TTL_MS = 15 * 60_000;

/** The relay runs on your PointWise addresses that the extension has access to, and nowhere else. */
async function syncBridge() {
  const saved = await chrome.storage.local.get(['servers', 'server']);
  const matches: string[] = [];
  for (const m of bridgeMatches(serversFrom(saved))) if (await chrome.permissions.contains({ origins: [m] }).catch(() => false)) matches.push(m);
  await chrome.scripting.unregisterContentScripts({ ids: [BRIDGE_ID] }).catch(() => undefined);
  if (matches.length) await chrome.scripting.registerContentScripts([{ id: BRIDGE_ID, matches, js: ['common/bridge.js'], runAt: 'document_idle', persistAcrossSessions: true }]).catch(() => undefined);
}
chrome.runtime.onStartup.addListener(() => void syncBridge());
chrome.runtime.onInstalled.addListener(() => void syncBridge());
chrome.permissions.onAdded.addListener(() => void syncBridge());
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && ('servers' in changes || 'server' in changes)) void syncBridge();
});

interface ServerTarget extends DueTarget {
  label: string;
}

/** The household's due list from PointWise (cached 15 minutes): labels and codes, never balances. */
async function dueTargets(force = false): Promise<ServerTarget[]> {
  const saved = await chrome.storage.local.get(['server', 'token', 'dueTargets']);
  const cache = saved.dueTargets as { at: number; server: string; list: ServerTarget[] } | undefined;
  if (!force && cache && cache.server === saved.server && Date.now() - cache.at < DUE_TTL_MS) return cache.list;
  if (!saved.server || !saved.token) return [];
  try {
    const r = await fetch(`${saved.server}/api/v1/sync-status/extension`, { headers: { authorization: `Bearer ${saved.token}` } });
    if (!r.ok) return cache?.list ?? [];
    const body = (await r.json()) as { targets?: ServerTarget[] };
    const list = (body.targets ?? []).filter((t) => t && typeof t.id === 'string');
    await chrome.storage.local.set({ dueTargets: { at: Date.now(), server: saved.server, list } });
    return list;
  } catch {
    return cache?.list ?? [];
  }
}

const programFor = (code: string | null) => (code ? PROGRAMS.find((p) => p.code === code || !!p.aliases?.includes(code)) : undefined);

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  const m = msg as { type?: string; data?: unknown };
  if (m?.type !== 'pw-bridge') return;
  void (async () => {
    const saved = await chrome.storage.local.get(['servers', 'server', 'household', 'memberId', 'acked']);
    if (!senderAllowed(sender.origin ?? sender.url, serversFrom(saved))) return reply(null);
    const req = parsePageRequest(m.data);
    if (!req) return reply(null);
    if (req.type === 'hello') return reply({ type: 'hello', requestId: req.requestId, extension: 'loyalty', version: chrome.runtime.getManifest().version, memberId: (saved.memberId as string) ?? null, capabilities: ['refresh-stale', 'badge', 'auto-capture'] });
    if (req.to !== 'loyalty') return reply(null);
    const members = ((saved.household as { members?: Array<{ id: string; role?: string }> } | undefined)?.members ?? []);
    const member = members.find((x) => x.id === req.memberId);
    if (!member) return reply({ type: 'refresh-stale', requestId: req.requestId, extension: 'loyalty', started: [], skipped: [{ label: 'Refresh', reason: 'This member is not in the household the extension loaded. Open its panel once to load it.' }] });
    if (running) return reply({ type: 'refresh-stale', requestId: req.requestId, extension: 'loyalty', started: [], skipped: [{ label: 'Refresh', reason: 'A refresh is already running.' }] });
    const targets = targetsToRefresh(await dueTargets(true), req.targetIds, req.memberId, ['LOYALTY_ACCOUNT']);
    const acked = new Set((saved.acked as string[]) ?? []);
    const started: string[] = [];
    const skipped: Array<{ label: string; reason: string }> = [];
    const codes: string[] = [];
    progressFor.clear();
    for (const t of targets) {
      const p = programFor(t.code);
      if (!p?.refresh?.auto) skipped.push({ label: t.label, reason: p?.refresh?.note ?? 'Refreshed by hand only: open its page and use Capture this page.' });
      else if (!acked.has(p.code)) skipped.push({ label: t.label, reason: 'Confirm its terms note in the extension panel once (Programs).' });
      else if (!(await chrome.permissions.contains({ origins: p.domains.map((d) => `https://*.${d}/*`) }).catch(() => false)) && !(await chrome.permissions.contains({ origins: p.domains.map((d) => `https://${d}/*`) }).catch(() => false))) skipped.push({ label: t.label, reason: 'Allow the extension on its site once (Refresh selected in the panel).' });
      else if (!codes.includes(p.code)) {
        codes.push(p.code);
        progressFor.set(p.code, t.id);
        started.push(t.label);
      }
    }
    reply({ type: 'refresh-stale', requestId: req.requestId, extension: 'loyalty', started, skipped });
    if (codes.length) void refreshAll(codes, { householdMemberId: member.id, householdMemberRole: member.role ?? '' });
  })();
  return true;
});

/** A tab finished loading: badge a supported site; read it without a click only where you turned that on. */
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status !== 'complete' || !tab.url) return;
  void onVisit(tabId, tab).catch(() => undefined);
});

async function onVisit(tabId: number, tab: Tab) {
  let u: URL;
  try {
    u = new URL(tab.url as string);
  } catch {
    return;
  }
  const p = PROGRAMS.find((x) => hostMatches(u.hostname, x.domains));
  if (!p) {
    await chrome.action.setBadgeText({ tabId, text: '' }).catch(() => undefined);
    return;
  }
  const granted = await chrome.permissions.contains({ origins: [`${u.origin}/*`] }).catch(() => false);
  const saved = await chrome.storage.local.get(['memberId', 'autoCapture', 'autoRead', 'household', 'refreshUrls']);
  const memberId = (saved.memberId as string | undefined) ?? null;
  const settings = cleanAutoSettings(saved.autoCapture);
  const lastAuto = (saved.autoRead as Record<string, number> | undefined) ?? {};
  const key = autoKey(memberId, p.code);
  const accountUrl = pageUrlFor(p, saved.refreshUrls as Record<string, string> | undefined);
  const onAccountPage = (() => {
    try {
      const a = new URL(accountUrl);
      return a.hostname === u.hostname && a.pathname !== '/' && u.pathname.startsWith(a.pathname);
    } catch {
      return false;
    }
  })();
  const d = visitDecision({ protocol: u.protocol, code: p.code, autoAllowed: !!p.refresh?.auto, granted, accountPage: onAccountPage, memberId, targets: granted ? await dueTargets() : [], settings, lastAutoAt: lastAuto[key] ?? null, now: Date.now() });
  await chrome.action.setBadgeBackgroundColor({ tabId, color: d.badge === '!' ? '#b45309' : '#2563eb' }).catch(() => undefined);
  await chrome.action.setBadgeText({ tabId, text: d.badge }).catch(() => undefined);
  if (d.title) await chrome.action.setTitle({ tabId, title: d.title }).catch(() => undefined);
  if (!d.autoCapture || running) return;
  // every rule holds: read the page once, as Capture this page would, and only if it shows a balance
  const text = await readText(tab, p);
  if (classifyPage(tab.url as string, text, p) !== 'balance') return;
  const member = ((saved.household as { members?: Array<{ id: string; role?: string }> } | undefined)?.members ?? []).find((x) => x.id === memberId);
  if (!member) return;
  const conn = await chrome.storage.local.get(['server', 'token']);
  if (!conn.server || !conn.token) return;
  await chrome.storage.local.set({ autoRead: { ...lastAuto, [key]: Date.now() } });
  runFor = { householdMemberId: member.id, householdMemberRole: member.role ?? '' };
  try {
    const payload = await buildPayload(p, text ?? '', new Date(), runFor);
    if ('error' in payload) return;
    const sent = await postSnapshot(conn.server as string, conn.token as string, payload);
    await status(p, sent.ok ? 'read' : sent.mismatch ? 'mismatch' : 'failed', `Read automatically on your visit: ${sent.message}`);
    // a mismatch or a failure leaves a "!" for a one-click capture in the popup
    await chrome.action.setBadgeText({ tabId, text: sent.ok ? '✓' : '!' }).catch(() => undefined);
    if (sent.ok) await dueTargets(true);
  } finally {
    if (!running) runFor = null;
  }
}
