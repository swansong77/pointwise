import { buildPayload, checkCapture, normalizeServer, pageTextScript, postSnapshot, programForHost, tokenLooksValid, type CaptureFor, type ProgramInfo } from './capture.js';
import { accountNote, defaultMember, fetchHousehold, memberFields, memberLabel, type HouseholdContext, type HouseholdMember } from './household.js';
import { PROGRAMS } from './programs.generated.js';
import { learnableUrl, originsFor, refreshable, type RefreshStatus } from './refresh.js';

// Minimal typing for the browser extension API (no external type package needed).
declare const chrome: {
  storage: { local: { get(k: string[]): Promise<Record<string, unknown>>; set(v: Record<string, unknown>): Promise<void> }; onChanged: { addListener(f: (changes: Record<string, unknown>) => void): void } };
  runtime: { sendMessage(m: unknown): Promise<{ started?: boolean; reason?: string } | undefined> };
  tabs: { query(q: { active: boolean; currentWindow: boolean }): Promise<Array<{ id?: number; url?: string }>> };
  scripting: { executeScript(o: { target: { tabId: number }; func: () => string }): Promise<Array<{ result?: string }>> };
  permissions: { request(p: { origins: string[] }): Promise<boolean> };
};

// Chrome closes this popup when it shows its permission prompt, and the popup's code stops with it. So everything that
// must outlive the prompt is written to storage before asking (not awaited: awaiting first can lose the click that
// Chrome requires for the prompt), and the background worker starts a pending refresh once the permission is granted.
let ackedCache: string[] = [];
/** The household as last read from PointWise, and the member captures are for. */
let household: HouseholdContext | null = null;
let member: HouseholdMember | null = null;
/** A capture the server held back because the page looked like another member's (cleared on any member change). */
let held: { program: ProgramInfo; text: string; tabUrl: string; forMember: string } | null = null;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const say = (text: string, kind: 'ok' | 'error' | 'info' = 'info') => {
  const el = $('status');
  el.textContent = text;
  el.className = kind;
};

async function load() {
  const saved = await chrome.storage.local.get(['server', 'token', 'program', 'acked', 'notice', 'household', 'memberId']);
  ackedCache = Array.isArray(saved.acked) ? (saved.acked as string[]) : [];
  household = (saved.household as HouseholdContext | undefined) ?? null;
  member = defaultMember(household, saved.memberId as string | undefined);
  renderMembers();
  $<HTMLInputElement>('server').value = (saved.server as string) ?? '';
  $<HTMLInputElement>('token').value = (saved.token as string) ?? '';
  if (typeof saved.notice === 'string' && saved.notice) {
    say(saved.notice, 'info');
    void chrome.storage.local.set({ notice: '' });
  }
  const select = $<HTMLSelectElement>('program');
  select.innerHTML = '<option value="">Choose a program…</option>' + PROGRAMS.map((p) => `<option value="${p.code}">${p.name}</option>`).join('');
  // pre-select the program the current tab belongs to
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let guess = '';
  try {
    guess = tab?.url ? (programForHost(new URL(tab.url).hostname, PROGRAMS)?.code ?? '') : '';
  } catch {
    guess = '';
  }
  select.value = guess || ((saved.program as string) ?? '');
  $<HTMLInputElement>('ack').checked = ackedCache.includes(select.value);
  renderNote();
}

// ── Household member ────────────────────────────────────────────────────────────
function renderMembers() {
  const sel = $<HTMLSelectElement>('member');
  sel.innerHTML = household?.members.length
    ? household.members.map((m) => `<option value="${esc(m.id)}">${esc(memberLabel(m))}</option>`).join('')
    : '<option value="">Load your household first</option>';
  sel.value = member?.id ?? '';
  sel.disabled = !household?.members.length;
}

function renderNote() {
  const p = PROGRAMS.find((x) => x.code === $<HTMLSelectElement>('program').value);
  $('member-note').textContent = p ? accountNote(household, member, p) : '';
}

/** Switching member drops anything held for the previous one and shows this member's refresh results. */
function chooseMember(id: string) {
  member = household?.members.find((m) => m.id === id) ?? member;
  held = null;
  $('mismatch').hidden = true;
  void chrome.storage.local.set({ memberId: member?.id ?? null });
  renderMembers();
  renderNote();
  void renderRefresh();
}

const forMember = (m: HouseholdMember | null, confirm = false): CaptureFor | null => (m ? { ...memberFields(m), ...(confirm && { confirmMember: true }) } : null);

/** Reads the household from PointWise (needs access to the server, asked for on this click when not given yet). */
async function loadMembers(ask: boolean) {
  const server = normalizeServer($<HTMLInputElement>('server').value);
  const token = $<HTMLInputElement>('token').value.trim();
  if (!server || !tokenLooksValid(token)) {
    if (ask) say('Enter your PointWise address and token first.', 'error');
    return;
  }
  if (ask) {
    const granted = await askAccess([`${server}/*`], { server, token, notice: 'Access to your PointWise server was allowed. Click Load again to read your household.' });
    if (granted !== true) return say('Allow access to your PointWise server to load your household.', 'error');
    void chrome.storage.local.set({ notice: '' });
  }
  const ctx = await fetchHousehold(server, token, new Date());
  if ('error' in ctx) {
    if (ask) say(ctx.error, 'error');
    return;
  }
  household = ctx;
  const saved = await chrome.storage.local.get(['memberId']);
  member = defaultMember(household, member?.id ?? (saved.memberId as string | undefined));
  await chrome.storage.local.set({ household, memberId: member?.id ?? null });
  renderMembers();
  renderNote();
  void renderRefresh();
  if (ask) say(`Household loaded: ${household.members.map(memberLabel).join(', ')}.`, 'ok');
}

/** Keeps the address and token as soon as they are typed, so they survive the popup closing. */
function saveSettings() {
  const server = normalizeServer($<HTMLInputElement>('server').value);
  const token = $<HTMLInputElement>('token').value.trim();
  const v: Record<string, unknown> = {};
  if (server) v.server = server;
  if (tokenLooksValid(token)) v.token = token;
  if (Object.keys(v).length) void chrome.storage.local.set(v);
}

/** Asks for site access. Storage writes in `before` are sent first, in the same click, so they survive the popup closing. */
async function askAccess(origins: string[], before: Record<string, unknown>): Promise<boolean | 'error'> {
  void chrome.storage.local.set(before);
  try {
    return await chrome.permissions.request({ origins });
  } catch {
    return 'error';
  }
}

async function capture() {
  const server = normalizeServer($<HTMLInputElement>('server').value);
  const token = $<HTMLInputElement>('token').value.trim();
  const code = $<HTMLSelectElement>('program').value;
  if (!server) return say('Enter your PointWise address (https, or http://localhost).', 'error');
  if (!tokenLooksValid(token)) return say('Paste the extension token from PointWise (it starts with pw_pat_).', 'error');
  if (!$<HTMLInputElement>('ack').checked) return say('Tick the box to confirm you have read the note about program terms.', 'error');
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url) return say('No page to capture.', 'error');
  const check = checkCapture(tab.url, code, PROGRAMS);
  if (!check.ok) return say(check.reason, 'error');
  if (household?.members.length && !member) return say('Choose the household member whose page this is.', 'error');
  const acked = [...new Set([...ackedCache, code])];
  const granted = await askAccess([`${server}/*`], { server, token, program: code, acked, notice: 'Access to your PointWise server was allowed. Click Capture this page again.' });
  if (granted === 'error') return say('Chrome did not show the permission prompt. Click Capture this page again.', 'error');
  if (!granted) return say('Permission to contact your PointWise server was declined.', 'error');
  void chrome.storage.local.set({ notice: '' });
  say('Reading the page…');
  const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: pageTextScript });
  held = null;
  $('mismatch').hidden = true;
  await send(server, token, check.program, res?.result ?? '', tab.url, member, false);
}

/** Sends one capture for a member; a page that looks like another member's is held, and the member decides. */
async function send(server: string, token: string, program: ProgramInfo, text: string, tabUrl: string, who: HouseholdMember | null, confirm: boolean) {
  const payload = await buildPayload(program, text, new Date(), forMember(who, confirm));
  if ('error' in payload) return say(payload.error, 'error');
  const sent = await postSnapshot(server, token, payload);
  if (sent.mismatch && who) {
    held = { program, text, tabUrl, forMember: who.id };
    const other = household?.members.find((m) => m.id === sent.mismatch!.memberId);
    $('mismatch-text').textContent = sent.message;
    $('mismatch-switch').textContent = `Switch to ${other ? memberLabel(other) : sent.mismatch.memberName} and save`;
    $('mismatch-switch').dataset.member = sent.mismatch.memberId;
    $('mismatch-keep').textContent = `Save to ${memberLabel(who)} anyway`;
    $('mismatch').hidden = false;
    return say('Nothing was saved yet: choose whose page this is.', 'info');
  }
  say(sent.message, sent.ok ? 'ok' : 'error');
  // a page that showed a balance becomes this program's account page for Refresh
  const page = sent.ok && program.refresh ? learnableUrl(tabUrl, program) : null;
  const code = program.code;
  if (page) {
    const s = await chrome.storage.local.get(['refreshUrls']);
    await chrome.storage.local.set({ refreshUrls: { ...((s.refreshUrls as Record<string, string>) ?? {}), [code]: page } });
  }
}

/** The member's answer to a held capture: switch to the member the page belongs to, or keep the chosen one. */
async function resolveHeld(switchTo: boolean) {
  const h = held;
  if (!h) return;
  const server = normalizeServer($<HTMLInputElement>('server').value);
  const token = $<HTMLInputElement>('token').value.trim();
  if (!server || !tokenLooksValid(token)) return;
  const targetId = switchTo ? $('mismatch-switch').dataset.member : h.forMember;
  const target = household?.members.find((m) => m.id === targetId) ?? null;
  if (!target) return say('That member is not in the household list; click Load.', 'error');
  if (switchTo) chooseMember(target.id);
  held = null;
  $('mismatch').hidden = true;
  // switching: the page is that member's, so it is saved for them; keeping: the chosen member, confirmed
  await send(server, token, h.program, h.text, h.tabUrl, target, !switchTo);
}

// ── Refresh balances ────────────────────────────────────────────────────────────
const REFRESH_PROGRAMS = PROGRAMS.filter((p) => p.refresh);

async function renderRefresh() {
  const saved = await chrome.storage.local.get(['refreshCodes', 'refreshStatus']);
  const chosen = new Set((saved.refreshCodes as string[]) ?? []);
  $('refresh-list').innerHTML = REFRESH_PROGRAMS.map((p) =>
    p.refresh!.auto
      ? `<label class="check"><input type="checkbox" data-code="${p.code}" ${chosen.has(p.code) ? 'checked' : ''}/> <span>${esc(p.name)}${member ? `<span class="acct">${esc(accountNote(household, member, p))}</span>` : ''}</span></label>`
      : `<p class="note muted">${esc(p.name)}: by hand only. ${esc(p.refresh!.note ?? '')}</p>`).join('');
  // only this member's results (each member's are kept apart)
  const list = ((saved.refreshStatus as RefreshStatus[]) ?? []).filter((s) => (s.memberId ?? null) === (member?.id ?? null));
  $('refresh-for').textContent = member ? `Results for ${memberLabel(member)}:` : '';
  $('refresh-status').innerHTML = list.map((s) => `<li class="${s.state === 'read' ? 'ok' : ['blocked', 'failed', 'not-signed-in', 'no-balance', 'no-page', 'mismatch'].includes(s.state) ? 'error' : 'info'}"><b>${esc(s.name)}</b>: ${esc(s.message)}</li>`).join('');
}

async function startRefresh() {
  const server = normalizeServer($<HTMLInputElement>('server').value);
  const token = $<HTMLInputElement>('token').value.trim();
  if (!server) return say('Enter your PointWise address (https, or http://localhost).', 'error');
  if (!tokenLooksValid(token)) return say('Paste the extension token from PointWise (it starts with pw_pat_).', 'error');
  const codes = Array.from(document.querySelectorAll<HTMLInputElement>('#refresh-list input[data-code]')).filter((i) => i.checked).map((i) => i.dataset.code!);
  const programs = refreshable(PROGRAMS, codes);
  if (!programs.length) return say('Choose at least one program to refresh.', 'error');
  if (!$<HTMLInputElement>('refresh-ack').checked) return say('Tick the box to confirm you have read the programs\' terms note.', 'error');
  if (household?.members.length && !member) return say('Choose the household member whose accounts to refresh.', 'error');
  // fixed for the whole run: switching member in this popup later does not change whose accounts it updates
  const who = forMember(member);
  // the server, plus each chosen program's own domains (asked once; nothing else)
  const origins = [`${server}/*`, ...originsFor(programs)];
  const acked = [...new Set([...ackedCache, ...programs.map((p) => p.code)])];
  // if Chrome closes this popup for the prompt, the background worker starts this pending refresh once access is allowed
  const granted = await askAccess(origins, { server, token, refreshCodes: codes, acked, pendingRefresh: { codes, origins, member: who, at: Date.now() } });
  if (granted === 'error') return say('Chrome did not show the permission prompt. Click Refresh selected again.', 'error');
  if (!granted) {
    void chrome.storage.local.set({ pendingRefresh: null });
    return say('The permission to open those sites was declined.', 'error');
  }
  const r = await chrome.runtime.sendMessage({ type: 'refresh', codes, member: who });
  if (r && r.started === false) return say(r.reason ?? 'A refresh is already running.', 'info');
  say(`Refreshing${member ? ` ${memberLabel(member)}'s accounts` : ''}. You can close this; tabs that need you will come forward.`, 'ok');
}

for (const id of ['server', 'token']) {
  $(id).addEventListener('input', saveSettings);
  $(id).addEventListener('change', saveSettings);
}
$('capture').addEventListener('click', () => void capture());
$('member').addEventListener('change', () => chooseMember($<HTMLSelectElement>('member').value));
$('load-members').addEventListener('click', () => void loadMembers(true));
$('mismatch-switch').addEventListener('click', () => void resolveHeld(true));
$('mismatch-keep').addEventListener('click', () => void resolveHeld(false));
$('refresh').addEventListener('click', () => void startRefresh());
$('program').addEventListener('change', () => void load().catch(() => undefined));
chrome.storage.onChanged.addListener((changes) => {
  if ('refreshStatus' in changes) void renderRefresh();
});
void load().then(() => loadMembers(false)).catch(() => undefined);
void renderRefresh();
