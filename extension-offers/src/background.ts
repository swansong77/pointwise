/**
 * The Cards extension's background worker. It does two things only:
 *  - the toolbar icon opens the popup (a card for the open bank tab), which opens the side panel;
 *  - while the member has armed "Watch for my statement download" in the panel (3 minutes at most), a download from
 *    that bank's own site that is a statement file (PDF, CSV, OFX, QFX) is noted for the panel, which fetches the same
 *    file again from the member's tab and shows the import preview. Downloads are never started, changed or cancelled.
 */
import { ISSUERS } from './issuers.generated.js';
import { isStatementDownload, watchActive, type Caught, type DownloadSeen, type Watch } from './statements.js';
import { hostMatches, joinFrames, pageTextScript, sha256Hex, type IssuerInfo, type PageRead } from './capture.js';
import { bridgeMatches, parsePageRequest, senderAllowed, targetsToRefresh } from './common/bridge-protocol.js';
import { autoKey, cleanAutoSettings, visitDecision, type DueTarget } from './common/visit.js';
import { pageGate } from './common/page-gate.js';
import { serversFrom } from './common/servers.js';

interface DownloadItem extends DownloadSeen {
  id: number;
}
interface Tab {
  id?: number;
  url?: string;
  status?: string;
  windowId?: number;
}
declare const chrome: {
  storage: { local: { get(k: string[]): Promise<Record<string, unknown>>; set(v: Record<string, unknown>): Promise<void> }; onChanged: { addListener(f: (changes: Record<string, unknown>, area: string) => void): void } };
  permissions: { contains(p: { origins: string[] }): Promise<boolean>; onAdded: { addListener(f: () => void): void } };
  runtime: {
    onMessage: { addListener(f: (msg: unknown, sender: { origin?: string; url?: string }, reply: (r: unknown) => void) => boolean | void): void };
    onStartup: { addListener(f: () => void): void };
    onInstalled: { addListener(f: () => void): void };
    getManifest(): { version: string };
  };
  tabs: { create(o: { url: string; active: boolean }): Promise<Tab>; get(id: number): Promise<Tab>; update(id: number, o: { active?: boolean }): Promise<Tab>; onUpdated: { addListener(f: (id: number, info: { status?: string }, tab: Tab) => void): void } };
  windows: { update(id: number, o: { focused: boolean }): Promise<unknown> };
  scripting: {
    executeScript<T>(o: { target: { tabId: number; allFrames?: boolean }; func: () => T }): Promise<Array<{ result?: Awaited<T> }>>;
    registerContentScripts(s: Array<{ id: string; matches: string[]; js: string[]; runAt: string; persistAcrossSessions?: boolean }>): Promise<void>;
    unregisterContentScripts(f?: { ids: string[] }): Promise<void>;
  };
  notifications: { create(id: string, o: { type: 'basic'; iconUrl: string; title: string; message: string; requireInteraction?: boolean }): Promise<string>; clear(id: string): Promise<boolean> };
  action: { setBadgeText(o: { text: string; tabId?: number }): Promise<void>; setBadgeBackgroundColor(o: { color: string; tabId?: number }): Promise<void>; setTitle(o: { title: string; tabId?: number }): Promise<void> };
  downloads?: {
    onCreated: { addListener(f: (d: DownloadItem) => void): void };
    onChanged: { addListener(f: (d: { id: number; filename?: { current?: string }; mime?: { current?: string } }) => void): void };
    search(q: { id: number }): Promise<DownloadItem[]>;
  };
  sidePanel?: { setPanelBehavior(o: { openPanelOnActionClick: boolean }): Promise<void> };
};

void chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => undefined);

/** downloads from the bank whose file name was not known yet when they started */
const waiting = new Set<number>();

async function consider(d: DownloadItem, late: boolean) {
  const s = await chrome.storage.local.get(['watch']);
  const w = s.watch as Watch | undefined;
  if (!w || !watchActive(w, Date.now())) return;
  const issuer = ISSUERS.find((i) => i.code === w.issuerCode);
  if (!issuer) return;
  if (!isStatementDownload(d, issuer)) {
    // from the bank but no name or type yet: decide when Chrome knows the file name
    if (!late && !d.filename) waiting.add(d.id);
    return;
  }
  waiting.delete(d.id);
  const caught: Caught = { memberId: w.memberId, issuerCode: w.issuerCode, tabId: w.tabId, url: d.finalUrl || d.url, filename: (d.filename ?? '').split(/[\\/]/).pop() ?? '', mime: d.mime ?? '', at: Date.now() };
  // one statement per watch: the watch ends when it catches one
  await chrome.storage.local.set({ caught, watch: null });
}

chrome.downloads?.onCreated.addListener((d) => void consider(d, false));
chrome.downloads?.onChanged.addListener((delta) => {
  if (!waiting.has(delta.id) || !delta.filename?.current) return;
  void chrome.downloads!.search({ id: delta.id }).then(([d]) => d && consider(d, true));
});

// ───────── PointWise pages: the relay, "Refresh stale accounts", badges and opt-in automatic reading ─────────
// Credits on a bank with a tracker page (Amex) and offers pages are read once you are signed in; statements, credit
// checklists and banks whose terms forbid scripts (Chase, Capital One) are opened for you and wait for your click.

const BRIDGE_ID = 'pw-bridge-cards';
const DUE_TTL_MS = 15 * 60_000;
const SIGN_IN_WAIT_MS = 10 * 60_000;
const POLL_MS = 2_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
  key: string;
  label: string;
}

async function conn(): Promise<{ server: string; token: string } | null> {
  const s = await chrome.storage.local.get(['server', 'servers', 'token']);
  const server = (s.server as string | undefined) ?? serversFrom(s)[0];
  return server && typeof s.token === 'string' && s.token ? { server, token: s.token } : null;
}

async function dueTargets(force = false): Promise<ServerTarget[]> {
  const c = await conn();
  const saved = await chrome.storage.local.get(['dueTargets']);
  const cache = saved.dueTargets as { at: number; server: string; list: ServerTarget[] } | undefined;
  if (!c) return [];
  if (!force && cache && cache.server === c.server && Date.now() - cache.at < DUE_TTL_MS) return cache.list;
  try {
    const r = await fetch(`${c.server}/api/v1/sync-status/extension`, { headers: { authorization: `Bearer ${c.token}` } });
    if (!r.ok) return cache?.list ?? [];
    const list = (((await r.json()) as { targets?: ServerTarget[] }).targets ?? []).filter((t) => t && typeof t.id === 'string');
    await chrome.storage.local.set({ dueTargets: { at: Date.now(), server: c.server, list } });
    return list;
  } catch {
    return cache?.list ?? [];
  }
}

async function progress(targetId: string, memberId: string, state: string, message: string) {
  const c = await conn();
  if (!c) return;
  await fetch(`${c.server}/api/v1/sync-status/extension/progress`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${c.token}` }, body: JSON.stringify({ targetId, householdMemberId: memberId, state, message: message.slice(0, 300) }) }).catch(() => undefined);
}

async function readTab(tabId: number, issuer: IssuerInfo) {
  const res = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: pageTextScript });
  return joinFrames(res.map((r) => r.result as PageRead | undefined), issuer.domains);
}

async function post(path: string, body: unknown): Promise<{ ok: boolean; body: Record<string, unknown> }> {
  const c = await conn();
  if (!c) return { ok: false, body: { message: 'Not connected to PointWise.' } };
  try {
    const r = await fetch(`${c.server}/api/v1/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${c.token}` }, body: JSON.stringify(body) });
    return { ok: r.ok, body: (await r.json().catch(() => ({}))) as Record<string, unknown> };
  } catch {
    return { ok: false, body: { message: 'Could not reach your PointWise server.' } };
  }
}

/** Reads one page and sends it: credits from a tracker page, or an offers list. Returns what to report. */
async function readAndSend(tabId: number, t: ServerTarget, issuer: IssuerInfo, memberId: string): Promise<{ state: string; message: string }> {
  const read = await readTab(tabId, issuer).catch(() => null);
  const text = (read?.text ?? '').slice(0, 60_000);
  if (text.length < 10) return { state: 'FAILED', message: 'The page had no readable text.' };
  const pageHash = (await sha256Hex(text)).slice(0, 32);
  const capturedAt = new Date().toISOString();
  if (t.kind === 'CARD_CREDITS') {
    const walletCardId = t.key.split(':')[1];
    const r = await post('card-extension/benefits/snapshot', { householdMemberId: memberId, issuerCode: issuer.code, walletCardId, text, pageHash, capturedAt, preview: false, ...(read?.path ? { pagePath: read.path } : {}) });
    const b = r.body as { accepted?: boolean; status?: string; reason?: string; updated?: number; created?: number; upToDate?: number; message?: string };
    if (!r.ok) return { state: 'FAILED', message: String(b.message ?? 'PointWise refused the read.') };
    if (b.status === 'MEMBER_MISMATCH') return { state: 'MISMATCH', message: b.reason ?? "This page looks like another member's." };
    return b.accepted ? { state: 'DONE', message: `Credits read: ${b.updated ?? 0} updated, ${b.created ?? 0} added, ${b.upToDate ?? 0} up to date.` } : { state: 'FAILED', message: b.reason ?? 'No credit progress was found.' };
  }
  const r = await post('offer-automation/extension/snapshot', { issuer: issuer.name, householdMemberId: memberId, text, pageHash, capturedAt, ...(read?.path ? { pagePath: read.path } : {}) });
  const b = r.body as { accepted?: boolean; reason?: string; found?: number; mismatch?: unknown; message?: string };
  if (!r.ok) return { state: 'FAILED', message: String(b.message ?? 'PointWise refused the read.') };
  if (b.mismatch) return { state: 'MISMATCH', message: b.reason ?? "This page shows another member's card." };
  return b.accepted ? { state: 'DONE', message: `${b.found ?? 0} offer(s) read.` } : { state: 'FAILED', message: b.reason ?? 'No offers were recognised.' };
}

let running = false;

/** One target: open its page; read it once signed in (or leave it for the member's click); never retry a refusal. */
async function refreshTarget(t: ServerTarget, memberId: string) {
  const issuer = ISSUERS.find((i) => i.code === t.code);
  if (!issuer) return progress(t.id, memberId, 'SKIPPED', 'This bank is not in the extension yet.');
  const url = t.kind === 'CARD_CREDITS' ? issuer.creditsUrl : t.kind === 'CARD_OFFERS' ? issuer.offersUrl : issuer.statementsUrl;
  if (!url) return progress(t.id, memberId, 'SKIPPED', 'No page is known for this; open it yourself.');
  const byHand = !issuer.scripted || t.kind === 'CARD_STATEMENT' || (t.kind === 'CARD_CREDITS' && issuer.creditTracker !== 'TRACKER');
  const granted = await chrome.permissions.contains({ origins: issuer.domains.map((d) => `https://*.${d}/*`) }).catch(() => false);
  if (!granted && !byHand) return progress(t.id, memberId, 'SKIPPED', `Allow the extension on ${issuer.name} once (open its panel on the bank's site).`);
  let tab = await chrome.tabs.create({ url, active: false });
  const tabId = tab.id as number;
  const notifyId = `pw-cards-${t.id}`;
  if (byHand) {
    await chrome.notifications.create(notifyId, { type: 'basic', iconUrl: 'icons/icon-128.png', title: `${issuer.name}: your click`, message: t.kind === 'CARD_STATEMENT' ? 'Import latest statement (or watch your download) in the PointWise Cards panel.' : t.kind === 'CARD_CREDITS' ? 'Read credits in the PointWise Cards panel: it fills in the checklist.' : `${issuer.name}'s terms allow reading only on your click: Read offers in the panel.`, requireInteraction: false }).catch(() => '');
    return progress(t.id, memberId, 'SKIPPED', 'Opened for you: finish it in the PointWise Cards panel.');
  }
  await progress(t.id, memberId, 'RUNNING', 'Opening the page…');
  const started = Date.now();
  let asked = false;
  try {
    for (;;) {
      await sleep(POLL_MS);
      try {
        tab = await chrome.tabs.get(tabId);
      } catch {
        return progress(t.id, memberId, 'SKIPPED', 'The tab was closed.');
      }
      if (tab.status === 'loading') continue;
      const text = (await readTab(tabId, issuer).catch(() => null))?.text ?? null;
      const gate = pageGate(tab.url ?? '', text, (h) => hostMatches(h, issuer.domains));
      if (gate === 'blocked') return progress(t.id, memberId, 'REFUSED', `${issuer.name} refused the page; the tab stays open so you can see why. Nothing is retried.`);
      if (gate === 'ready') {
        const r = await readAndSend(tabId, t, issuer, memberId);
        return progress(t.id, memberId, r.state, r.message);
      }
      if (gate === 'sign-in' && !asked) {
        asked = true;
        await chrome.tabs.update(tabId, { active: true });
        if (tab.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true });
        await chrome.notifications.create(notifyId, { type: 'basic', iconUrl: 'icons/icon-128.png', title: `Sign in to ${issuer.name}`, message: 'Your browser can fill in your saved sign-in. Finish any verification code; PointWise then reads the page.', requireInteraction: true }).catch(() => '');
        await progress(t.id, memberId, 'SIGN_IN', 'Waiting for you to sign in, in the tab that came forward.');
      }
      if (Date.now() - started > SIGN_IN_WAIT_MS) return progress(t.id, memberId, 'SKIPPED', 'Not signed in within 10 minutes; skipped.');
    }
  } finally {
    await chrome.notifications.clear(notifyId).catch(() => false);
  }
}

async function refreshTargets(list: ServerTarget[], memberId: string) {
  if (running) return;
  running = true;
  try {
    await chrome.action.setBadgeBackgroundColor({ color: '#2563eb' });
    for (const t of list) {
      await chrome.action.setBadgeText({ text: '…' });
      await refreshTarget(t, memberId).catch((e) => progress(t.id, memberId, 'FAILED', `Something went wrong: ${(e as Error).message}`));
    }
  } finally {
    running = false;
    await chrome.action.setBadgeText({ text: '' });
    await dueTargets(true);
  }
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  const m = msg as { type?: string; data?: unknown };
  if (m?.type !== 'pw-bridge') return;
  void (async () => {
    const saved = await chrome.storage.local.get(['servers', 'server', 'household', 'memberId', 'acked']);
    if (!senderAllowed(sender.origin ?? sender.url, serversFrom(saved))) return reply(null);
    const req = parsePageRequest(m.data);
    if (!req) return reply(null);
    if (req.type === 'hello') return reply({ type: 'hello', requestId: req.requestId, extension: 'cards', version: chrome.runtime.getManifest().version, memberId: (saved.memberId as string) ?? null, capabilities: ['refresh-stale', 'badge', 'auto-capture'] });
    if (req.to !== 'cards') return reply(null);
    const members = ((saved.household as { members?: Array<{ id: string }> } | undefined)?.members ?? []);
    const base = { type: 'refresh-stale', requestId: req.requestId, extension: 'cards' };
    if (!members.some((x) => x.id === req.memberId)) return reply({ ...base, started: [], skipped: [{ label: 'Refresh', reason: 'This member is not in the household the extension loaded. Open its panel once to load it.' }] });
    if (running) return reply({ ...base, started: [], skipped: [{ label: 'Refresh', reason: 'A refresh is already running.' }] });
    const acked = new Set((saved.acked as string[]) ?? []);
    const list = targetsToRefresh(await dueTargets(true), req.targetIds, req.memberId, ['CARD_CREDITS', 'CARD_OFFERS', 'CARD_STATEMENT']);
    const go = list.filter((t) => !!t.code && acked.has(t.code));
    const skipped = list.filter((t) => !go.includes(t)).map((t) => ({ label: t.label, reason: 'Confirm its terms note in the Cards panel once.' }));
    reply({ ...base, started: go.map((t) => t.label), skipped });
    if (go.length) void refreshTargets(go, req.memberId);
  })();
  return true;
});

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status !== 'complete' || !tab.url) return;
  void onVisit(tabId, tab).catch(() => undefined);
});

/** A bank tab finished loading: badge it; read credits or offers without a click only where you turned that on. */
async function onVisit(tabId: number, tab: Tab) {
  let u: URL;
  try {
    u = new URL(tab.url as string);
  } catch {
    return;
  }
  const issuer = ISSUERS.find((i) => hostMatches(u.hostname, i.domains));
  if (!issuer) {
    await chrome.action.setBadgeText({ tabId, text: '' }).catch(() => undefined);
    return;
  }
  const granted = await chrome.permissions.contains({ origins: [`${u.origin}/*`] }).catch(() => false);
  const saved = await chrome.storage.local.get(['memberId', 'autoCapture', 'autoRead']);
  const memberId = (saved.memberId as string | undefined) ?? null;
  const pageOf = (p: string | null) => {
    try {
      const a = p ? new URL(p) : null;
      return !!a && a.hostname === u.hostname && a.pathname !== '/' && u.pathname.startsWith(a.pathname);
    } catch {
      return false;
    }
  };
  // which kind this page is: the tracker page reads credits; the offers page reads offers
  const kind = issuer.creditTracker === 'TRACKER' && pageOf(issuer.creditsUrl) ? 'CARD_CREDITS' : pageOf(issuer.offersUrl) ? 'CARD_OFFERS' : null;
  const targets = granted ? await dueTargets() : [];
  const lastAuto = (saved.autoRead as Record<string, number> | undefined) ?? {};
  const key = autoKey(memberId, `${issuer.code}:${kind ?? '-'}`);
  const d = visitDecision({ protocol: u.protocol, code: issuer.code, autoAllowed: issuer.scripted, granted, accountPage: !!kind, memberId, targets: kind ? targets.filter((t) => t.kind === kind) : targets, settings: cleanAutoSettings(saved.autoCapture), lastAutoAt: lastAuto[key] ?? null, now: Date.now() });
  await chrome.action.setBadgeBackgroundColor({ tabId, color: d.badge === '!' ? '#b45309' : '#2563eb' }).catch(() => undefined);
  await chrome.action.setBadgeText({ tabId, text: d.badge }).catch(() => undefined);
  if (d.title) await chrome.action.setTitle({ tabId, title: d.title }).catch(() => undefined);
  if (!d.autoCapture || running || !memberId || !kind) return;
  const target = targets.find((t) => t.kind === kind && t.code === issuer.code && t.due && (!t.profileId || t.profileId === memberId));
  if (!target) return;
  const text = (await readTab(tabId, issuer).catch(() => null))?.text ?? null;
  if (pageGate(tab.url as string, text, (h) => hostMatches(h, issuer.domains)) !== 'ready') return;
  await chrome.storage.local.set({ autoRead: { ...lastAuto, [key]: Date.now() } });
  const r = await readAndSend(tabId, target, issuer, memberId);
  await progress(target.id, memberId, r.state, `Read automatically on your visit: ${r.message}`);
  await chrome.action.setBadgeText({ tabId, text: r.state === 'DONE' ? '✓' : '!' }).catch(() => undefined);
  if (r.state === 'DONE') await dueTargets(true);
}
