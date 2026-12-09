/**
 * The Cards side panel: open beside the bank's site while the member signs in and works.
 *
 *  This bank  the bank of the open tab and the member's cards there, then three things to do, each on a click:
 *             the latest statement (watch my download / import latest / drop a file), benefit credits (read this
 *             page) and offers (read this page, enroll the approved ones).
 *  Cards      every card of the member, by bank, with search, bank-kind chips and a status badge.
 *  Activity   this member's statement imports, credit captures and offer runs.
 *  Settings   addresses (Tailscale https first, then LAN http), the token, per-bank automatic import, debug.
 *
 * Previews (and the statement file behind them) stay in this panel's memory, per member and bank; they are never
 * written to storage and never sent for another member.
 */
import { cleanAutoSettings } from './common/visit.js';
import { esc, isPlainHttp, normalizeServer, sha256Hex, tokenLooksValid, trimText, type AddRequest, type IssuerInfo } from './capture.js';
import { activeServer, askAccess, bankOrigins, chromeApi, currentTab, fetchInTab, getJson, loadSaved, logActivity, postFile, postJson, pressAdd, readPage, serverOrigins, statementLinks, type ActivityEntry, type Tab } from './actions.js';
import { cardsOf, fetchContext, memberLabel, pickMember, type CardsContext, type HouseholdMember } from './household.js';
import { ISSUERS } from './issuers.generated.js';
import { cleanServers } from './common/servers.js';
import { base64ToBytes, canRefetch, fileNameFor, pendingKey, rankStatementLinks, statementFormat, WATCH_MS, watchActive, MAX_FILE_BYTES, type Caught, type RankedLink, type Watch } from './statements.js';
import { savedMessage, type SaveCounts } from './view-model.js';
import { cardRows, CATEGORIES, CATEGORY_LABEL, creditsLine, detectIssuer, money, periodText, statusBadge, type CategoryFilter, type LastOutcome, type Row, type TabMatch } from './view-model.js';

/** "Read automatically when I visit" (background.ts decides; the panel only stores the choice). */
let autoReadSettings = cleanAutoSettings(null);

type View = 'bank' | 'cards' | 'activity' | 'settings';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const say = (text: string, kind: 'ok' | 'error' | 'info' = 'info') => {
  const el = $('status');
  el.textContent = text;
  el.className = kind;
};

interface StatementPreview {
  status: 'READY' | 'DUPLICATE' | 'MEMBER_MISMATCH' | 'NEEDS_CARD';
  reason?: string;
  card?: { walletCardId: string; name: string; lastFour: string | null };
  candidates?: Array<{ walletCardId: string; name: string; lastFour: string | null }>;
  period?: { start: string | null; end: string | null } | null;
  totals?: { rows: number; new: number; duplicates: number; purchasesCents: number };
  credits?: { count: number; cents: number };
  benefitMatches?: number;
  validation?: { status: string; confidence: number; notes: string[] };
  duplicate?: { by: 'FILE' | 'PERIOD'; at: string } | null;
  memberMismatch?: { memberId: string; memberName: string; reason: string; by: string } | null;
  format?: string;
}

interface Pending {
  memberId: string;
  issuer: IssuerInfo | null;
  file: { bytes: Uint8Array; name: string; mime: string };
  source: 'download' | 'link' | 'drop';
  preview: StatementPreview;
  chosenCard?: string;
}

interface CreditItem {
  name: string;
  /** CREDIT is saved; spend trackers, lounge visits and status are only shown */
  kind?: 'CREDIT' | 'SPEND_THRESHOLD' | 'VISITS' | 'STATUS';
  status?: 'IN_PROGRESS' | 'COMPLETED';
  usedCents: number | null;
  totalCents: number | null;
  remainingCents?: number | null;
  periodLabel?: string | null;
  yearUsedCents?: number | null;
  visitsLeft?: number | null;
  visitsTotal?: number | null;
  benefit: { id: string; name: string; period?: string } | null;
  recordedCents: number | null;
  addCents: number;
  note?: string | null;
  /** stable id of the item, sent back in `skip` when unticked */
  key?: string;
  /** what saving does with it */
  action?: 'UPDATE' | 'UP_TO_DATE' | 'CREATE' | 'NOT_SAVED' | 'SAVE_STATUS' | 'SAVE_VISITS' | 'SAVE_SPEND';
  /** where it goes in PointWise ("Loyalty · Status", "Card benefit") */
  target?: string | null;
  untilDate?: string | null;
}

const SAVES = new Set(['UPDATE', 'CREATE', 'SAVE_STATUS', 'SAVE_VISITS', 'SAVE_SPEND']);
const willSave = (x: CreditItem) => SAVES.has(x.action ?? '');


/** What PointWise saw on the page when it found nothing (or nothing to save): never the page text. */
interface Diagnostics {
  sections?: string[];
  hint?: string | null;
  crossSells?: number;
  page?: { frames?: number; shadowRoots?: number; collapsed?: number; textLength?: number } | null;
}

interface PageFacts {
  frames: number;
  shadowRoots: number;
  collapsed: number;
  textLength: number;
}
interface CreditsHeld {
  memberId: string;
  issuer: IssuerInfo;
  text: string;
  pageHash: string;
  walletCardId?: string;
  items: CreditItem[];
  reason?: string;
  status: string;
  candidates?: Array<{ walletCardId: string; name: string; lastFour: string | null }>;
  pagePath?: string;
  pageFacts?: PageFacts;
  diagnostics?: Diagnostics;
  /** keys left out of the last save */
  skipped?: string[];
  /** banks without a tracker page: the card's credits to fill in, and the statement credits seen on the page */
  checklist?: ChecklistRow[];
  seen?: SeenCredit[];
  card?: { walletCardId: string; name: string; lastFour: string | null };
}

interface ChecklistRow {
  benefitId: string;
  name: string;
  period: string;
  amountPerPeriodCents: number;
  recordedCents: number;
  seenCents: number;
  suggestedCents: number;
}

interface SeenCredit {
  description: string;
  amountCents: number;
  date: string | null;
  pending: boolean;
  benefit: { id: string; name: string } | null;
}

/** The last offers capture per member and bank (counts and the hint only). */
interface OffersHeld {
  ok: boolean;
  message: string;
  diagnostics?: Diagnostics | null;
  facts?: PageFacts;
}

let servers: string[] = [];
let server: string | null = null;
let token = '';
let household: CardsContext | null = null;
let member: HouseholdMember | null = null;
let acked: string[] = [];
let autoImport: Record<string, boolean> = {};
let activity: ActivityEntry[] = [];
let watch: Watch | null = null;
let tab: Tab | undefined;
let match: TabMatch = { kind: 'none' };
let view: View = 'bank';
let filter: { category: CategoryFilter; query: string } = { category: 'ALL', query: '' };
const pending = new Map<string, Pending>();
const credits = new Map<string, CreditsHeld>();
const offersSeen = new Map<string, OffersHeld>();
/** the card the member chose for credits and offers on this bank (per member and bank); none = from the page */
const cardFor = new Map<string, string>();
interface QueueItem {
  externalId: string;
  cardKey: string;
  merchantText: string;
  title?: string;
  terms?: string | null;
  minSpendCents?: number | null;
  valueCents?: number;
  cardLastFour?: string | null;
}

let links: RankedLink[] | null = null;
let queue: QueueItem[] = [];
let offerAccountId: string | null = null;
let lastPreview: StatementPreview | null = null;

const issuerKey = () => (match.kind === 'issuer' ? match.issuer.code : 'ANY');
const key = () => pendingKey(member?.id, issuerKey());
const issuerOf = (): IssuerInfo | null => (match.kind === 'issuer' ? match.issuer : null);

// ── loading ─────────────────────────────────────────────────────────────────────
async function load() {
  const s = await loadSaved();
  servers = s.servers;
  token = s.token;
  household = s.household;
  acked = s.acked;
  autoImport = s.autoImport;
  activity = s.activity;
  watch = s.watch;
  cardFor.clear();
  for (const [ck, cv] of Object.entries(s.cardFor ?? {})) if (typeof cv === 'string' && cv) cardFor.set(ck, cv);
  member = pickMember(household?.members, s.memberId);
  renderMembers();
  await onTabChange();
  if (!servers.length || !tokenLooksValid(token)) {
    setView('settings');
    say('Add your PointWise address and extension token to start.', 'info');
    return;
  }
  await connect(false);
  if (s.caught) void onCaught(s.caught);
}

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
  const ctx = await fetchContext(server, token, new Date());
  if ('error' in ctx) {
    if (loud) say(ctx.error, 'error');
    return;
  }
  household = ctx;
  member = pickMember(household.members, member?.id);
  await chromeApi().storage.local.set({ household, memberId: member?.id ?? null });
  renderMembers();
  render();
  if (loud) say(`Connected to ${server}. Household: ${household.members.map(memberLabel).join(', ')}.`, 'ok');
}

async function onTabChange() {
  const before = tab?.url;
  tab = await currentTab();
  match = detectIssuer(tab?.url, ISSUERS);
  if (before !== tab?.url) links = null;
  render();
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
  links = null;
  queue = [];
  offerAccountId = null;
  void chromeApi().storage.local.set({ memberId: member?.id ?? null });
  render();
}

function setView(v: View) {
  view = v;
  for (const id of ['bank', 'cards', 'activity', 'settings'] as View[]) {
    $(`view-${id}`).hidden = id !== v;
    $(`tab-${id}`).setAttribute('aria-selected', String(id === v));
  }
  render();
}

function render() {
  if (view === 'bank') renderBank();
  else if (view === 'cards') renderCards();
  else if (view === 'activity') renderActivity();
  else renderSettings();
}

const outcomes = (): Record<string, LastOutcome> => {
  const out: Record<string, LastOutcome> = {};
  for (const a of activity) if (a.kind === 'statement' && a.walletCardId && !(a.walletCardId in out) && a.memberId === member?.id) out[a.walletCardId] = a.outcome as LastOutcome;
  return out;
};
const cardLine = (c: { name: string; lastFour: string | null }) => `${esc(c.name)}${c.lastFour ? ` <span class="nw">…${esc(c.lastFour)}</span>` : ''}`;

// ── This bank ───────────────────────────────────────────────────────────────────
function renderBank() {
  const el = $('view-bank');
  const p = pending.get(key());
  const drop = `<label class="drop" id="drop" for="file">Drop a statement file here, or choose one<br/><span class="small">PDF, CSV, OFX or QFX, up to 10 MB</span><input id="file" type="file" accept=".pdf,.csv,.ofx,.qfx,application/pdf,text/csv"/></label>`;
  if (match.kind !== 'issuer') {
    el.innerHTML = `<div class="card"><p>${match.kind === 'unknown' ? `PointWise does not know <b>${esc(match.host)}</b> as a bank site.` : 'Open your bank’s website in this tab.'}</p><p class="muted small">${ISSUERS.length} banks and card issuers are recognised. From any bank, you can drop a statement file you downloaded: PointWise finds ${esc(member?.name ?? 'the member')}'s card by the last digits it shows.</p></div>
      ${p ? previewHtml(p) : ''}<div class="card"><div class="section-title">Statement</div>${drop}</div>`;
    return;
  }
  const i = match.issuer;
  const mine = cardsOf(household, member, i.code);
  const now = new Date();
  const ack = acked.includes(i.code);
  const watching = watchActive(watch, Date.now()) && watch!.issuerCode === i.code && watch!.memberId === (member?.id ?? null);
  const cr = credits.get(key());
  const of = offersSeen.get(key());
  el.innerHTML = `<div class="card">
      <div class="title">${esc(i.name)} <span class="badge">${esc(CATEGORY_LABEL[i.category])}</span></div>
      ${!member ? '<p class="muted small">Load your household in Settings to choose whose cards these are.</p>' : mine.length ? `<ul class="list">${mine.map((c) => { const b = statusBadge(c, now, false, outcomes()[c.walletCardId]); const cl = creditsLine(c); return `<li><div class="main"><div class="name" title="${esc(c.name)}">${cardLine(c)}</div><div class="meta">${esc([c.lastStatement ? `last statement ${periodText({ start: c.lastStatement.periodStart, end: c.lastStatement.periodEnd })}` : '', cl ?? ''].filter(Boolean).join(' · '))}</div></div><span class="badge ${b.kind}">${esc(b.label)}</span></li>`; }).join('')}</ul>` : `<p class="muted">${esc(member.name)} has no ${esc(i.name)} card in PointWise. Add it in PointWise (Wallet), or switch member.</p>`}
      ${ack ? '' : `<p class="small muted">${esc(i.termsNote)}</p><label class="check"><input id="ack" type="checkbox"/> <span>I have read this note. The extension reads only the page I am viewing, on my click, in my own signed-in session.</span></label>`}
    </div>
    <div class="card"><div class="section-title">Latest statement ${autoImport[i.code] ? '<span class="badge imported">imports automatically</span>' : ''}</div>
      ${p ? previewHtml(p) : `${watching ? `<p class="small">Watching for ${esc(member?.name ?? 'your')}'s statement download until ${new Date(watch!.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. Click the bank's own Download button now.</p><button class="secondary" data-action="unwatch">Stop watching</button>` : `<button class="primary" data-action="watch">Watch for my statement download</button>`}
      ${i.scripted ? `<button class="secondary" data-action="find">Import latest statement from this page</button>` : `<p class="muted small">${esc(i.name)}'s terms do not allow scripts to look for links: download the statement yourself (with the watch on), or drop the file.</p>`}
      ${links ? linksHtml(links) : ''}
      ${i.statementsUrl ? `<button class="secondary" data-action="open" data-url="${esc(i.statementsUrl)}">Open ${i.statementsUrl === i.creditsUrl ? 'account' : 'statements'} page</button>` : ''}
      ${drop}`}
    </div>
    ${mine.length > 1 ? `<div class="card"><div class="field"><label for="card-for">Card for credits and offers</label><select id="card-for"><option value="">From the page</option>${mine.map((c) => `<option value="${esc(c.walletCardId)}" ${cardFor.get(key()) === c.walletCardId ? 'selected' : ''}>${esc(c.name)}${c.lastFour ? ` …${esc(c.lastFour)}` : ''}</option>`).join('')}</select></div><p class="small muted">From the page: the card the bank shows next to the credits or offers. Choose one when the page lists several cards.</p></div>` : ''}
    <div class="card"><div class="section-title">Benefit credits</div>
      ${i.creditTracker === 'TRACKER' ? '' : `<p class="small muted">${esc(i.name)} has no page that tracks each credit. Reading this page lists the card's credits for you to fill in, with any statement credits the page shows.</p>`}
      ${cr ? creditsHtml(cr) : ''}
      <div class="row-actions"><button class="secondary" data-action="credits">Read credits on this page</button>${i.creditsUrl ? `<button class="secondary" data-action="open" data-url="${esc(i.creditsUrl)}">${i.creditTracker === 'TRACKER' ? 'Open credits page' : 'Open account page'}</button>` : ''}</div>
    </div>
    <div class="card"><div class="section-title">Offers</div>
      ${of ? `<p class="small ${of.ok ? '' : 'warn-text'}">${esc(of.message)}</p>${of.ok ? '' : diagHtml(of.diagnostics ?? null, of.facts)}` : ''}
      <div class="row-actions"><button class="secondary" data-action="offers">Read offers on this page</button>${i.offersUrl ? `<button class="secondary" data-action="open" data-url="${esc(i.offersUrl)}">Open offers page</button>` : ''}</div>
      ${queue.length ? `<ul class="list">${queue.map((q) => `<li><div class="main"><div class="name">${esc(q.merchantText)}${q.cardLastFour ? ` <span class="nw">…${esc(q.cardLastFour)}</span>` : ''}</div>${q.terms || q.title || q.minSpendCents ? `<div class="meta" title="${esc(q.terms ?? q.title ?? '')}">${esc((q.terms ?? q.title ?? '').slice(0, 90))}${q.minSpendCents ? ` · min ${esc(money(q.minSpendCents))}` : ''}</div>` : ''}</div></li>`).join('')}</ul><button class="primary" data-action="enroll">Enroll selected (${queue.length})</button>` : ''}
    </div>`;
}

function linksHtml(list: RankedLink[]): string {
  if (!list.length) return '<p class="small muted">No statement links were found on this page. Open the statements page, or download the statement with the watch on.</p>';
  return `<fieldset class="stack" style="border:0;padding:0;margin:0"><legend class="small muted">Statements on this page, newest first</legend><ul class="links">${list
    .map((l, n) => `<li><label><input type="radio" name="link" value="${n}" ${n === 0 ? 'checked' : ''}/><span title="${esc(l.href)}">${esc(l.label || l.href)}${l.date ? ` · ${esc(new Date(l.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }))}` : ''}${l.format ? ` · ${esc(l.format.toUpperCase())}` : ''}</span></label></li>`)
    .join('')}</ul><button class="primary" data-action="fetch-link">Import this statement</button></fieldset>`;
}

function previewHtml(p: Pending): string {
  const v = p.preview;
  const cands = v.candidates ?? [];
  const badge = v.status === 'READY' ? '<span class="badge imported">Ready</span>' : v.status === 'DUPLICATE' ? '<span class="badge duplicate">Duplicate</span>' : v.status === 'MEMBER_MISMATCH' ? '<span class="badge mismatch">Another member?</span>' : '<span class="badge review">Needs card</span>';
  const lines = [
    v.card ? `Card: ${cardLine(v.card)}` : '',
    v.period !== undefined ? `Period: ${esc(periodText(v.period))}` : '',
    v.totals ? `${v.totals.rows} transactions (${v.totals.new} new, ${v.totals.duplicates} already in PointWise) · purchases ${esc(money(v.totals.purchasesCents))}` : '',
    v.credits?.count ? `${v.credits.count} statement credit(s), ${esc(money(v.credits.cents))}` : '',
    v.benefitMatches ? `${v.benefitMatches} transaction(s) match card benefits` : '',
    v.validation && v.validation.status !== 'PASS' ? `Check: ${esc(v.validation.notes[0] ?? v.validation.status.toLowerCase())}` : '',
  ].filter(Boolean);
  return `<div class="card ${v.status === 'READY' ? '' : 'warn'}" id="preview"><div class="title">${esc(p.file.name)} ${badge}</div>
    ${lines.map((l) => `<p class="small">${l}</p>`).join('')}
    ${v.reason ? `<p>${esc(v.reason)}</p>` : ''}
    ${v.status === 'DUPLICATE' && v.duplicate ? `<p>${v.duplicate.by === 'FILE' ? 'This exact file' : 'A statement for the same dates'} was imported on ${esc(new Date(v.duplicate.at).toLocaleDateString())}.</p>` : ''}
    ${v.memberMismatch ? `<p>${esc(v.memberMismatch.reason)}</p>` : ''}
    ${v.status === 'NEEDS_CARD' ? (cands.length ? `<div class="field"><label for="pick-card">Which of ${esc(member?.name ?? 'the member')}'s cards?</label><select id="pick-card">${cands.map((c) => `<option value="${esc(c.walletCardId)}">${cardLine(c)}</option>`).join('')}</select></div>` : `<p class="muted small">${esc(member?.name ?? 'This member')} has no card here in PointWise. Add the card in PointWise first.</p>`) : ''}
    <div class="row-actions">
      ${v.status === 'READY' ? '<button class="primary" data-action="import">Import</button>' : ''}
      ${v.status === 'NEEDS_CARD' && cands.length ? '<button class="primary" data-action="import-card">Import to this card</button>' : ''}
      ${v.status === 'MEMBER_MISMATCH' && v.memberMismatch ? `<button class="primary" data-action="switch-member">Switch to ${esc(v.memberMismatch.memberName)}</button><button class="secondary" data-action="confirm-member">Import for ${esc(member?.name ?? 'this member')} anyway</button>` : ''}
      ${v.status === 'DUPLICATE' && v.duplicate?.by === 'PERIOD' ? '<button class="secondary" data-action="force">Import anyway</button>' : ''}
      <button class="secondary" data-action="discard">${v.status === 'DUPLICATE' ? 'Close' : 'Discard'}</button>
    </div></div>`;
}

/** What was read when nothing (or nothing to save) was found: sections and counts, folded away. */
function diagHtml(d: Diagnostics | null, facts?: PageFacts): string {
  const f = d?.page ?? facts;
  const bits = [
    d?.sections?.length ? `Sections seen: ${d.sections.join(', ')}` : 'No section headings recognised',
    f ? `${f.frames ?? 1} frame(s), ${f.shadowRoots ?? 0} shadow root(s), ${f.collapsed ?? 0} collapsed section(s), ${f.textLength ?? 0} characters read` : '',
    d?.crossSells ? `${d.crossSells} product banner(s) skipped` : '',
  ].filter(Boolean);
  return `<details class="small muted"><summary>What was read</summary><p>${bits.map(esc).join('<br>')}</p></details>`;
}

const isCredit = (x: CreditItem) => (x.kind ?? 'CREDIT') === 'CREDIT';

/** The badge saying what saving does (or, once saved, did) with the item. */
function actionBadge(x: CreditItem, saved = false, skipped = false): string {
  if (saved && skipped && willSave(x)) return '<span class="badge">Skipped</span>';
  switch (x.action) {
    case 'UPDATE':
      return `<span class="badge imported">${saved ? 'Saved ' : ''}+${esc(money(x.addCents))}</span>`;
    case 'CREATE':
      return `<span class="badge detected">${saved ? 'Added' : 'Will be added'}</span>`;
    case 'UP_TO_DATE':
      return '<span class="badge">Up to date</span>';
    case 'NOT_SAVED':
      return '<span class="badge review">Not saved</span>';
    case 'SAVE_STATUS':
    case 'SAVE_VISITS':
    case 'SAVE_SPEND':
      return `<span class="badge detected">${saved ? 'Saved' : 'Will be saved'}</span>`;
    default:
      return x.benefit ? '' : '<span class="badge never">Not in PointWise</span>';
  }
}

/** A tick box for an item saving would change (on by default; unticked items are sent as `skip`). */
function pick(x: CreditItem, preview: boolean): string {
  if (!preview || !willSave(x) || !x.key) return '';
  return `<input type="checkbox" class="save-pick" data-key="${esc(x.key)}" checked aria-label="Save ${esc(x.name)}">`;
}

function creditRow(x: CreditItem, preview: boolean, saved = false, skipped = false): string {
  const total = x.totalCents ?? 0;
  const used = x.usedCents ?? 0;
  const amounts = [
    x.usedCents != null ? `${money(used)}${total ? ` of ${money(total)}` : ''}` : '—',
    x.periodLabel ?? '',
    x.yearUsedCents != null && x.yearUsedCents !== x.usedCents ? `${money(x.yearUsedCents)} this year` : '',
  ].filter(Boolean);
  const done = x.status === 'COMPLETED' ? ' <span class="badge imported">Completed</span>' : '';
  const shownName = x.benefit && x.benefit.name.toLowerCase() !== x.name.toLowerCase() ? `${x.benefit.name}` : x.name;
  return `<li><label class="credit-head">${pick(x, preview)}<span class="credit-name" title="${esc(x.name)}">${esc(shownName)}</span></label><span class="badges">${done} ${actionBadge(x, saved, skipped)}</span><span class="small">${amounts.map(esc).join(' · ')}</span>${total ? `<span class="meter"><i style="width:${Math.min(100, Math.round((used / total) * 100))}%"></i></span>` : ''}${x.note ? `<span class="small muted">${esc(x.note)}</span>` : ''}</li>`;
}

function infoRow(x: CreditItem, preview: boolean, saved = false, skipped = false): string {
  const what =
    x.kind === 'VISITS'
      ? `${x.visitsLeft ?? '—'} of ${x.visitsTotal ?? '—'} visits left${x.untilDate ? ` · through ${x.untilDate}` : ''}`
      : x.kind === 'SPEND_THRESHOLD'
        ? `${money(x.usedCents ?? 0)} spent${x.remainingCents != null ? ` · ${money(x.remainingCents)} to go` : ''}`
        : x.status === 'COMPLETED'
          ? 'status earned'
          : 'status';
  const where = x.target ? ` → ${x.target}` : '';
  return `<li><label class="credit-head">${pick(x, preview)}<span class="credit-name" title="${esc(x.name)}">${esc(x.name)}</span></label><span class="badges">${actionBadge(x, saved, skipped)}</span><span class="small muted">${esc(what + where)}</span>${x.note && x.action !== 'SAVE_VISITS' && x.action !== 'SAVE_SPEND' ? `<span class="small muted">${esc(x.note)}</span>` : ''}</li>`;
}

/** Banks without a tracker page: the card's credits with an amount to fill in (used this period, in total). */
function checklistHtml(c: CreditsHeld): string {
  const rows = c.checklist ?? [];
  const seen = c.seen ?? [];
  const per = (p: string) => ({ MONTHLY: 'this month', QUARTERLY: 'this quarter', SEMIANNUAL: 'this half-year', ANNUAL: 'this year' })[p] ?? 'this period';
  const seenFor = (id: string) => seen.filter((x) => x.benefit?.id === id);
  const exact = (n: number) => `$${(n / 100).toFixed(2)}`;
  const line = (x: SeenCredit) => `−${exact(x.amountCents)}${x.date ? ` ${new Date(`${x.date}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}` : ''}${x.pending ? ' (pending)' : ''}`;
  const other = seen.filter((x) => !x.benefit);
  const link = server && c.card ? `<a class="secondary button-link" href="${esc(`${server}/wallet/${c.card.walletCardId}`)}" target="_blank" rel="noopener">Open in PointWise</a>` : '';
  if (!rows.length)
    return `<p class="small">${esc(c.reason ?? '')}</p><p class="small muted">${esc(c.card?.name ?? 'This card')} has no credits in PointWise to fill in.</p>${link ? `<div class="row-actions">${link}</div>` : ''}`;
  // a bank without a tracker already says so above the list; a tracker bank's reason says why the page was not read
  const why = c.issuer.creditTracker === 'TRACKER' && c.reason ? `<p class="small">${esc(c.reason)}</p>` : '';
  return `${why}
    <ul class="credits checklist">${rows
      .map((r) => {
        const s = seenFor(r.benefitId);
        const fromPage = r.seenCents > 0 && r.suggestedCents > r.recordedCents;
        return `<li><label class="credit-name" for="used-${esc(r.benefitId)}">${esc(r.name)}</label><span class="small muted">${esc(`${money(r.recordedCents)} of ${money(r.amountPerPeriodCents)} recorded ${per(r.period)}`)}</span>
          <span class="used-row"><span class="small">Used ${esc(per(r.period))} $</span><input id="used-${esc(r.benefitId)}" class="used-input" type="number" inputmode="decimal" min="0" step="0.01" max="${(r.amountPerPeriodCents / 100).toFixed(2)}" value="${(r.suggestedCents / 100).toFixed(2)}" data-benefit="${esc(r.benefitId)}" data-recorded="${r.recordedCents}" data-suggested="${r.suggestedCents}" data-frompage="${fromPage ? '1' : ''}"></span>
          ${s.length ? `<span class="small">Seen on this page: ${esc(s.map(line).join(', '))}</span>` : ''}</li>`;
      })
      .join('')}</ul>
    ${other.length ? `<p class="small muted">Other credits seen on this page, not matched to a credit of this card: ${esc(other.map((x) => `${x.description} ${line(x)}`).join('; '))}</p>` : ''}
    <p class="small muted">Saving adds only what PointWise has not recorded; it never lowers an amount. If you import this card's statements, PointWise records statement credits from them by itself.</p>
    <div class="row-actions"><button class="primary" data-action="credits-manual">Save</button>${link}<button class="secondary" data-action="credits-discard">Close</button></div>`;
}

function creditsHtml(c: CreditsHeld): string {
  if (c.status === 'CHECKLIST') return checklistHtml(c);
  if (c.status === 'NEEDS_CARD' && c.candidates?.length)
    return `<div class="card warn"><p>${esc(c.reason ?? 'Choose the card.')}</p><div class="field"><label for="credit-card">Card</label><select id="credit-card">${c.candidates.map((x) => `<option value="${esc(x.walletCardId)}">${cardLine(x)}</option>`).join('')}</select></div><button class="primary" data-action="credits-card">Read for this card</button></div>`;
  if (!c.items.length) return c.reason ? (c.status === 'SAVED' ? `<p class="small">${esc(c.reason)}</p>` : `<p class="small warn-text">${esc(c.reason)}</p>${diagHtml(c.diagnostics ?? null, c.pageFacts)}`) : '';
  const preview = c.status === 'PREVIEW';
  const saved = c.status === 'SAVED';
  const skipped = new Set(c.skipped ?? []);
  const credit = c.items.filter(isCredit);
  const going = credit.filter((x) => x.status !== 'COMPLETED');
  const done = credit.filter((x) => x.status === 'COMPLETED');
  const info = c.items.filter((x) => !isCredit(x));
  const toSave = c.items.filter(willSave).length;
  const list = (title: string, rows: string[]) => (rows.length ? `<div class="small muted">${esc(title)}</div><ul class="credits">${rows.join('')}</ul>` : '');
  const row = (x: CreditItem) => (isCredit(x) ? creditRow : infoRow)(x, preview, saved, skipped.has(x.key ?? ''));
  return `${list('Credits', going.map(row))}${list('Completed', done.map(row))}${list('Status, lounge visits and spend progress', info.map(row))}
    ${preview ? (toSave ? `<p class="small muted">${toSave} item(s) will be saved; untick any you want to leave out. Saving only adds what PointWise does not have yet; it never lowers what you entered, and a status PointWise already tracks is left as it is.</p><div class="row-actions"><button class="primary" data-action="credits-save">Save</button><button class="secondary" data-action="credits-discard">Discard</button></div>` : '<p class="small">PointWise is already up to date with this page.</p>') : c.reason ? `<p class="small">${esc(c.reason)}</p>` : ''}`;
}

/** Site access for the bank (and the server) on this click; also records that the terms note was read. */
async function bankAccess(i: IssuerInfo): Promise<boolean> {
  if (!server) {
    say('Not connected to PointWise. Check Settings.', 'error');
    return false;
  }
  if (household?.members.length && !member) {
    say('Choose the household member first.', 'error');
    return false;
  }
  const box = document.getElementById('ack') as HTMLInputElement | null;
  if (!acked.includes(i.code) && !box?.checked) {
    say('Tick the box to confirm you have read the note about this bank’s terms.', 'error');
    return false;
  }
  const next = [...new Set([...acked, i.code])];
  const granted = await askAccess([`${server}/*`, ...bankOrigins(i.domains)], { acked: next });
  if (granted !== true) {
    say(granted === 'error' ? 'Chrome did not show the permission prompt. Click again.' : `Access to ${i.name}'s site was declined.`, 'error');
    return false;
  }
  acked = next;
  return true;
}

// ── statements ──────────────────────────────────────────────────────────────────
async function startWatch() {
  const i = issuerOf();
  if (!i || !tab?.id || !(await bankAccess(i))) return;
  watch = { memberId: member?.id ?? null, issuerCode: i.code, tabId: tab.id, until: Date.now() + WATCH_MS };
  await chromeApi().storage.local.set({ watch, caught: null });
  say(`Watching for 3 minutes. Click ${i.name}'s own Download button for the statement (PDF, CSV, OFX or QFX).`, 'info');
  render();
}

async function stopWatch() {
  watch = null;
  await chromeApi().storage.local.set({ watch: null });
  render();
}

async function onCaught(c: Caught) {
  await chromeApi().storage.local.set({ caught: null });
  watch = null;
  if (c.memberId !== (member?.id ?? null)) {
    const who = household?.members.find((m) => m.id === c.memberId);
    return say(`A statement download was caught for ${who?.name ?? 'another member'}. Switch to them and download it again.`, 'info');
  }
  const issuer = ISSUERS.find((x) => x.code === c.issuerCode) ?? null;
  if (!canRefetch(c.url)) return say(`The bank made "${c.filename || 'the file'}" in the page itself, so it cannot be fetched again. Drop the downloaded file here.`, 'info');
  say('Fetching the statement you downloaded…');
  const f = await fetchInTab(c.tabId, c.url);
  if (!f.ok || !f.base64) return say(`${f.message ?? 'The statement could not be fetched again.'} Drop the downloaded file${c.filename ? ` (${c.filename})` : ''} here instead.`, 'error');
  const format = statementFormat({ name: c.filename || f.name, url: c.url, mime: f.mime || c.mime });
  await previewFile({ bytes: base64ToBytes(f.base64), name: fileNameFor(c.filename || f.name, c.url, format), mime: f.mime || c.mime }, issuer, 'download');
}

async function findLinks() {
  const i = issuerOf();
  if (!i || !tab?.id) return;
  if (!i.scripted) return say(`${i.name}'s terms do not allow this. Download the statement yourself with the watch on.`, 'info');
  if (!(await bankAccess(i))) return;
  try {
    links = rankStatementLinks(await statementLinks(tab.id));
  } catch {
    return say('This page could not be read. Reload it and try again.', 'error');
  }
  say(links.length ? 'Choose the statement to import (the newest is selected).' : 'No statement links here.', 'info');
  render();
}

async function fetchLink() {
  const i = issuerOf();
  const n = Number((document.querySelector('input[name=link]:checked') as HTMLInputElement | null)?.value ?? 0);
  const l = links?.[n];
  if (!i || !l || !tab?.id) return;
  say('Fetching the statement…');
  const f = await fetchInTab(tab.id, l.href);
  if (!f.ok || !f.base64) return say(`${f.message ?? 'The statement could not be fetched.'} Download it yourself with the watch on, or drop the file.`, 'error');
  if (!statementFormat({ name: f.name, url: l.href, mime: f.mime }) && !/pdf|csv|ofx|qfx/i.test(f.mime ?? '')) return say('That link is not a statement file (PDF, CSV, OFX or QFX). Pick another, or download it yourself.', 'error');
  links = null;
  await previewFile({ bytes: base64ToBytes(f.base64), name: fileNameFor(f.name, l.href, l.format ?? statementFormat({ mime: f.mime })), mime: f.mime ?? '' }, i, 'link');
}

async function dropFile(file: File) {
  if (!server) return say('Not connected to PointWise. Check Settings.', 'error');
  if (household?.members.length && !member) return say('Choose the household member first.', 'error');
  if (file.size > MAX_FILE_BYTES) return say('The file is larger than 10 MB.', 'error');
  if (!statementFormat({ name: file.name, mime: file.type })) return say('Drop a statement as PDF, CSV, OFX or QFX.', 'error');
  await previewFile({ bytes: new Uint8Array(await file.arrayBuffer()), name: file.name, mime: file.type }, issuerOf(), 'drop');
}

const statementFields = (p: Pending, extra: Record<string, string | undefined> = {}) => ({ householdMemberId: p.memberId, issuerCode: p.issuer?.code, ...extra });

async function previewFile(file: Pending['file'], issuer: IssuerInfo | null, source: Pending['source']) {
  if (!server || !member) return say(member ? 'Not connected to PointWise.' : 'Choose the household member first.', 'error');
  say('Reading the statement…');
  const p: Pending = { memberId: member.id, issuer, file, source, preview: { status: 'NEEDS_CARD' } };
  const r = await postFile<StatementPreview>(server, token, 'card-extension/statements/preview', statementFields(p), file);
  if (!r.ok) {
    void note({ issuer, kind: 'statement', outcome: 'ERROR', message: `${file.name}: ${r.message}` });
    return say(r.message, 'error');
  }
  p.preview = r.body;
  lastPreview = r.body;
  const k = pendingKey(member.id, issuer?.code ?? 'ANY');
  pending.set(k, p);
  if (r.body.status === 'READY' && issuer && autoImport[issuer.code]) return doImport(k, {});
  say(r.body.status === 'READY' ? 'Check the preview, then Import.' : (r.body.reason ?? 'Check the preview.'), r.body.status === 'READY' ? 'info' : 'info');
  if (view !== 'bank') setView('bank');
  else render();
}

async function doImport(k: string, opts: { walletCardId?: string; confirmMember?: boolean; force?: boolean }) {
  const p = pending.get(k);
  if (!p || !server) return;
  // a preview belongs to the member it was made for
  if (p.memberId !== member?.id) return say('This preview is for another member. Switch back to them to import it.', 'error');
  say('Importing…');
  const walletCardId = opts.walletCardId ?? p.chosenCard ?? p.preview.card?.walletCardId;
  const r = await postFile<{ imported: boolean; status: string; reason?: string; card?: { walletCardId: string; name: string; lastFour: string | null }; rows?: number; duplicates?: number; benefitUpdates?: number; period?: { start: string | null; end: string | null } | null; memberMismatch?: StatementPreview['memberMismatch']; duplicate?: StatementPreview['duplicate']; candidates?: StatementPreview['candidates'] }>(
    server,
    token,
    'card-extension/statements',
    statementFields(p, { walletCardId, confirmMember: opts.confirmMember ? 'true' : undefined, force: opts.force ? 'true' : undefined }),
    p.file,
  );
  if (!r.ok) {
    void note({ issuer: p.issuer, kind: 'statement', outcome: 'ERROR', message: `${p.file.name}: ${r.message}` });
    return say(r.message, 'error');
  }
  const b = r.body;
  if (!b.imported) {
    p.preview = { ...p.preview, status: (b.status as StatementPreview['status']) ?? p.preview.status, reason: b.reason, ...(b.memberMismatch ? { memberMismatch: b.memberMismatch } : {}), ...(b.duplicate ? { duplicate: b.duplicate } : {}), ...(b.candidates ? { candidates: b.candidates } : {}) };
    void note({ issuer: p.issuer, kind: 'statement', outcome: (b.status as LastOutcome) ?? 'ERROR', message: `${p.file.name}: ${b.reason ?? 'not imported'}`, walletCardId: b.card?.walletCardId ?? walletCardId });
    say(b.reason ?? 'Not imported.', 'info');
    return render();
  }
  pending.delete(k);
  const msg = `${b.card ? `${b.card.name}${b.card.lastFour ? ` …${b.card.lastFour}` : ''}` : 'Statement'}: ${b.rows ?? 0} transaction(s) imported${b.duplicates ? `, ${b.duplicates} already there` : ''}${b.benefitUpdates ? `, ${b.benefitUpdates} benefit update(s)` : ''} (${periodText(b.period)}).`;
  void note({ issuer: p.issuer, kind: 'statement', outcome: 'IMPORTED', message: msg, walletCardId: b.card?.walletCardId });
  say(msg, 'ok');
  void connect(false);
  render();
}

// ── credits ─────────────────────────────────────────────────────────────────────
async function readCredits(walletCardId: string | undefined = cardFor.get(key())) {
  const i = issuerOf();
  if (!i || !tab?.id || !member || !(await bankAccess(i))) return;
  say('Reading the credits on this page…');
  let read: Awaited<ReturnType<typeof readPage>>;
  try {
    read = await readPage(tab.id, i.domains);
  } catch {
    return say('This page could not be read. Reload it and try again.', 'error');
  }
  const text = trimText(read.text);
  if (text.length < 10) return say(`The page has no readable text yet (${read.facts.frames} frame(s) read). Wait for it to load.`, 'error');
  const pageHash = (await sha256Hex(text)).slice(0, 32);
  await sendCredits({ memberId: member.id, issuer: i, text, pageHash, walletCardId, items: [], status: '', pagePath: read.path || undefined, pageFacts: read.facts }, true);
}

async function sendCredits(h: CreditsHeld, preview: boolean, skip: string[] = []) {
  if (!server) return;
  if (h.memberId !== member?.id) return say('These credits were read for another member. Switch back to save them.', 'error');
  const r = await postJson<SaveCounts & { accepted: boolean; status: string; reason?: string; items?: CreditItem[]; candidates?: CreditsHeld['candidates']; card?: CreditsHeld['card']; diagnostics?: Diagnostics; checklist?: ChecklistRow[]; seen?: SeenCredit[] }>(server, token, 'card-extension/benefits/snapshot', {
    householdMemberId: h.memberId,
    issuerCode: h.issuer.code,
    ...(h.walletCardId ? { walletCardId: h.walletCardId } : {}),
    text: h.text,
    pageHash: h.pageHash,
    preview,
    ...(h.pagePath ? { pagePath: h.pagePath } : {}),
    ...(h.pageFacts ? { pageFacts: h.pageFacts } : {}),
    ...(skip.length ? { skip } : {}),
  });
  const k = pendingKey(h.memberId, h.issuer.code);
  if (!r.ok) return say(r.message, 'error');
  const b = r.body;
  const held: CreditsHeld = { ...h, items: b.items ?? [], status: b.status, reason: b.reason, candidates: b.candidates, walletCardId: h.walletCardId ?? b.card?.walletCardId, diagnostics: b.diagnostics, checklist: b.checklist, seen: b.seen, card: b.card };
  if (b.status === 'SAVED') {
    const msg = savedMessage(b);
    credits.set(k, { ...held, reason: msg, skipped: skip });
    void note({ issuer: h.issuer, kind: 'credits', outcome: 'SAVED', message: `${h.issuer.name} credits: ${msg}`, walletCardId: held.walletCardId });
    say(msg, 'ok');
    void connect(false);
  } else {
    credits.set(k, held);
    // everything matched and there is something to add: no need to review
    // only updates to credits PointWise has, nothing to add or route elsewhere: no need to review
    const changes = held.items.filter(willSave);
    if (b.status === 'PREVIEW' && changes.length && changes.every((x) => x.action === 'UPDATE')) return sendCredits(held, false);
    if (b.status === 'PREVIEW' && held.items.length && !changes.length) {
      held.status = 'DONE';
      held.reason = 'PointWise is already up to date with this page.';
    }
    if (b.status === 'CHECKLIST') {
      say(b.checklist?.length ? 'Fill in what you have used, then Save.' : (b.reason ?? 'No credits to fill in.'), 'info');
      return render();
    }
    if (b.status === 'NOTHING_READ') void note({ issuer: h.issuer, kind: 'credits', outcome: 'NOTHING', message: b.reason ?? 'No credits read.' });
    say(held.reason ?? 'Check the credits, then Save.', b.status === 'NOTHING_READ' ? 'error' : 'info');
  }
  render();
}

/** Saves the checklist: each credit's amount used this period, in total (only what PointWise lacks is added). */
async function saveChecklist() {
  const k = key();
  const h = credits.get(k);
  if (!server || !h?.card || !member) return;
  if (h.memberId !== member.id) return say('These credits were read for another member. Switch back to save them.', 'error');
  const entries = Array.from(document.querySelectorAll<HTMLInputElement>('#view-bank .used-input'))
    .map((el) => {
      const usedCents = Math.max(0, Math.round(Number(el.value || '0') * 100));
      // verified only when the member kept the amount filled in from the credits seen on the page
      return { benefitId: el.dataset.benefit ?? '', usedCents, fromPage: !!el.dataset.frompage && usedCents === Number(el.dataset.suggested) };
    })
    .filter((e) => e.benefitId && Number.isFinite(e.usedCents));
  if (!entries.length) return;
  const r = await postJson<SaveCounts & { accepted: boolean; status: string }>(server, token, 'card-extension/benefits/manual', { householdMemberId: member.id, walletCardId: h.card.walletCardId, entries, pageHash: h.pageHash });
  if (!r.ok) return say(r.message, 'error');
  const msg = savedMessage(r.body);
  credits.set(k, { ...h, status: 'SAVED', reason: msg, items: [], checklist: undefined });
  void note({ issuer: h.issuer, kind: 'credits', outcome: 'SAVED', message: `${h.issuer.name} credits (entered): ${msg}`, walletCardId: h.card.walletCardId });
  say(msg, 'ok');
  void connect(false);
  render();
}

// ── offers ──────────────────────────────────────────────────────────────────────
async function readOffers() {
  const i = issuerOf();
  if (!i || !tab?.id || !member || !(await bankAccess(i))) return;
  say('Reading the offers on this page…');
  const read = await readPage(tab.id, i.domains).catch(() => null);
  const text = trimText(read?.text ?? '');
  if (text.length < 10) return say(`The page has no readable text yet${read ? ` (${read.facts.frames} frame(s) read)` : ''}. Wait for it to load.`, 'error');
  const k = key();
  const chosen = cardsOf(household, member, i.code).find((c) => c.walletCardId === cardFor.get(k));
  const r = await postJson<{ accepted: boolean; accountId?: string; reason?: string; found?: number; enrolled?: number; crossSells?: number; cardMatched?: boolean; cardLastFour?: string | null; added?: number; updated?: number; removed?: number; toAdd?: typeof queue; diagnostics?: Diagnostics | null }>(server!, token, 'offer-automation/extension/snapshot', {
    issuer: i.name,
    householdMemberId: member.id,
    text,
    pageHash: (await sha256Hex(text)).slice(0, 32),
    capturedAt: new Date().toISOString(),
    ...(chosen?.lastFour ? { lastFour: chosen.lastFour } : {}),
    ...(read?.path ? { pagePath: read.path } : {}),
    ...(read ? { pageFacts: read.facts } : {}),
  });
  if (!r.ok) return say(r.message, 'error');
  offerAccountId = r.body.accountId ?? null;
  queue = r.body.toAdd ?? [];
  const b = r.body;
  const msg = b.accepted
    ? `${b.found ?? 0} offer(s) read: ${b.enrolled ?? 0} already on the card, ${(b.found ?? 0) - (b.enrolled ?? 0)} to add${b.crossSells ? `, ${b.crossSells} product banner(s) skipped` : ''}. ${b.added ?? 0} new, ${b.updated ?? 0} changed, ${b.removed ?? 0} gone.${b.cardMatched === false ? ' The card could not be told from the page (choose it above); the offers are kept for the bank.' : b.cardLastFour ? ` Card …${b.cardLastFour}.` : ''}`
    : (b.reason ?? 'No offers recognised.');
  offersSeen.set(k, { ok: b.accepted, message: msg, diagnostics: b.diagnostics ?? null, facts: read?.facts });
  void note({ issuer: i, kind: 'offers', outcome: b.accepted ? 'SAVED' : 'NOTHING', message: `${i.name} offers: ${msg}` });
  say(b.accepted ? msg : 'No offers found. See the Offers section for why.', b.accepted ? 'ok' : 'error');
  render();
}

async function refreshQueue() {
  if (!server || !offerAccountId) return;
  const chosenKey = cardFor.get(key()) ?? '';
  const qs = new URLSearchParams({ accountId: offerAccountId, ...(chosenKey ? { cardKey: chosenKey } : {}) });
  const r = await getJson<{ toAdd: QueueItem[] }>(server, token, `offer-automation/extension/queue?${qs.toString()}`);
  if (r.ok) {
    queue = r.body.toAdd ?? [];
    render();
  }
}

async function enroll() {
  const i = issuerOf();
  if (!i || !tab?.id || !queue.length || !offerAccountId || !(await bankAccess(i))) return;
  say('Adding the offers you approved…');
  const chosenLastFour = cardsOf(household, member, i.code).find((c) => c.walletCardId === cardFor.get(key()))?.lastFour ?? null;
  const results = await pressAdd(tab.id, queue.map((q): AddRequest => ({ externalId: q.externalId, cardKey: q.cardKey, merchantText: q.merchantText, cardLastFour: q.cardLastFour ?? chosenLastFour })));
  const r = await postJson(server!, token, 'offer-automation/extension/enroll-results', { accountId: offerAccountId, results });
  const ok = results.filter((x) => x.outcome !== 'FAILURE').length;
  const msg = r.ok ? `${ok} of ${results.length} added. PointWise confirms it the next time you read this page.` : 'The offers were pressed but PointWise could not be told. Read the page again.';
  void note({ issuer: i, kind: 'offers', outcome: 'ENROLLED', message: `${i.name}: ${msg}` });
  const doneKeys = new Set(results.filter((x) => x.outcome !== 'FAILURE').map((x) => `${x.cardKey}|${x.externalId}`));
  queue = queue.filter((q) => !doneKeys.has(`${q.cardKey}|${q.externalId}`));
  say(msg, r.ok && ok === results.length ? 'ok' : 'info');
  render();
}

async function note(e: { issuer: IssuerInfo | null; kind: ActivityEntry['kind']; outcome: ActivityEntry['outcome']; message: string; walletCardId?: string }) {
  activity = await logActivity({ memberId: member?.id ?? null, issuerCode: e.issuer?.code ?? null, issuerName: e.issuer?.name ?? 'Statement file', kind: e.kind, outcome: e.outcome, message: e.message, ...(e.walletCardId ? { walletCardId: e.walletCardId } : {}) });
}

// ── Cards ───────────────────────────────────────────────────────────────────────
function rowHtml(r: Row): string {
  const meta = [r.issuer && r.card ? '' : r.issuerName !== r.name ? r.issuerName : '', r.card?.lastStatement ? `last statement ${periodText({ start: r.card.lastStatement.periodStart, end: r.card.lastStatement.periodEnd })}` : '', r.credits ?? ''].filter(Boolean).join(' · ');
  return `<li class="${r.onTab ? 'on-tab' : ''}"><div class="main"><div class="name" title="${esc(r.name)}">${esc(r.name)}${r.last ? ` <span class="nw">${esc(r.last)}</span>` : ''}</div>${meta ? `<div class="meta">${esc(meta)}</div>` : ''}</div><span class="badge ${r.badge.kind}">${esc(r.badge.label)}</span></li>`;
}

function renderCards() {
  const list = cardRows({ issuers: ISSUERS, ctx: household, member, filter, tabUrl: tab?.url, now: new Date(), outcomes: outcomes() });
  const chips: CategoryFilter[] = ['ALL', ...CATEGORIES];
  $('chips').innerHTML = chips.map((c) => `<button type="button" data-cat="${c}" aria-pressed="${filter.category === c}">${c === 'ALL' ? 'All' : esc(CATEGORY_LABEL[c])} ${list.counts[c]}</button>`).join('');
  $('card-list').innerHTML = [
    list.onTab.length ? `<h2>On this tab</h2><ul class="list">${list.onTab.map(rowHtml).join('')}</ul>` : '',
    list.mine.length ? list.mine.map((g) => `<h2>${esc(g.label)} · ${g.rows.length}</h2><ul class="list">${g.rows.map(rowHtml).join('')}</ul>`).join('') : `<p class="muted">${member ? `No ${filter.category === 'ALL' ? '' : `${CATEGORY_LABEL[filter.category as keyof typeof CATEGORY_LABEL].toLowerCase()} `}cards for ${esc(member.name)}${filter.query ? ' match your search' : ' in PointWise yet'}.` : 'Load your household in Settings to see your cards.'}</p>`,
    list.others.length ? `<details${filter.query ? ' open' : ''}><summary>Banks without a card · ${list.others.length}</summary><ul class="list">${list.others.map(rowHtml).join('')}</ul></details>` : '',
  ].join('');
}

// ── Activity ────────────────────────────────────────────────────────────────────
function renderActivity() {
  const mine = activity.filter((a) => a.memberId === (member?.id ?? null));
  const kinds: Array<[ActivityEntry['kind'], string]> = [
    ['statement', 'Statements'],
    ['credits', 'Benefit credits'],
    ['offers', 'Offers'],
  ];
  const bad = new Set(['ERROR', 'MEMBER_MISMATCH', 'NEEDS_CARD', 'NOTHING']);
  $('view-activity').innerHTML = mine.length
    ? kinds
        .map(([k, label]) => {
          const rows = mine.filter((a) => a.kind === k);
          return rows.length ? `<details ${k === 'statement' ? 'open' : ''}><summary>${label}${member ? ` · ${esc(member.name)}` : ''} · ${rows.length}</summary><ul class="results">${rows.map((a) => `<li class="${a.outcome === 'IMPORTED' || a.outcome === 'SAVED' || a.outcome === 'ENROLLED' ? 'ok' : bad.has(a.outcome) ? 'error' : ''}"><b>${esc(a.issuerName)}</b> · ${esc(new Date(a.at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }))}<br/>${esc(a.message)}</li>`).join('')}</ul></details>` : '';
        })
        .join('')
    : `<p class="muted">Nothing yet for ${esc(member?.name ?? 'this member')}. Statement imports, credit readings and offer runs appear here.</p>`;
}

// ── Settings ────────────────────────────────────────────────────────────────────
function renderSettings() {
  const http = servers.some(isPlainHttp);
  const autoRead = autoReadSettings;
  const held = new Map<string, IssuerInfo>();
  for (const c of household?.cards ?? []) {
    const i = ISSUERS.find((x) => x.code === c.issuerCode);
    if (i) held.set(i.code, i);
  }
  for (const code of Object.keys(autoImport)) {
    const i = ISSUERS.find((x) => x.code === code);
    if (i) held.set(code, i);
  }
  const banks = [...held.values()].sort((a, b) => a.name.localeCompare(b.name));
  $('view-settings').innerHTML = `<div class="card"><div class="title">Your PointWise addresses</div>
      <p class="muted small">Tried in this order; the first that answers is used. Put your Tailscale address (https) first and your home-network address (http://192.168.…) after it.</p>
      ${servers.length ? servers.map((a, i) => `<div class="addr"><div class="main"><span title="${esc(a)}">${i + 1}. ${esc(a)}</span>${a === server ? ' <span class="badge imported">in use</span>' : ''}${isPlainHttp(a) ? ' <span class="badge stale">http</span>' : ''}</div><button class="secondary" data-action="up" data-i="${i}" aria-label="Move ${esc(a)} up" ${i === 0 ? 'disabled' : ''}>↑</button><button class="secondary" data-action="down" data-i="${i}" aria-label="Move ${esc(a)} down" ${i === servers.length - 1 ? 'disabled' : ''}>↓</button><button class="secondary" data-action="remove" data-i="${i}" aria-label="Remove ${esc(a)}">✕</button></div>`).join('') : '<p class="muted">None yet.</p>'}
      ${http ? '<p class="small" style="color:var(--warn)">An http address sends your extension token and statements unencrypted on your home network. Prefer the https (Tailscale) address when you can.</p>' : ''}
      <div class="addr" style="grid-template-columns:1fr auto"><input id="new-server" type="url" placeholder="https://your-server.ts.net or http://192.168.1.20:3000" autocomplete="off"/><button class="secondary" data-action="add">Add</button></div>
    </div>
    <div class="card"><div class="field"><label for="token">Extension token</label><input id="token" type="password" placeholder="pw_pat_…" autocomplete="off" value="${esc(token)}"/></div>
      <p class="muted small">Create one in PointWise → Offers → Automation → Browser Extension. It can send offers, credits and statements, and read your household's card list (last digits only).</p>
      <button class="primary" data-action="connect">Save and connect</button></div>
    <div class="card"><div class="title">Import statements automatically</div>
      <p class="muted small">Off: you see a preview and press Import. On: a statement imports straight away when it matches exactly one card of the chosen member, shows no other member's details and is not already imported; anything else still waits for you.</p>
      ${banks.length ? banks.map((i) => `<label class="toggle"><span>${esc(i.name)}</span><input type="checkbox" data-auto="${esc(i.code)}" ${autoImport[i.code] ? 'checked' : ''}/></label>`).join('') : '<p class="muted small">Your banks appear here once the household is loaded.</p>'}
    </div>
    <div class="card"><div class="title">Read automatically when I visit</div>
      <label class="toggle"><span>On for the banks ticked below</span><input type="checkbox" data-autoread="on" ${autoRead.enabled ? 'checked' : ''}/></label>
      <p class="muted small">When you open a ticked bank's credit tracker page (American Express) or its offers page yourself, already signed in, and PointWise says it is due, the extension reads it once without a click (at most every 12 hours) for the household member chosen above. It never signs in, types or clicks; a page showing another member's card is not saved. Banks whose terms allow reading only on your click are not offered.</p>
      ${banks.filter((i) => i.scripted).map((i) => `<label class="toggle"><span>${esc(i.name)}</span><input type="checkbox" data-autoread-code="${esc(i.code)}" ${autoRead.codes.includes(i.code) ? 'checked' : ''} ${autoRead.enabled ? '' : 'disabled'}/></label>`).join('')}
    </div>
    <details><summary>Debug: the last statement preview</summary>${lastPreview ? `<dl class="kv"><dt>Status</dt><dd>${esc(lastPreview.status)}</dd><dt>Card</dt><dd>${lastPreview.card ? cardLine(lastPreview.card) : '—'}</dd><dt>Format</dt><dd>${esc(lastPreview.format ?? '—')}</dd><dt>Period</dt><dd>${esc(periodText(lastPreview.period))}</dd><dt>Rows</dt><dd>${esc(lastPreview.totals?.rows ?? '—')}</dd><dt>Check</dt><dd>${esc(lastPreview.validation?.status ?? '—')}</dd></dl>` : '<p class="muted small">Nothing yet.</p>'}<p class="muted small">Only these counts are kept here, never the statement or the page text.</p></details>`;
}

async function addServer() {
  const s = normalizeServer($<HTMLInputElement>('new-server').value);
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
  const granted = await askAccess(serverOrigins(servers), { servers, token });
  if (granted !== true) return say('Allow access to your PointWise addresses to connect.', 'error');
  await connect(true);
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
  const order: View[] = ['bank', 'cards', 'activity', 'settings'];
  const next = order[(order.indexOf(view) + (k === 'ArrowRight' ? 1 : order.length - 1)) % order.length];
  setView(next);
  $(`tab-${next}`).focus();
});
$('member').addEventListener('change', () => chooseMember($<HTMLSelectElement>('member').value));
$('view-bank').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button');
  const a = b?.dataset.action;
  const k = key();
  if (a === 'watch') void startWatch();
  else if (a === 'unwatch') void stopWatch();
  else if (a === 'find') void findLinks();
  else if (a === 'fetch-link') void fetchLink();
  else if (a === 'open' && tab?.id && b?.dataset.url) void chromeApi().tabs.update(tab.id, { url: b.dataset.url });
  else if (a === 'import') void doImport(k, {});
  else if (a === 'import-card') void doImport(k, { walletCardId: ($<HTMLSelectElement>('pick-card')).value });
  else if (a === 'confirm-member') void doImport(k, { confirmMember: true });
  else if (a === 'force') void doImport(k, { force: true });
  else if (a === 'switch-member') {
    const p = pending.get(k);
    const to = p?.preview.memberMismatch?.memberId;
    if (p && to) {
      pending.delete(k);
      chooseMember(to);
      renderMembers();
      void previewFile(p.file, p.issuer, p.source);
    }
  } else if (a === 'discard') {
    pending.delete(k);
    say('Nothing was imported.', 'info');
    render();
  } else if (a === 'credits') void readCredits();
  else if (a === 'credits-card') void readCredits(($<HTMLSelectElement>('credit-card')).value);
  else if (a === 'credits-manual') void saveChecklist();
  else if (a === 'credits-save') {
    const h = credits.get(k);
    const skip = Array.from(document.querySelectorAll<HTMLInputElement>('#view-bank .save-pick')).filter((b) => !b.checked).map((b) => b.dataset.key ?? '').filter(Boolean);
    if (h) void sendCredits(h, false, skip);
  } else if (a === 'credits-discard') {
    credits.delete(k);
    render();
  } else if (a === 'offers') void readOffers();
  else if (a === 'enroll') void enroll();
});
$('view-bank').addEventListener('change', (e) => {
  const t = e.target as HTMLInputElement;
  if (t.id === 'card-for') {
    if (t.value) cardFor.set(key(), t.value);
    else cardFor.delete(key());
    void chromeApi().storage.local.set({ cardFor: Object.fromEntries(cardFor) });
    void refreshQueue();
    return;
  }
  if (t.id === 'file' && t.files?.[0]) void dropFile(t.files[0]);
});
$('view-bank').addEventListener('dragover', (e) => {
  const d = (e.target as HTMLElement).closest('.drop');
  if (!d) return;
  e.preventDefault();
  d.classList.add('over');
});
$('view-bank').addEventListener('dragleave', (e) => (e.target as HTMLElement).closest('.drop')?.classList.remove('over'));
$('view-bank').addEventListener('drop', (e) => {
  const d = (e.target as HTMLElement).closest('.drop');
  if (!d) return;
  e.preventDefault();
  d.classList.remove('over');
  const f = (e as DragEvent).dataTransfer?.files?.[0];
  if (f) void dropFile(f);
});
$('chips').addEventListener('click', (e) => {
  const c = (e.target as HTMLElement).closest('button')?.dataset.cat as CategoryFilter | undefined;
  if (c) {
    filter = { ...filter, category: c };
    renderCards();
  }
});
let searchTimer: ReturnType<typeof setTimeout> | undefined;
$('search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    filter = { ...filter, query: $<HTMLInputElement>('search').value };
    renderCards();
  }, 120);
});
$('view-settings').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button');
  const a = b?.dataset.action;
  const i = Number(b?.dataset.i);
  if (a === 'add') void addServer();
  else if (a === 'up') void moveServer(i, -1);
  else if (a === 'down') void moveServer(i, 1);
  else if (a === 'remove') void moveServer(i, 0);
  else if (a === 'connect') void saveAndConnect();
});
$('view-settings').addEventListener('change', (e) => {
  const t = e.target as HTMLInputElement;
  if (!t.dataset.auto) return;
  autoImport = { ...autoImport, [t.dataset.auto]: t.checked };
  void chromeApi().storage.local.set({ autoImport });
});
chromeApi().tabs.onActivated.addListener(() => void onTabChange());
chromeApi().tabs.onUpdated.addListener((_id, info) => {
  if (info.url || info.status === 'complete') void onTabChange();
});
chromeApi().storage.onChanged.addListener((changes) => {
  const c = changes.caught as { newValue?: Caught } | undefined;
  if (c?.newValue) void onCaught(c.newValue);
  if ('watch' in changes) {
    watch = ((changes.watch as { newValue?: Watch }).newValue as Watch | undefined) ?? null;
    if (view === 'bank') render();
  }
});

void load().catch(() => say('Something went wrong loading the panel. Close and reopen it.', 'error'));

// ── Read automatically when I visit (background.ts decides; this only stores the choice) ──
void chromeApi().storage.local.get(['autoCapture']).then((s) => {
  autoReadSettings = cleanAutoSettings(s.autoCapture);
});
$('view-settings').addEventListener('change', (e) => {
  const t = e.target as HTMLInputElement;
  if (t.dataset.autoread === undefined && t.dataset.autoreadCode === undefined) return;
  const codes = new Set(autoReadSettings.codes);
  if (t.dataset.autoreadCode) {
    if (t.checked) codes.add(t.dataset.autoreadCode);
    else codes.delete(t.dataset.autoreadCode);
  }
  autoReadSettings = { enabled: t.dataset.autoread !== undefined ? t.checked : autoReadSettings.enabled, codes: [...codes] };
  void chromeApi().storage.local.set({ autoCapture: autoReadSettings }).then(() => renderSettings());
});
