/**
 * Unified MV3 background worker for PointWise Companion.
 * Combines:
 *  - Checkout Advisor (local merchant host lookup -> /companion/recommend -> optional Shadow DOM pill)
 *  - Cards & Offers extension (statement download watcher, credit/offer capture, due target refresh)
 *  - Loyalty Sync extension (program auto-capture, Refresh workflow, due target refresh)
 * Guarded with optional chaining for Chrome, Edge, Firefox, and Safari Web Extensions.
 */
import { joinFrames, pageTextScript as cardsTextScript, hostMatches, type IssuerInfo, type PageRead } from './cards-capture.js';
import { buildOverlaySpec, companionTooltip, findMerchantForHost, injectCheckoutOverlayScript, type CompanionAdvice } from './checkout-advisor.js';
import { bridgeMatches, parsePageRequest, senderAllowed, targetsToRefresh } from './common/bridge-protocol.js';
import { pageGate } from './common/page-gate.js';
import { serversFrom } from './common/servers.js';
import { autoKey, cleanAutoSettings, visitDecision, type DueTarget } from './common/visit.js';
import { ISSUERS } from './issuers.generated.js';
import {
  buildPayload,
  pageRewardsExtractionScript,
  pageTextScript as loyaltyTextScript,
  parseRewardsExtraction,
  postSnapshot,
  sha256Hex,
  type CaptureFor,
  type ParsedRewardsExtraction,
  type ProgramInfo,
  type RawPageExtraction,
} from './loyalty-capture.js';
import { MERCHANTS } from './merchants.generated.js';
import { PROGRAMS } from './programs.generated.js';
import { classifyPage, nextStep, pageUrlFor, POLL_MS, refreshable, type RefreshStatus } from './refresh.js';
import { isStatementDownload, watchActive, type Caught, type DownloadSeen, type Watch } from './statements.js';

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
    onMessage: { addListener(f: (msg: unknown, sender: { origin?: string; url?: string; tab?: Tab }, reply: (r: unknown) => void) => boolean | void): void };
    onStartup: { addListener(f: () => void): void };
    onInstalled: { addListener(f: () => void): void };
    getManifest(): { version: string };
  };
  tabs: { create(o: { url: string; active: boolean }): Promise<Tab>; get(id: number): Promise<Tab>; update(id: number, o: { active?: boolean; url?: string }): Promise<Tab>; remove(id: number): Promise<void>; onUpdated: { addListener(f: (id: number, info: { status?: string }, tab: Tab) => void): void } };
  windows: { update(id: number, o: { focused: boolean }): Promise<unknown> };
  scripting: {
    executeScript<A extends unknown[], R>(o: { target: { tabId: number; allFrames?: boolean }; func: (...a: A) => R; args?: A }): Promise<Array<{ result?: Awaited<R> }>>;
    registerContentScripts(s: Array<{ id: string; matches: string[]; js: string[]; runAt: string; persistAcrossSessions?: boolean }>): Promise<void>;
    unregisterContentScripts(f?: { ids: string[] }): Promise<void>;
  };
  notifications?: { create(id: string, o: { type: 'basic'; iconUrl: string; title: string; message: string; requireInteraction?: boolean }): Promise<string>; clear(id: string): Promise<boolean> };
  action: { setBadgeText(o: { text: string; tabId?: number }): Promise<void>; setBadgeBackgroundColor(o: { color: string; tabId?: number }): Promise<void>; setTitle(o: { title: string; tabId?: number }): Promise<void> };
  downloads?: {
    onCreated: { addListener(f: (d: DownloadItem) => void): void };
    onChanged: { addListener(f: (d: { id: number; filename?: { current?: string }; mime?: { current?: string } }) => void): void };
    search(q: { id: number }): Promise<DownloadItem[]>;
  };
  sidePanel?: { setPanelBehavior(o: { openPanelOnActionClick: boolean }): Promise<void> };
};

void chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => undefined);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const BRIDGE_ID = 'pw-bridge-companion';
const DUE_TTL_MS = 15 * 60_000;
const SIGN_IN_WAIT_MS = 10 * 60_000;
const waiting = new Set<number>();
let running = false;
let runFor: CaptureFor | null = null;
const progressFor = new Map<string, string>();

// ── Statement Download Watcher (Safari-safe) ──────────────────────────────────
async function considerDownload(d: DownloadItem, late: boolean) {
  const s = await chrome.storage.local.get(['watch']);
  const w = s.watch as Watch | undefined;
  if (!w || !watchActive(w, Date.now())) return;
  const issuer = ISSUERS.find((i) => i.code === w.issuerCode);
  if (!issuer) return;
  if (!isStatementDownload(d, issuer)) {
    if (!late && !d.filename) waiting.add(d.id);
    return;
  }
  waiting.delete(d.id);
  const caught: Caught = { memberId: w.memberId, issuerCode: w.issuerCode, tabId: w.tabId, url: d.finalUrl || d.url, filename: (d.filename ?? '').split(/[\\/]/).pop() ?? '', mime: d.mime ?? '', at: Date.now() };
  await chrome.storage.local.set({ caught, watch: null });
}

chrome.downloads?.onCreated.addListener((d) => void considerDownload(d, false));
chrome.downloads?.onChanged.addListener((delta) => {
  if (!waiting.has(delta.id) || !delta.filename?.current) return;
  void chrome.downloads?.search({ id: delta.id }).then(([d]) => d && considerDownload(d, true));
});

// ── Server Connection & Bridge Sync ───────────────────────────────────────────
async function conn(): Promise<{ server: string; token: string } | null> {
  const s = await chrome.storage.local.get(['server', 'servers', 'token']);
  const server = (s.server as string | undefined) ?? serversFrom(s)[0];
  return server && typeof s.token === 'string' && s.token ? { server, token: s.token } : null;
}

async function syncBridge() {
  const saved = await chrome.storage.local.get(['servers', 'server']);
  const matches: string[] = [];
  for (const m of bridgeMatches(serversFrom(saved))) if (await chrome.permissions.contains({ origins: [m] }).catch(() => false)) matches.push(m);
  await chrome.scripting.unregisterContentScripts({ ids: [BRIDGE_ID] }).catch(() => undefined);
  if (matches.length) {
    await chrome.scripting.registerContentScripts([{ id: BRIDGE_ID, matches, js: ['common/bridge.js'], runAt: 'document_idle', persistAcrossSessions: true }]).catch(() => undefined);
  }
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
  await fetch(`${c.server}/api/v1/sync-status/extension/progress`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${c.token}` },
    body: JSON.stringify({ targetId, householdMemberId: memberId, state, message: message.slice(0, 300) }),
  }).catch(() => undefined);
}

// ── Loyalty Refresh Workflow ──────────────────────────────────────────────────
async function setLoyaltyStatus(s: RefreshStatus) {
  const saved = await chrome.storage.local.get(['refreshStatus']);
  const list = ((saved.refreshStatus as RefreshStatus[]) ?? []).filter((x) => `${x.memberId ?? '-'}:${x.code}` !== `${s.memberId ?? '-'}:${s.code}`);
  list.push(s);
  await chrome.storage.local.set({ refreshStatus: list });
}

const PROGRESS_MAP: Partial<Record<RefreshStatus['state'], string>> = {
  opening: 'RUNNING', reading: 'RUNNING', 'sign-in': 'SIGN_IN', read: 'DONE',
  failed: 'FAILED', skipped: 'SKIPPED', mismatch: 'MISMATCH', blocked: 'REFUSED',
  'not-signed-in': 'SIGN_IN', 'no-balance': 'FAILED', 'no-page': 'FAILED',
};

const status = async (p: ProgramInfo, state: RefreshStatus['state'], message: string) => {
  await setLoyaltyStatus({ code: p.code, name: p.name, memberId: runFor?.householdMemberId ?? null, state, message, at: new Date().toISOString() });
  const targetId = progressFor.get(p.code);
  const mapped = PROGRESS_MAP[state];
  if (targetId && mapped && runFor?.householdMemberId) await progress(targetId, runFor.householdMemberId, mapped, message);
};

async function readLoyaltyText(tab: Tab, p: ProgramInfo): Promise<{ text: string; ext?: ParsedRewardsExtraction } | null> {
  if (!tab.id || !tab.url) return null;
  try {
    const u = new URL(tab.url);
    if (u.protocol !== 'https:' || !hostMatches(u.hostname, p.domains)) return null;
    const frames = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: pageRewardsExtractionScript });
    const raw: RawPageExtraction = {
      text: frames.map((f) => f.result?.text).filter(Boolean).join('\n'),
      switcherLabels: frames.flatMap((f) => f.result?.switcherLabels ?? []),
      tileSnippets: frames.flatMap((f) => f.result?.tileSnippets ?? []),
      switcherAccountIds: Object.assign({}, ...frames.map((f) => f.result?.switcherAccountIds ?? {})),
      selectedSwitcherLabel: frames.map((f) => f.result?.selectedSwitcherLabel).find(Boolean) ?? null,
    };
    const ext = parseRewardsExtraction(raw);
    if (ext.text) return { text: ext.text, ext };
    const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: loyaltyTextScript });
    return res?.result ? { text: res.result } : null;
  } catch {
    return null;
  }
}

async function refreshLoyaltyOne(p: ProgramInfo, server: string, token: string, learned: Record<string, string> | undefined) {
  const url = pageUrlFor(p, learned);
  await status(p, 'opening', 'Opening the account page…');
  let tab = await chrome.tabs.create({ url, active: false });
  const tabId = tab.id!;
  const started = Date.now();
  let askedAt: number | null = null;
  const notifyId = `pw-companion-l-${p.code}`;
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
      const read = await readLoyaltyText(tab, p);
      const state = classifyPage(tab.url ?? '', read?.text ?? null, p);
      const step = nextStep(state, Date.now() - started, askedAt, p);
      if (step.do === 'wait') {
        if (step.ask) {
          askedAt = Date.now();
          await chrome.tabs.update(tabId, { active: true });
          if (tab.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true });
          await chrome.action.setBadgeText({ text: '!' });
          await chrome.notifications?.create(notifyId, { type: 'basic', iconUrl: 'icons/icon-128.png', title: `Sign in to ${p.name}`, message: 'Finish signing in; PointWise Companion will read your balance.', requireInteraction: true }).catch(() => '');
          await status(p, 'sign-in', 'Waiting for sign-in in the active tab.');
        }
        continue;
      }
      if (step.do === 'stop') {
        await status(p, step.outcome, step.message);
        return;
      }
      await status(p, 'reading', 'Reading balance…');
      const payload = await buildPayload(p, read?.text ?? '', new Date(), runFor);
      if ('error' in payload) {
        await status(p, 'failed', payload.error);
        return;
      }
      if (read?.ext?.cards.length) payload.cards = read.ext.cards;
      if (read?.ext?.reportedTotal !== undefined) payload.reportedTotal = read.ext.reportedTotal;
      const sent = await postSnapshot(server, token, payload);
      await status(p, sent.ok ? 'read' : sent.mismatch ? 'mismatch' : 'failed', sent.message);
      if (sent.ok) await chrome.tabs.remove(tabId).catch(() => undefined);
      return;
    }
  } finally {
    await chrome.notifications?.clear(notifyId).catch(() => false);
  }
}

async function refreshLoyaltyAll(codes: string[], member: CaptureFor | null) {
  if (running) return;
  running = true;
  runFor = member;
  try {
    const c = await conn();
    const saved = await chrome.storage.local.get(['acked', 'refreshUrls']);
    const acked = new Set((saved.acked as string[]) ?? []);
    if (!c) return;
    const list = refreshable(PROGRAMS, codes).filter((p) => acked.has(p.code));
    await chrome.action.setBadgeBackgroundColor({ color: '#2563eb' });
    for (const p of list) {
      await chrome.action.setBadgeText({ text: '…' });
      await refreshLoyaltyOne(p, c.server, c.token, saved.refreshUrls as Record<string, string> | undefined).catch((e) => status(p, 'failed', (e as Error).message));
    }
  } finally {
    running = false;
    runFor = null;
    progressFor.clear();
    await chrome.action.setBadgeText({ text: '' });
  }
}

// ── Cards Refresh Workflow ────────────────────────────────────────────────────
async function readBankTab(tabId: number, issuer: IssuerInfo) {
  const res = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: cardsTextScript });
  return joinFrames(res.map((r) => r.result as PageRead | undefined), issuer.domains);
}

async function postApi(path: string, body: unknown): Promise<{ ok: boolean; body: Record<string, unknown> }> {
  const c = await conn();
  if (!c) return { ok: false, body: { message: 'Not connected to PointWise.' } };
  try {
    const r = await fetch(`${c.server}/api/v1/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${c.token}` }, body: JSON.stringify(body) });
    return { ok: r.ok, body: (await r.json().catch(() => ({}))) as Record<string, unknown> };
  } catch {
    return { ok: false, body: { message: 'Could not reach your PointWise server.' } };
  }
}

async function readAndSendBank(tabId: number, t: ServerTarget, issuer: IssuerInfo, memberId: string): Promise<{ state: string; message: string }> {
  const read = await readBankTab(tabId, issuer).catch(() => null);
  const text = (read?.text ?? '').slice(0, 60_000);
  if (text.length < 10) return { state: 'FAILED', message: 'The page had no readable text.' };
  const pageHash = (await sha256Hex(text)).slice(0, 32);
  const capturedAt = new Date().toISOString();
  if (t.kind === 'CARD_CREDITS') {
    const walletCardId = t.key.split(':')[1];
    const r = await postApi('card-extension/benefits/snapshot', { householdMemberId: memberId, issuerCode: issuer.code, walletCardId, text, pageHash, capturedAt, preview: false, ...(read?.path ? { pagePath: read.path } : {}) });
    const b = r.body as { accepted?: boolean; status?: string; reason?: string; updated?: number; created?: number; message?: string };
    if (!r.ok) return { state: 'FAILED', message: String(b.message ?? 'PointWise refused the read.') };
    if (b.status === 'MEMBER_MISMATCH') return { state: 'MISMATCH', message: b.reason ?? 'Member mismatch.' };
    return b.accepted ? { state: 'DONE', message: `Credits: ${b.updated ?? 0} updated, ${b.created ?? 0} added.` } : { state: 'FAILED', message: b.reason ?? 'No credit progress found.' };
  }
  const r = await postApi('offer-automation/extension/snapshot', { issuer: issuer.name, householdMemberId: memberId, text, pageHash, capturedAt, ...(read?.path ? { pagePath: read.path } : {}) });
  const b = r.body as { accepted?: boolean; reason?: string; found?: number; mismatch?: unknown; message?: string };
  if (!r.ok) return { state: 'FAILED', message: String(b.message ?? 'PointWise refused the read.') };
  if (b.mismatch) return { state: 'MISMATCH', message: b.reason ?? 'Member mismatch.' };
  return b.accepted ? { state: 'DONE', message: `${b.found ?? 0} offer(s) read.` } : { state: 'FAILED', message: b.reason ?? 'No offers found.' };
}

async function refreshCardTarget(t: ServerTarget, memberId: string) {
  const issuer = ISSUERS.find((i) => i.code === t.code);
  if (!issuer) return progress(t.id, memberId, 'SKIPPED', 'Issuer not recognized.');
  const url = t.kind === 'CARD_CREDITS' ? issuer.creditsUrl : t.kind === 'CARD_OFFERS' ? issuer.offersUrl : issuer.statementsUrl;
  if (!url) return progress(t.id, memberId, 'SKIPPED', 'Open page manually.');
  const byHand = !issuer.scripted || t.kind === 'CARD_STATEMENT' || (t.kind === 'CARD_CREDITS' && issuer.creditTracker !== 'TRACKER');
  const granted = await chrome.permissions.contains({ origins: issuer.domains.map((d) => `https://*.${d}/*`) }).catch(() => false);
  if (!granted && !byHand) return progress(t.id, memberId, 'SKIPPED', `Grant access to ${issuer.name} in Companion panel.`);
  let tab = await chrome.tabs.create({ url, active: false });
  const tabId = tab.id as number;
  if (byHand) {
    await chrome.notifications?.create(`pw-c-${t.id}`, { type: 'basic', iconUrl: 'icons/icon-128.png', title: `${issuer.name}: your click`, message: 'Open PointWise Companion panel to finish this action.', requireInteraction: false }).catch(() => '');
    return progress(t.id, memberId, 'SKIPPED', 'Opened for you: finish in Companion panel.');
  }
  await progress(t.id, memberId, 'RUNNING', 'Opening page…');
  const started = Date.now();
  let asked = false;
  for (;;) {
    await sleep(POLL_MS);
    try {
      tab = await chrome.tabs.get(tabId);
    } catch {
      return progress(t.id, memberId, 'SKIPPED', 'Tab closed.');
    }
    if (tab.status === 'loading') continue;
    const text = (await readBankTab(tabId, issuer).catch(() => null))?.text ?? null;
    const gate = pageGate(tab.url ?? '', text, (h) => hostMatches(h, issuer.domains));
    if (gate === 'blocked') return progress(t.id, memberId, 'REFUSED', `${issuer.name} blocked automated read.`);
    if (gate === 'ready') {
      const r = await readAndSendBank(tabId, t, issuer, memberId);
      return progress(t.id, memberId, r.state, r.message);
    }
    if (gate === 'sign-in' && !asked) {
      asked = true;
      await chrome.tabs.update(tabId, { active: true });
      if (tab.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true });
      await progress(t.id, memberId, 'SIGN_IN', 'Waiting for sign-in.');
    }
    if (Date.now() - started > SIGN_IN_WAIT_MS) return progress(t.id, memberId, 'SKIPPED', 'Timed out waiting for sign-in.');
  }
}

async function refreshCardTargets(list: ServerTarget[], memberId: string) {
  if (running) return;
  running = true;
  try {
    for (const t of list) {
      await refreshCardTarget(t, memberId).catch((e) => progress(t.id, memberId, 'FAILED', (e as Error).message));
    }
  } finally {
    running = false;
    await dueTargets(true);
  }
}

// ── Unified Bridge & Message Listener ─────────────────────────────────────────
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  const m = msg as { type?: string; codes?: unknown; member?: unknown; data?: unknown };
  if (m?.type === 'refresh' && Array.isArray(m.codes)) {
    if (running) {
      reply({ started: false, reason: 'A refresh is already running.' });
      return;
    }
    const mb = m.member as { householdMemberId?: string; householdMemberRole?: string } | undefined;
    const member = mb?.householdMemberId ? { householdMemberId: mb.householdMemberId, householdMemberRole: mb.householdMemberRole ?? '' } : null;
    void refreshLoyaltyAll(m.codes.filter((c): c is string => typeof c === 'string'), member);
    reply({ started: true });
    return;
  }
  if (m?.type === 'pw-bridge') {
    void (async () => {
      const saved = await chrome.storage.local.get(['servers', 'server', 'household', 'memberId', 'acked']);
      if (!senderAllowed(sender.origin ?? sender.url, serversFrom(saved))) return reply(null);
      const req = parsePageRequest(m.data);
      if (!req) return reply(null);
      if (req.type === 'hello') {
        return reply({
          type: 'hello',
          requestId: req.requestId,
          extension: 'companion',
          version: chrome.runtime.getManifest().version,
          memberId: (saved.memberId as string) ?? null,
          capabilities: ['refresh-stale', 'badge', 'auto-capture', 'checkout-advisor'],
        });
      }
      const due = await dueTargets(true);
      const acked = new Set((saved.acked as string[]) ?? []);
      if (req.to === 'loyalty') {
        const codes: string[] = [];
        const started: string[] = [];
        const skipped: Array<{ label: string; reason: string }> = [];
        for (const t of targetsToRefresh(due, req.targetIds, req.memberId, ['LOYALTY_ACCOUNT'])) {
          const p = PROGRAMS.find((x) => x.code === t.code);
          if (!p?.refresh?.auto || !acked.has(p.code)) skipped.push({ label: t.label, reason: 'Acknowledge & grant permissions in Companion.' });
          else {
            codes.push(p.code);
            progressFor.set(p.code, t.id);
            started.push(t.label);
          }
        }
        reply({ type: 'refresh-stale', requestId: req.requestId, extension: 'loyalty', started, skipped });
        if (codes.length) void refreshLoyaltyAll(codes, { householdMemberId: req.memberId, householdMemberRole: '' });
      } else {
        const list = targetsToRefresh(due, req.targetIds, req.memberId, ['CARD_CREDITS', 'CARD_OFFERS', 'CARD_STATEMENT']);
        const go = list.filter((t) => !!t.code && acked.has(t.code));
        const skipped = list.filter((t) => !go.includes(t)).map((t) => ({ label: t.label, reason: 'Confirm bank terms in Companion.' }));
        reply({ type: 'refresh-stale', requestId: req.requestId, extension: 'cards', started: go.map((t) => t.label), skipped });
        if (go.length) void refreshCardTargets(go, req.memberId);
      }
    })();
    return true;
  }
});

// ── Tab Visit Handler: Issuers + Loyalty + Shopping Merchant Advisor ──────────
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

  // 1) Local-only check for bank issuer and/or rewards program (dual support on bank rewards portals)
  const program = u.protocol === 'https:' ? PROGRAMS.find((p) => hostMatches(u.hostname, p.domains)) : undefined;
  const issuer = u.protocol === 'https:' ? ISSUERS.find((i) => hostMatches(u.hostname, i.domains)) : undefined;
  const onRewardsPortal = Boolean(program && (/ultimatereward|thankyou|membershiprewards|rewards|points|redemption/i.test(u.hostname) || /ultimatereward|thankyou|membershiprewards|rewards|points|redemption/i.test(u.pathname)));
  if (issuer && !onRewardsPortal) {
    const granted = await chrome.permissions.contains({ origins: [`${u.origin}/*`] }).catch(() => false);
    const saved = await chrome.storage.local.get(['memberId', 'autoCapture', 'autoRead']);
    const memberId = (saved.memberId as string | undefined) ?? null;
    const targets = granted ? await dueTargets() : [];
    const lastAuto = (saved.autoRead as Record<string, number> | undefined) ?? {};
    const d = visitDecision({ protocol: u.protocol, code: issuer.code, autoAllowed: issuer.scripted, granted, accountPage: false, memberId, targets, settings: cleanAutoSettings(saved.autoCapture), lastAutoAt: lastAuto[autoKey(memberId, issuer.code)] ?? null, now: Date.now() });
    await chrome.action.setBadgeBackgroundColor({ tabId, color: d.badge === '!' ? '#b45309' : '#2563eb' }).catch(() => undefined);
    await chrome.action.setBadgeText({ tabId, text: d.badge }).catch(() => undefined);
    if (d.title) await chrome.action.setTitle({ tabId, title: d.title }).catch(() => undefined);
    return;
  }

  // 2) Local-only check for loyalty program
  if (program) {
    await chrome.action.setBadgeBackgroundColor({ tabId, color: '#2563eb' }).catch(() => undefined);
    await chrome.action.setBadgeText({ tabId, text: '•' }).catch(() => undefined);
    await chrome.action.setTitle({ tabId, title: `PointWise Companion · ${program.name}` }).catch(() => undefined);
    return;
  }

  // 3) Local-only check against MERCHANTS before contacting PointWise API (Privacy-first!)
  const merchant = findMerchantForHost(u.hostname, MERCHANTS);
  if (!merchant) {
    await chrome.action.setBadgeText({ tabId, text: '' }).catch(() => undefined);
    await chrome.action.setTitle({ tabId, title: 'PointWise Companion' }).catch(() => undefined);
    return;
  }

  const c = await conn();
  if (!c) {
    await chrome.action.setBadgeBackgroundColor({ tabId, color: '#0f172a' }).catch(() => undefined);
    await chrome.action.setBadgeText({ tabId, text: '$' }).catch(() => undefined);
    await chrome.action.setTitle({ tabId, title: `PointWise Companion · ${merchant.name} (sign in via panel)` }).catch(() => undefined);
    return;
  }

  try {
    const r = await fetch(`${c.server}/api/v1/companion/recommend?host=${encodeURIComponent(u.hostname)}&amountCents=10000`, {
      headers: { authorization: `Bearer ${c.token}` },
    });
    if (!r.ok) return;
    const advice = (await r.json()) as CompanionAdvice;
    if (!advice.matched) return;
    await chrome.action.setBadgeBackgroundColor({ tabId, color: '#16a34a' }).catch(() => undefined);
    await chrome.action.setBadgeText({ tabId, text: advice.activeOffers?.length ? `${advice.activeOffers.length}!` : '$' }).catch(() => undefined);
    await chrome.action.setTitle({ tabId, title: companionTooltip(advice) }).catch(() => undefined);

    const prefs = await chrome.storage.local.get(['checkoutOverlay']);
    const overlayEnabled = typeof prefs.checkoutOverlay === 'boolean' ? prefs.checkoutOverlay : true;
    const siteGranted = await chrome.permissions.contains({ origins: [`${u.origin}/*`] }).catch(() => false);
    if (overlayEnabled && siteGranted) {
      const spec = buildOverlaySpec(advice, c.server);
      if (spec) {
        await chrome.scripting.executeScript({ target: { tabId }, func: injectCheckoutOverlayScript, args: [spec] }).catch(() => undefined);
      }
    }
  } catch {
    // ignore transient offline errors
  }
}
