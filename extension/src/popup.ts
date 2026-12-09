/**
 * The popup: a quick card for the open tab (its program, the member's account, Capture) and a button to the side
 * panel, where everything else lives (panel.ts). Chrome closes a popup when it shows a permission prompt, so Capture
 * runs here only when access is already allowed; otherwise it opens the panel, which stays open for the prompt.
 */
import { checkCapture, type ProgramInfo } from './capture.js';
import { activeServer, captureOrigins, chromeApi, currentTab, loadSaved, readPageExtraction, sendCapture, type Tab } from './actions.js';
import { accountNote, defaultMember, memberFields, memberLabel, type HouseholdMember } from './household.js';
import { PROGRAMS } from './programs.generated.js';
import { ago, CATEGORY_LABEL, detectForTab, type TabMatch } from './view-model.js';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (t: unknown) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const say = (text: string, kind: 'ok' | 'error' | 'info' = 'info') => {
  $('status').textContent = text;
  $('status').className = kind;
};

let tab: Tab | undefined;
let match: TabMatch = { kind: 'none' };
let member: HouseholdMember | null = null;
let ready = false;

async function load() {
  const s = await loadSaved();
  tab = await currentTab();
  member = defaultMember(s.household, s.memberId);
  $('who').textContent = member ? `for ${memberLabel(member)}` : '';
  match = detectForTab(tab?.url, PROGRAMS, s.links, s.household, member);
  ready = s.servers.length > 0 && !!s.token;
  const card = $('card');
  if (!ready) {
    card.innerHTML = '<p>Set up your PointWise address and token in the panel first.</p>';
    return;
  }
  if (match.kind === 'none') {
    card.innerHTML = `<p>Open a loyalty program's account page to capture it.</p><p class="muted small">${PROGRAMS.length} programs recognised.</p>`;
    return;
  }
  if (match.kind === 'unknown') {
    card.innerHTML = `<div class="title">${esc(match.host)}</div><p class="muted">PointWise does not know this site. Open the panel to link it to one of your accounts.</p>`;
    return;
  }
  const p = match.program;
  const a = match.accounts[0];
  const note = !member ? '' : !match.accounts.length ? accountNote(s.household, member, p) : match.accounts.length > 1 ? `${match.accounts.length} accounts: choose one in the panel.` : `${a.accountLast4 ? `…${a.accountLast4}` : 'no number'}${typeof a.balance === 'number' ? ` · ${a.balance.toLocaleString('en-US')} ${a.unit ?? 'points'}` : ''}${a.lastObservedAt ? ` · read ${ago(a.lastObservedAt, new Date())}` : ''}`;
  const quick = match.accounts.length <= 1 && (!member || match.accounts.length === 1) && s.acked.includes(p.code);
  card.innerHTML = `<div class="title">${esc(p.name)} <span class="badge">${esc(CATEGORY_LABEL[p.category ?? 'OTHER'])}</span></div>${note ? `<p class="muted">${esc(note)}</p>` : ''}
    <button id="capture" type="button" class="primary">${quick ? 'Capture this page' : 'Capture in the panel'}</button>`;
  $('capture').addEventListener('click', () => void (quick ? capture(p, s.servers, s.token, a?.accountId) : openPanel()));
}

async function capture(program: ProgramInfo, servers: string[], token: string, accountId?: string) {
  if (!tab?.id || !tab.url) return;
  const check = checkCapture(tab.url, program.code, [program]);
  if (!check.ok) return say(check.reason, 'error');
  const server = await activeServer(servers);
  if (!server) return say('None of your PointWise addresses answered.', 'error');
  // without access already allowed, the prompt would close this popup: the panel asks instead
  if (!(await chromeApi().permissions.contains({ origins: captureOrigins(server, program) }))) return openPanel();
  say('Reading the page…');
  const ext = await readPageExtraction(tab.id);
  const sent = await sendCapture({ server, token, program, text: ext.text, cards: ext.cards, reportedTotal: ext.reportedTotal, member: member ? { ...memberFields(member), ...(accountId ? { accountId } : {}) } : null });
  if (sent.review || sent.mismatch) {
    say(sent.review ? 'Only part of the page could be read: check it in the panel.' : sent.message, 'info');
    return openPanel();
  }
  say(sent.message, sent.ok ? 'ok' : 'error');
}

async function openPanel() {
  try {
    const w = await chromeApi().windows.getCurrent();
    if (chromeApi().sidePanel && w.id !== undefined) {
      await chromeApi().sidePanel!.open({ windowId: w.id });
      window.close();
      return;
    }
  } catch {
    // fall through
  }
  say('Open the panel from the PointWise icon’s right-click menu, or update Chrome.', 'error');
}

$('open-panel').addEventListener('click', () => void openPanel());
void load().catch(() => say('Something went wrong. Open the panel instead.', 'error'));
