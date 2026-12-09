/**
 * The side panel: the extension's main view, open beside the page while the member signs in and captures.
 *
 *  This page  the program (or linked custom account) of the open tab, the member's account of it, and Capture; a
 *             partial reading opens a review form; an unknown site can be linked to one of the member's accounts.
 *  Programs   every account of the member by category (Airlines, Hotels, Bank rewards, Other), with search, status
 *             and Refresh; the rest of the catalog folded below.
 *  Activity   this member's Refresh results and the last reading.
 *  Settings   addresses (Tailscale https first, then LAN http), the token, the household, linked sites, debug.
 *
 * Nothing runs without a click; the page's text is read only on Capture, on the program's own site.
 */
import { analyzeRewardsExtraction, checkCapture, isPlainHttp, normalizeServer, tokenLooksValid, type CaptureFor, type PostResult, type ProgramInfo, type ReadField, type ReviewFields } from './capture.js';
import { activeServer, askAccess, captureOrigins, chromeApi, currentTab, loadSaved, readPage, readPageExtraction, sendCapture, serverOrigins, type Tab } from './actions.js';
import type { CardBalanceCandidate } from './capture.js';
import { accountNote, defaultMember, fetchHousehold, memberFields, memberLabel, type HouseholdAccount, type HouseholdContext, type HouseholdMember } from './household.js';
import { PROGRAMS } from './programs.generated.js';
import { autoFill, fillLoginForm } from './autologin.js';
import { learnableUrl, originsFor, refreshable, type RefreshStatus } from './refresh.js';
import { cleanServers } from './servers.js';
import { cleanAutoSettings } from './common/visit.js';
import { ago, balanceText, CATEGORIES, CATEGORY_LABEL, detectForTab, linkHost, programRows, type CategoryFilter, type Row, type SiteLink, type TabMatch } from './view-model.js';

type View = 'page' | 'programs' | 'activity' | 'settings';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (t: unknown) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const say = (text: string, kind: 'ok' | 'error' | 'info' = 'info') => {
  const el = $('status');
  el.textContent = text;
  el.className = kind;
};

let servers: string[] = [];
let server: string | null = null;
let token = '';
let household: HouseholdContext | null = null;
let member: HouseholdMember | null = null;
let acked: string[] = [];
let links: SiteLink[] = [];
let tab: Tab | undefined;
let match: TabMatch = { kind: 'none' };
let view: View = 'page';
let filter: { category: CategoryFilter; query: string } = { category: 'ALL', query: '' };
/** the account chosen on This page when the member has several of the program */
let chosenAccount: string | null = null;
/** a reading waiting for the member: the review form, or "whose page is this" */
let held: { program: ProgramInfo; text: string; tabUrl: string; who: HouseholdMember | null; accountId?: string; parsed: ReadField[]; review: boolean; mismatch?: PostResult['mismatch']; message: string } | null = null;
let lastResult: { text: string; kind: 'ok' | 'error' | 'info' } | null = null;

const forMember = (m: HouseholdMember | null, extra: Partial<CaptureFor> = {}): CaptureFor | null => (m ? { ...memberFields(m), ...extra } : null);

// ── loading ─────────────────────────────────────────────────────────────────────
async function load() {
  const s = await loadSaved();
  servers = s.servers;
  token = s.token;
  household = s.household;
  acked = s.acked;
  links = s.links;
  member = defaultMember(household, s.memberId);
  renderMembers();
  if (typeof s.notice === 'string' && s.notice) {
    say(s.notice, 'info');
    void chromeApi().storage.local.set({ notice: '' });
  }
  await onTabChange();
  if (!servers.length || !tokenLooksValid(token)) {
    setView('settings');
    say('Add your PointWise address and extension token to start.', 'info');
    return;
  }
  void connect(false);
}

/** Finds the address that answers, then reads the household (quietly unless asked). */
async function connect(loud: boolean) {
  $('conn').className = 'conn';
  $('conn').title = 'Connecting…';
  server = await activeServer(servers);
  if (!server) {
    $('conn').className = 'conn err';
    $('conn').title = 'None of your PointWise addresses answered';
    if (loud) say('None of your PointWise addresses answered. Check that you are on the home network or Tailscale, and that the server is running.', 'error');
    return;
  }
  $('conn').className = 'conn ok';
  $('conn').title = `Connected: ${server}${isPlainHttp(server) ? ' (http on the home network)' : ''}`;
  const ctx = await fetchHousehold(server, token, new Date());
  if ('error' in ctx) {
    if (loud) say(ctx.error, 'error');
    return;
  }
  household = ctx;
  member = defaultMember(household, member?.id);
  await chromeApi().storage.local.set({ household, memberId: member?.id ?? null });
  renderMembers();
  render();
  if (loud) say(`Connected to ${server}. Household: ${household.members.map(memberLabel).join(', ')}.`, 'ok');
}

async function onTabChange() {
  tab = await currentTab();
  if (held && held.tabUrl !== tab?.url) held = null;
  chosenAccount = null;
  detect();
  render();
}

function detect() {
  match = detectForTab(tab?.url, PROGRAMS, links, household, member);
}

// ── header ──────────────────────────────────────────────────────────────────────
function renderMembers() {
  const sel = $<HTMLSelectElement>('member');
  sel.innerHTML = household?.members.length ? household.members.map((m) => `<option value="${esc(m.id)}">${esc(memberLabel(m))}</option>`).join('') : '<option value="">No household loaded</option>';
  sel.value = member?.id ?? '';
  sel.disabled = !household?.members.length;
}

function chooseMember(id: string) {
  member = household?.members.find((m) => m.id === id) ?? member;
  held = null;
  chosenAccount = null;
  void chromeApi().storage.local.set({ memberId: member?.id ?? null });
  detect();
  render();
}

function setView(v: View) {
  view = v;
  for (const id of ['page', 'programs', 'activity', 'settings'] as View[]) {
    $(`view-${id}`).hidden = id !== v;
    $(`tab-${id}`).setAttribute('aria-selected', String(id === v));
  }
  render();
}

function render() {
  if (view === 'page') renderPage();
  else if (view === 'programs') renderPrograms();
  else if (view === 'activity') void renderActivity();
  else void renderSettings();
}

// ── This page ───────────────────────────────────────────────────────────────────
const accountLine = (a: HouseholdAccount) => `${a.accountLast4 ? `…${esc(a.accountLast4)}` : 'no number'}${typeof a.balance === 'number' ? ` · ${a.balance.toLocaleString('en-US')} ${esc(a.unit ?? 'points')}` : ''}${a.lastObservedAt ? ` · read ${esc(ago(a.lastObservedAt, new Date()))}` : ''}`;

function renderPage() {
  const el = $('view-page');
  const result = lastResult ? `<p class="${lastResult.kind === 'ok' ? 'muted' : ''}" role="note">${esc(lastResult.text)}</p>` : '';
  if (held) {
    el.innerHTML = held.mismatch ? mismatchHtml() : reviewHtml();
    return;
  }
  if (match.kind === 'none') {
    el.innerHTML = `<div class="card"><p>Open a loyalty program's account page in this tab: an airline, hotel, bank or shopping program.</p><p class="muted small">PointWise recognises ${PROGRAMS.length} programs. A program it does not know can be linked to one of your accounts here.</p></div>${result}`;
    return;
  }
  if (match.kind === 'unknown') {
    const mine = (household?.accounts ?? []).filter((a) => member && a.memberId === member.id && a.accountId);
    const opts = [...mine].sort((a, b) => Number(!!b.custom) - Number(!!a.custom) || String(a.name).localeCompare(String(b.name)));
    el.innerHTML = `<div class="card"><div class="title">${esc(match.host)}</div><p class="muted">PointWise does not know this site. If it is one of ${esc(member?.name ?? 'your')}'s programs, link it once and capture it from now on.</p>
      ${opts.length ? `<div class="field"><label for="link-account">Link this site to</label><select id="link-account">${opts.map((a) => `<option value="${esc(a.accountId)}">${esc(a.name ?? a.programCode)}${a.accountLast4 ? ` (…${esc(a.accountLast4)})` : ''}${a.custom ? ' · custom' : ''}</option>`).join('')}</select></div>
      <button class="primary" data-action="link">Link this site</button>` : `<p class="muted small">${member ? `${esc(member.name)} has no accounts in PointWise yet.` : 'Load your household in Settings first.'} Add the account in PointWise, then link this site.</p>`}</div>${result}`;
    return;
  }
  const p = match.program;
  const accts = match.accounts;
  if (accts.length && !accts.some((a) => a.accountId === chosenAccount)) chosenAccount = accts[0].accountId ?? null;
  const many = accts.length > 1;
  const ack = acked.includes(p.code) || match.kind === 'linked';
  el.innerHTML = `<div class="card">
      <div class="title">${esc(p.name)} <span class="badge">${esc(CATEGORY_LABEL[p.category ?? 'OTHER'])}</span>${match.kind === 'linked' ? '<span class="badge">linked site</span>' : ''}${p.tuned === false ? '<span class="badge" title="No tuned rules yet: you check what was read before it is saved">review</span>' : ''}</div>
      ${!member ? '<p class="muted small">Load your household in Settings to choose whose account this is.</p>' : !accts.length ? `<p class="muted">${esc(accountNote(household, member, p))}</p>` : many ? `<fieldset class="field" style="border:0;padding:0;margin:0"><legend class="small muted">Which of ${esc(member.name)}'s accounts?</legend>${accts.map((a) => `<label class="check"><input type="radio" name="acct" value="${esc(a.accountId)}" ${a.accountId === chosenAccount ? 'checked' : ''}/> <span>${accountLine(a)}</span></label>`).join('')}</fieldset>` : `<p>${esc(member.name)}'s account: ${accountLine(accts[0])}</p>`}
      ${ack ? '' : `<label class="check"><input id="ack" type="checkbox"/> <span>Some programs' terms restrict automated tools. This reads only the page I am viewing, on my click.</span></label>`}
      <button class="primary" data-action="capture" ${member && !accts.length ? 'disabled' : ''}>Capture this page</button>
      ${accts.find((a) => a.accountId === chosenAccount)?.autoLogin ? '<button class="secondary" data-action="fill" title="Fills the stored sign-in on this page; you press Sign in">Fill sign-in</button>' : ''}
      ${match.kind === 'linked' ? '<button class="secondary" data-action="unlink">Unlink this site</button>' : ''}
    </div>${result}`;
}

function reviewHtml(): string {
  const h = held!;
  const v = (f: ReadField['field']) => h.parsed.find((x) => x.field === f)?.value;
  const date = (x: unknown) => (typeof x === 'string' ? x.slice(0, 10) : '');
  return `<form class="card warn" id="review" novalidate>
      <div class="title">Check before saving · ${esc(h.program.name)}</div>
      <p>${esc(h.message)}</p>
      <p class="small">Nothing is saved until you press Save. Values you type are saved as your own entry; a later reading can still update them.</p>
      <div class="grid2">
        <div class="field"><label for="rv-balance">Balance (${esc(h.program.unit ?? 'points')})</label><input id="rv-balance" type="number" min="0" step="1" inputmode="numeric" value="${esc(v('balance') ?? '')}"/></div>
        <div class="field"><label for="rv-status">Status tier</label><input id="rv-status" type="text" maxlength="60" value="${esc(v('statusLevel') ?? '')}"/></div>
        <div class="field"><label for="rv-deadline">Status valid through</label><input id="rv-deadline" type="date" value="${esc(date(v('statusDeadline')))}"/></div>
        <div class="field"><label for="rv-expires">Points expire</label><input id="rv-expires" type="date" value="${esc(date(v('expiresAt')))}"/></div>
        <div class="field"><label for="rv-last4">Account number, last 4</label><input id="rv-last4" type="text" maxlength="4" inputmode="text" autocomplete="off" value="${esc(v('memberDigits') ?? '')}"/></div>
      </div>
      <div class="row-actions"><button class="primary" type="submit">Save</button><button class="secondary" type="button" data-action="cancel">Cancel</button></div>
    </form>`;
}

function mismatchHtml(): string {
  const h = held!;
  const other = household?.members.find((m) => m.id === h.mismatch!.memberId);
  return `<div class="card warn"><p>${esc(h.message)}</p>
    <div class="row-actions"><button class="primary" data-action="switch">Switch to ${esc(other ? memberLabel(other) : h.mismatch!.memberName)} and save</button>
    <button class="secondary" data-action="keep">Save to ${esc(h.who ? memberLabel(h.who) : 'this member')} anyway</button></div></div>`;
}

/** Auto-login (ADR-036): fill the stored sign-in on the program's own page; the member presses Sign in. */
async function fillSignIn() {
  if (match.kind !== 'program' && match.kind !== 'linked') return;
  if (!server || !chosenAccount) return say('Connect to PointWise in Settings first.', 'error');
  const granted = await askAccess(captureOrigins(server, match.program));
  if (granted !== true) return say('Allow access to this site to fill the sign-in.', 'error');
  const r = await autoFill(server, token, chosenAccount, tab, {
    run: (tabId, login, password) => chromeApi().scripting.executeScript({ target: { tabId }, func: fillLoginForm, args: [login, password] }).then((x) => x[0]?.result as { filled: boolean; reason?: string } | undefined),
  });
  say(r.message, r.ok ? 'ok' : 'error');
}

async function capture() {
  if (match.kind !== 'program' && match.kind !== 'linked') return;
  if (!server) return say('Not connected to PointWise. Check Settings.', 'error');
  if (!tab?.id || !tab.url) return say('No page to capture.', 'error');
  const program = match.program;
  const ackBox = document.getElementById('ack') as HTMLInputElement | null;
  if (ackBox && !ackBox.checked) return say('Tick the box to confirm you have read the note about program terms.', 'error');
  const check = checkCapture(tab.url, program.code, [program]);
  if (!check.ok) return say(check.reason, 'error');
  if (household?.members.length && !member) return say('Choose the household member whose page this is.', 'error');
  const accountId = match.kind === 'linked' ? match.link.accountId : (chosenAccount ?? undefined);
  const granted = await askAccess(captureOrigins(server, program), { acked: [...new Set([...acked, program.code])] });
  if (granted !== true) return say(granted === 'error' ? 'Chrome did not show the permission prompt. Click Capture again.' : `Access to ${program.name}'s site was declined, so the page cannot be read.`, 'error');
  acked = [...new Set([...acked, program.code])];
  say('Reading the page…');
  let ext: Awaited<ReturnType<typeof readPageExtraction>>;
  try {
    ext = await readPageExtraction(tab.id);
  } catch {
    return say('This page could not be read. Reload it and try again.', 'error');
  }
  const diag = analyzeRewardsExtraction(ext, program.code);
  if (diag.status === 'SELECTOR_MISMATCH') say(diag.summaryText, 'info');
  await send(program, ext.text, tab.url, member, { accountId, cards: ext.cards, reportedTotal: ext.reportedTotal });
}

/** Sends a reading; a partial one opens the review form, another member's page asks whose it is. */
async function send(program: ProgramInfo, text: string, tabUrl: string, who: HouseholdMember | null, opts: { accountId?: string; confirm?: boolean; fields?: ReviewFields; cards?: CardBalanceCandidate[]; reportedTotal?: number }) {
  const sent = await sendCapture({ server: server!, token, program, text, member: forMember(who, { ...(opts.accountId ? { accountId: opts.accountId } : {}), ...(opts.confirm ? { confirmMember: true } : {}) }), fields: opts.fields, cards: opts.cards, reportedTotal: opts.reportedTotal });
  if (sent.mismatch && who) {
    held = { program, text, tabUrl, who, accountId: opts.accountId, parsed: sent.parsed ?? [], review: false, mismatch: sent.mismatch, message: sent.message };
    say('Nothing was saved yet: choose whose page this is.', 'info');
  } else if (sent.review) {
    held = { program, text, tabUrl, who, accountId: opts.accountId, parsed: sent.parsed ?? [], review: true, message: sent.message };
    say('Check the values, then save.', 'info');
  } else {
    held = null;
    lastResult = { text: sent.message, kind: sent.ok ? 'ok' : 'error' };
    say(sent.message, sent.ok ? 'ok' : 'error');
    if (sent.ok) {
      // a page that showed a balance becomes this program's account page for Refresh
      const page = program.refresh ? learnableUrl(tabUrl, program) : null;
      if (page) {
        const s = await chromeApi().storage.local.get(['refreshUrls']);
        await chromeApi().storage.local.set({ refreshUrls: { ...((s.refreshUrls as Record<string, string>) ?? {}), [program.code]: page } });
      }
      void connect(false);
    }
  }
  render();
}

async function saveReview(form: HTMLFormElement) {
  const h = held;
  if (!h) return;
  const val = (id: string) => (form.querySelector(`#${id}`) as HTMLInputElement).value.trim();
  const fields: ReviewFields = {};
  const bal = val('rv-balance');
  if (bal) {
    if (!/^\d{1,10}$/.test(bal)) return say('The balance must be a whole number.', 'error');
    fields.balance = Number(bal);
  }
  if (val('rv-status')) fields.statusLevel = val('rv-status');
  if (val('rv-deadline')) fields.statusDeadline = val('rv-deadline');
  if (val('rv-expires')) fields.expiresAt = val('rv-expires');
  const l4 = val('rv-last4').replace(/[^a-z0-9]/gi, '').slice(-4);
  if (l4) fields.accountLast4 = l4;
  if (!Object.keys(fields).length) return say('Enter at least one value, or Cancel.', 'error');
  held = null;
  await send(h.program, h.text, h.tabUrl, h.who, { accountId: h.accountId, fields });
}

async function resolveHeld(switchTo: boolean) {
  const h = held;
  if (!h?.mismatch) return;
  const target = switchTo ? household?.members.find((m) => m.id === h.mismatch!.memberId) : h.who;
  if (!target) return say('That member is not in the household list; reconnect in Settings.', 'error');
  held = null;
  if (switchTo) chooseMember(target.id);
  // switching: the page is that member's (their account is chosen by the server); keeping: the chosen member, confirmed
  await send(h.program, h.text, h.tabUrl, target, { confirm: !switchTo, accountId: switchTo ? undefined : h.accountId });
}

async function linkSite() {
  if (match.kind !== 'unknown' || !member) return;
  const id = ($<HTMLSelectElement>('link-account')).value;
  const acct = household?.accounts.find((a) => a.accountId === id);
  if (!acct?.accountId) return;
  const link: SiteLink = { host: linkHost(match.host), accountId: acct.accountId, name: acct.name ?? acct.programCode ?? 'Custom program', memberId: member.id };
  links = [...links.filter((l) => !(l.host === link.host && l.memberId === link.memberId)), link];
  await chromeApi().storage.local.set({ links });
  detect();
  say(`${link.host} is now ${link.name} for ${member.name}. Capture reads it from now on, and you check what was read before it is saved.`, 'ok');
  render();
}

async function unlink(host: string, memberId: string) {
  links = links.filter((l) => !(l.host === host && l.memberId === memberId));
  await chromeApi().storage.local.set({ links });
  detect();
  render();
}

// ── Programs ────────────────────────────────────────────────────────────────────
let chosenRefresh = new Set<string>();

function rowHtml(r: Row): string {
  const pick = r.refresh === 'auto' && r.program ? `<input class="pick" type="checkbox" data-code="${esc(r.program.code)}" aria-label="Refresh ${esc(r.name)}" ${chosenRefresh.has(r.program.code) ? 'checked' : ''}/>` : '<span class="pick" aria-hidden="true"></span>';
  const meta = [r.last4 ? `…${r.last4}` : '', r.account ? balanceText(r) : '', r.refresh === 'hand' ? 'capture by hand' : ''].filter(Boolean).join(' · ');
  return `<li class="${r.onTab ? 'on-tab' : ''}" title="${esc(r.refreshNote ?? '')}">${pick}<div class="main"><div class="name" title="${esc(r.name)}">${esc(r.name)}</div>${meta ? `<div class="meta">${esc(meta)}</div>` : ''}</div><span class="badge ${r.chip.kind}">${esc(r.chip.label)}</span></li>`;
}

function renderPrograms() {
  const list = programRows({ programs: PROGRAMS, ctx: household, member, filter, tabUrl: tab?.url, links, now: new Date() });
  const chips: CategoryFilter[] = ['ALL', ...CATEGORIES];
  $('chips').innerHTML = chips.map((c) => `<button type="button" data-cat="${c}" aria-pressed="${filter.category === c}">${c === 'ALL' ? 'All' : esc(CATEGORY_LABEL[c])} ${list.counts[c]}</button>`).join('');
  const others = list.others.reduce((n, g) => n + g.rows.length, 0);
  $('program-list').innerHTML = [
    list.onTab.length ? `<h2>On this tab</h2><ul class="list">${list.onTab.map(rowHtml).join('')}</ul>` : '',
    list.mine.length ? list.mine.map((g) => `<h2>${esc(g.label)} · ${g.rows.length}</h2><ul class="list">${g.rows.map(rowHtml).join('')}</ul>`).join('') : `<p class="muted">${member ? `No ${filter.category === 'ALL' ? '' : `${CATEGORY_LABEL[filter.category as keyof typeof CATEGORY_LABEL].toLowerCase()} `}accounts for ${esc(member.name)}${filter.query ? ' match your search' : ' in PointWise yet'}.` : 'Load your household in Settings to see your accounts.'}</p>`,
    others ? `<details${filter.query ? ' open' : ''}><summary>Other programs in the catalog · ${others}</summary>${list.others.map((g) => `<h2>${esc(g.label)}</h2><ul class="list">${g.rows.map(rowHtml).join('')}</ul>`).join('')}</details>` : '',
  ].join('');
  $('refresh').textContent = `Refresh selected (${chosenRefresh.size})`;
}

async function startRefresh() {
  if (!server) return say('Not connected to PointWise. Check Settings.', 'error');
  const codes = [...chosenRefresh];
  const programs = refreshable(PROGRAMS, codes);
  if (!programs.length) return say('Tick at least one program to refresh.', 'error');
  if (!$<HTMLInputElement>('refresh-ack').checked) return say("Tick the box to confirm you have read the programs' terms note.", 'error');
  if (household?.members.length && !member) return say('Choose the household member whose accounts to refresh.', 'error');
  const who = forMember(member);
  const origins = [`${server}/*`, ...originsFor(programs)];
  const allAcked = [...new Set([...acked, ...programs.map((p) => p.code)])];
  const granted = await askAccess(origins, { server, token, refreshCodes: codes, acked: allAcked, pendingRefresh: { codes, origins, member: who, at: Date.now() } });
  if (granted === 'error') return say('Chrome did not show the permission prompt. Click Refresh again.', 'error');
  if (!granted) {
    void chromeApi().storage.local.set({ pendingRefresh: null });
    return say('Access to those sites was declined.', 'error');
  }
  acked = allAcked;
  const r = await chromeApi().runtime.sendMessage({ type: 'refresh', codes, member: who });
  if (r && r.started === false) return say(r.reason ?? 'A refresh is already running.', 'info');
  say(`Refreshing${member ? ` ${memberLabel(member)}'s accounts` : ''}. Tabs that need you will come forward; results are under Activity.`, 'ok');
}

// ── Activity ────────────────────────────────────────────────────────────────────
async function renderActivity() {
  const s = await chromeApi().storage.local.get(['refreshStatus', 'lastRead']);
  const mine = ((s.refreshStatus as RefreshStatus[]) ?? []).filter((x) => (x.memberId ?? null) === (member?.id ?? null)).sort((a, b) => b.at.localeCompare(a.at));
  const bad = ['blocked', 'failed', 'not-signed-in', 'no-balance', 'no-page', 'mismatch'];
  const last = s.lastRead as { program: string; at: string; message: string } | undefined;
  $('view-activity').innerHTML = `<h2>Refresh${member ? ` · ${esc(member.name)}` : ''}</h2>
    ${mine.length ? `<ul class="results">${mine.map((x) => `<li class="${x.state === 'read' ? 'ok' : bad.includes(x.state) ? 'error' : ''}"><b>${esc(x.name)}</b> · ${esc(ago(x.at, new Date()))}<br/>${esc(x.message)}</li>`).join('')}</ul>` : '<p class="muted">No refresh yet. Tick programs under Programs and press Refresh selected.</p>'}
    <h2>Last capture</h2>${last ? `<p><b>${esc(last.program)}</b> · ${esc(ago(last.at, new Date()))}<br/>${esc(last.message)}</p>` : '<p class="muted">Nothing captured yet.</p>'}`;
}

// ── Settings ────────────────────────────────────────────────────────────────────
async function renderSettings() {
  const s = await chromeApi().storage.local.get(['lastRead', 'autoCapture']);
  const auto = cleanAutoSettings(s.autoCapture);
  // programs this member holds whose terms allow reading on their behalf (never Chase or Capital One)
  const held = PROGRAMS.filter((p) => p.refresh?.auto && (household?.accounts ?? []).some((a) => a.programCode && (a.programCode === p.code || p.aliases?.includes(a.programCode))));
  const last = s.lastRead as { program: string; parsed: ReadField[] } | undefined;
  const http = servers.some(isPlainHttp);
  $('view-settings').innerHTML = `<div class="card"><div class="title">Your PointWise addresses</div>
      <p class="muted small">Tried in this order; the first that answers is used. Put your Tailscale address (https) first and your home-network address (http://192.168.…) after it.</p>
      ${servers.length ? servers.map((a, i) => `<div class="addr"><div class="main"><span title="${esc(a)}">${i + 1}. ${esc(a)}</span>${a === server ? ' <span class="badge synced">in use</span>' : ''}${isPlainHttp(a) ? ' <span class="badge stale">http</span>' : ''}</div><button class="secondary" data-action="up" data-i="${i}" aria-label="Move ${esc(a)} up" ${i === 0 ? 'disabled' : ''}>↑</button><button class="secondary" data-action="down" data-i="${i}" aria-label="Move ${esc(a)} down" ${i === servers.length - 1 ? 'disabled' : ''}>↓</button><button class="secondary" data-action="remove" data-i="${i}" aria-label="Remove ${esc(a)}">✕</button></div>`).join('') : '<p class="muted">None yet.</p>'}
      ${http ? '<p class="small" style="color:var(--warn)">An http address sends your extension token unencrypted on your home network. Prefer the https (Tailscale) address when you can.</p>' : ''}
      <div class="addr" style="grid-template-columns:1fr auto"><input id="new-server" type="url" placeholder="https://your-server.ts.net or http://192.168.1.20:3000" autocomplete="off"/><button class="secondary" data-action="add">Add</button></div>
    </div>
    <div class="card"><div class="field"><label for="token">Extension token</label><input id="token" type="password" placeholder="pw_pat_…" autocomplete="off" value="${esc(token)}"/></div>
      <p class="muted small">Create one in PointWise → Loyalty → Imports. It can only send captures and read your household list.</p>
      <button class="primary" data-action="connect">Save and connect</button></div>
    <div class="card"><div class="title">Linked sites</div>
      ${links.length ? links.map((l) => `<div class="addr" style="grid-template-columns:1fr auto"><span>${esc(l.host)} → ${esc(l.name)} (${esc(household?.members.find((m) => m.id === l.memberId)?.name ?? 'member')})</span><button class="secondary" data-action="unlink-host" data-host="${esc(l.host)}" data-member="${esc(l.memberId)}">Remove</button></div>`).join('') : '<p class="muted small">None. On a site PointWise does not know, This page offers to link it to one of your accounts.</p>'}</div>
    <div class="card"><div class="title">Read automatically when I visit</div>
      <label class="small"><input type="checkbox" data-auto="on" ${auto.enabled ? 'checked' : ''}/> On for the programs ticked below</label>
      <p class="muted small">When you open a ticked program's account page yourself, already signed in, and PointWise says it is due, the extension reads it once without a click (at most every 12 hours) and saves it for the household member chosen above. It never signs in, types or clicks; a page that looks like another member's is not saved. Programs whose terms forbid scripts are not offered.</p>
      ${held.length ? held.map((p) => `<label class="small" style="display:block"><input type="checkbox" data-auto-code="${esc(p.code)}" ${auto.codes.includes(p.code) ? 'checked' : ''} ${auto.enabled ? '' : 'disabled'}/> ${esc(p.name)}</label>`).join('') : '<p class="muted small">None of your programs can be read automatically yet.</p>'}
    </div>
    <details><summary>Debug: what the last capture read</summary>${last ? `<dl class="kv"><dt>Program</dt><dd>${esc(last.program)}</dd>${last.parsed.map((f) => `<dt>${esc(f.field)}</dt><dd>${esc(f.value)} (${esc(f.confidence)}%)</dd>`).join('')}</dl>` : '<p class="muted small">Nothing yet.</p>'}<p class="muted small">Only the fields read are kept here, never the page's text.</p></details>`;
}

async function addServer() {
  const input = $<HTMLInputElement>('new-server');
  const s = normalizeServer(input.value);
  if (!s) return say('Use https://… (anywhere), or http://… only for a home-network address (192.168.x.x, 10.x.x.x, *.local).', 'error');
  servers = cleanServers([...servers, s]);
  await chromeApi().storage.local.set({ servers });
  render();
}

async function moveServer(i: number, by: number) {
  const next = [...servers];
  const [x] = next.splice(i, 1);
  if (by !== 0) next.splice(Math.max(0, Math.min(next.length, i + by)), 0, x);
  servers = next;
  await chromeApi().storage.local.set({ servers, ...(servers.length ? {} : { server: null }) });
  render();
}

async function saveAndConnect() {
  const t = $<HTMLInputElement>('token').value.trim();
  if (!tokenLooksValid(t)) return say('Paste the extension token from PointWise (it starts with pw_pat_).', 'error');
  if (!servers.length) return say('Add at least one PointWise address.', 'error');
  token = t;
  const granted = await askAccess(serverOrigins(servers), { servers, token, notice: 'Access to your PointWise server was allowed.' });
  if (granted !== true) return say('Allow access to your PointWise addresses to connect.', 'error');
  void chromeApi().storage.local.set({ notice: '' });
  await connect(true);
  detect();
  render();
}

// ── events ──────────────────────────────────────────────────────────────────────
document.querySelector('.tabs')!.addEventListener('click', (e) => {
  const v = (e.target as HTMLElement).closest('button')?.dataset.view as View | undefined;
  if (v) setView(v);
});
document.querySelector('.tabs')!.addEventListener('keydown', (e) => {
  const k = (e as KeyboardEvent).key;
  if (k !== 'ArrowRight' && k !== 'ArrowLeft') return;
  const order: View[] = ['page', 'programs', 'activity', 'settings'];
  const next = order[(order.indexOf(view) + (k === 'ArrowRight' ? 1 : order.length - 1)) % order.length];
  setView(next);
  $(`tab-${next}`).focus();
});
$('member').addEventListener('change', () => chooseMember($<HTMLSelectElement>('member').value));
$('view-page').addEventListener('click', (e) => {
  const a = (e.target as HTMLElement).closest('button')?.dataset.action;
  if (a === 'capture') void capture();
  else if (a === 'fill') void fillSignIn();
  else if (a === 'link') void linkSite();
  else if (a === 'unlink' && match.kind === 'linked') void unlink(match.link.host, match.link.memberId);
  else if (a === 'cancel') {
    held = null;
    say('Nothing was saved.', 'info');
    render();
  } else if (a === 'switch') void resolveHeld(true);
  else if (a === 'keep') void resolveHeld(false);
});
$('view-page').addEventListener('change', (e) => {
  const t = e.target as HTMLInputElement;
  if (t.name === 'acct') chosenAccount = t.value;
});
$('view-page').addEventListener('submit', (e) => {
  e.preventDefault();
  void saveReview(e.target as HTMLFormElement);
});
$('chips').addEventListener('click', (e) => {
  const c = (e.target as HTMLElement).closest('button')?.dataset.cat as CategoryFilter | undefined;
  if (c) {
    filter = { ...filter, category: c };
    renderPrograms();
  }
});
let searchTimer: ReturnType<typeof setTimeout> | undefined;
$('search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    filter = { ...filter, query: $<HTMLInputElement>('search').value };
    renderPrograms();
  }, 120);
});
$('program-list').addEventListener('change', (e) => {
  const t = e.target as HTMLInputElement;
  if (!t.dataset.code) return;
  if (t.checked) chosenRefresh.add(t.dataset.code);
  else chosenRefresh.delete(t.dataset.code);
  void chromeApi().storage.local.set({ refreshCodes: [...chosenRefresh] });
  $('refresh').textContent = `Refresh selected (${chosenRefresh.size})`;
});
$('refresh').addEventListener('click', () => void startRefresh());
$('view-settings').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button');
  const a = b?.dataset.action;
  const i = Number(b?.dataset.i);
  if (a === 'add') void addServer();
  else if (a === 'up') void moveServer(i, -1);
  else if (a === 'down') void moveServer(i, 1);
  else if (a === 'remove') void moveServer(i, 0);
  else if (a === 'connect') void saveAndConnect();
  else if (a === 'unlink-host') void unlink(b!.dataset.host!, b!.dataset.member!);
});
chromeApi().tabs.onActivated.addListener(() => void onTabChange());
chromeApi().tabs.onUpdated.addListener((_id, info) => {
  if (info.url || info.status === 'complete') void onTabChange();
});
chromeApi().storage.onChanged.addListener((changes) => {
  if ('refreshStatus' in changes && view === 'activity') void renderActivity();
});

void chromeApi()
  .storage.local.get(['refreshCodes'])
  .then((s) => {
    chosenRefresh = new Set(((s.refreshCodes as string[]) ?? []).filter((c) => PROGRAMS.some((p) => p.code === c && p.refresh?.auto)));
  })
  .then(load)
  .catch(() => say('Something went wrong loading the panel. Close and reopen it.', 'error'));

$('view-settings').addEventListener('change', (e) => {
  const t = e.target as HTMLInputElement;
  if (t.dataset.auto === undefined && t.dataset.autoCode === undefined) return;
  void (async () => {
    const cur = cleanAutoSettings((await chromeApi().storage.local.get(['autoCapture'])).autoCapture);
    const codes = new Set(cur.codes);
    if (t.dataset.autoCode) {
      if (t.checked) codes.add(t.dataset.autoCode);
      else codes.delete(t.dataset.autoCode);
    }
    await chromeApi().storage.local.set({ autoCapture: { enabled: t.dataset.auto !== undefined ? t.checked : cur.enabled, codes: [...codes] } });
    void renderSettings();
  })();
});
