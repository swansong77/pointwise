import { buildPayload, checkCapture, normalizeServer, pageTextScript, postSnapshot, programForHost, tokenLooksValid } from './capture.js';
import { PROGRAMS } from './programs.generated.js';
import { originsFor, refreshable, type RefreshStatus } from './refresh.js';

// Minimal typing for the browser extension API (no external type package needed).
declare const chrome: {
  storage: { local: { get(k: string[]): Promise<Record<string, unknown>>; set(v: Record<string, unknown>): Promise<void> }; onChanged: { addListener(f: (changes: Record<string, unknown>) => void): void } };
  runtime: { sendMessage(m: unknown): Promise<{ started?: boolean; reason?: string } | undefined> };
  tabs: { query(q: { active: boolean; currentWindow: boolean }): Promise<Array<{ id?: number; url?: string }>> };
  scripting: { executeScript(o: { target: { tabId: number }; func: () => string }): Promise<Array<{ result?: string }>> };
  permissions: { request(p: { origins: string[] }): Promise<boolean> };
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const say = (text: string, kind: 'ok' | 'error' | 'info' = 'info') => {
  const el = $('status');
  el.textContent = text;
  el.className = kind;
};

async function load() {
  const saved = await chrome.storage.local.get(['server', 'token', 'program', 'acked']);
  $<HTMLInputElement>('server').value = (saved.server as string) ?? '';
  $<HTMLInputElement>('token').value = (saved.token as string) ?? '';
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
  $<HTMLInputElement>('ack').checked = Array.isArray(saved.acked) && (saved.acked as string[]).includes(select.value);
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
  if (!(await chrome.permissions.request({ origins: [`${server}/*`] }))) return say('Permission to contact your PointWise server was declined.', 'error');
  const saved = await chrome.storage.local.get(['acked']);
  const acked = new Set((saved.acked as string[]) ?? []);
  acked.add(code);
  await chrome.storage.local.set({ server, token, program: code, acked: [...acked] });
  say('Reading the page…');
  const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: pageTextScript });
  const payload = await buildPayload(check.program, res?.result ?? '', new Date());
  if ('error' in payload) return say(payload.error, 'error');
  const sent = await postSnapshot(server, token, payload);
  say(sent.message, sent.ok ? 'ok' : 'error');
}

// ── Refresh balances ────────────────────────────────────────────────────────────
const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const REFRESH_PROGRAMS = PROGRAMS.filter((p) => p.refresh);

async function renderRefresh() {
  const saved = await chrome.storage.local.get(['refreshCodes', 'refreshStatus']);
  const chosen = new Set((saved.refreshCodes as string[]) ?? []);
  $('refresh-list').innerHTML = REFRESH_PROGRAMS.map((p) =>
    p.refresh!.auto
      ? `<label class="check"><input type="checkbox" data-code="${p.code}" ${chosen.has(p.code) ? 'checked' : ''}/> ${esc(p.name)}</label>`
      : `<p class="note muted">${esc(p.name)}: by hand only. ${esc(p.refresh!.note ?? '')}</p>`).join('');
  const list = (saved.refreshStatus as RefreshStatus[]) ?? [];
  $('refresh-status').innerHTML = list.map((s) => `<li class="${s.state === 'read' ? 'ok' : ['blocked', 'failed', 'not-signed-in', 'no-balance'].includes(s.state) ? 'error' : 'info'}"><b>${esc(s.name)}</b>: ${esc(s.message)}</li>`).join('');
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
  // the server, plus each chosen program's own domains (asked once; nothing else)
  if (!(await chrome.permissions.request({ origins: [`${server}/*`, ...originsFor(programs)] }))) return say('The permission to open those sites was declined.', 'error');
  const saved = await chrome.storage.local.get(['acked']);
  const acked = new Set((saved.acked as string[]) ?? []);
  for (const p of programs) acked.add(p.code);
  await chrome.storage.local.set({ server, token, refreshCodes: codes, acked: [...acked] });
  const r = await chrome.runtime.sendMessage({ type: 'refresh', codes });
  if (r && r.started === false) return say(r.reason ?? 'A refresh is already running.', 'error');
  say('Refreshing. You can close this; tabs that need you will come forward.', 'ok');
}

$('capture').addEventListener('click', () => void capture());
$('refresh').addEventListener('click', () => void startRefresh());
$('program').addEventListener('change', () => void load().catch(() => undefined));
chrome.storage.onChanged.addListener((changes) => {
  if ('refreshStatus' in changes) void renderRefresh();
});
void load();
void renderRefresh();
