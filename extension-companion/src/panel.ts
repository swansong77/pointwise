/**
 * PointWise Companion Side Panel:
 * Single unified interface for Checkout Advisor, Cards/Offers/Statements, Loyalty Sync & Refresh, Activity, and Settings.
 */
import {
  activeServer,
  askAccess,
  bankOrigins,
  chromeApi,
  currentTab,
  fetchCompanionAdvice,
  getJson,
  loadSaved,
  logActivity,
  loyaltyCaptureOrigins,
  postJson,
  pressAdd,
  readBankPage,
  readLoyaltyExtraction,
  readLoyaltyPage,
  sendLoyaltyCapture,
  serverOrigins,
  type ActivityEntry,
  type Saved,
  type Tab,
} from './actions.js';
import { autoFill, fillLoginForm } from './autologin.js';
import { checkPage, esc, tokenLooksValid, trimText, type AddRequest, type IssuerInfo } from './cards-capture.js';
import { buildOverlaySpec, formatCents, injectCheckoutOverlayScript } from './checkout-advisor.js';
import { cleanServers } from './common/servers.js';
import {
  accountNote,
  cardsOf,
  defaultMember,
  fetchCardsContext,
  fetchLoyaltyHousehold,
  memberFields,
  memberLabel,
  type HouseholdMember,
} from './household.js';
import { ISSUERS } from './issuers.generated.js';
import { analyzeRewardsExtraction, checkCapture } from './loyalty-capture.js';
import { MERCHANTS } from './merchants.generated.js';
import { PROGRAMS } from './programs.generated.js';
import { ago, detectSiteContext } from './view-model.js';

type View = 'site' | 'cards' | 'loyalty' | 'activity' | 'settings';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const say = (text: string, kind: 'ok' | 'error' | 'info' = 'info') => {
  const el = $('status');
  el.textContent = text;
  el.className = kind;
};

let savedState: Saved | null = null;
let server: string | null = null;
let member: HouseholdMember | null = null;
let tab: Tab | undefined;
let view: View = 'site';
let cardFilter = '';
let loyaltyFilter = '';

function setView(next: View) {
  view = next;
  (['site', 'cards', 'loyalty', 'activity', 'settings'] as View[]).forEach((v) => {
    $(`tab-${v}`).setAttribute('aria-selected', String(v === next));
    $(`view-${v}`).hidden = v !== next;
  });
  void render();
}

function renderMembers() {
  const members = savedState?.cardsHousehold?.members ?? savedState?.loyaltyHousehold?.members ?? [];
  const sel = $<HTMLSelectElement>('member');
  sel.innerHTML = members.length
    ? members.map((m) => `<option value="${esc(m.id)}"${m.id === member?.id ? ' selected' : ''}>${esc(memberLabel(m))}</option>`).join('')
    : '<option value="">Not connected</option>';
  sel.disabled = !members.length;
}

async function connect(loud: boolean) {
  if (!savedState) return;
  $('conn').className = 'conn';
  server = await activeServer(savedState.servers);
  if (!server) {
    $('conn').className = 'conn err';
    if (loud) say('None of your PointWise server addresses responded.', 'error');
    return;
  }
  $('conn').className = 'conn ok';
  const now = new Date();
  const [lCtx, cCtx] = await Promise.all([
    fetchLoyaltyHousehold(server, savedState.token, now),
    fetchCardsContext(server, savedState.token, now),
  ]);
  if ('members' in lCtx) {
    savedState.loyaltyHousehold = lCtx;
    await chromeApi().storage.local.set({ household: lCtx });
  }
  if ('members' in cCtx) {
    savedState.cardsHousehold = cCtx;
    await chromeApi().storage.local.set({ cardsHousehold: cCtx });
  }
  member = defaultMember(savedState.cardsHousehold ?? savedState.loyaltyHousehold, member?.id ?? savedState.memberId);
  if (member) await chromeApi().storage.local.set({ memberId: member.id });
  renderMembers();
  await render();
  if (loud) say(`Connected to ${server}.`, 'ok');
}

async function renderSiteView() {
  const root = $('view-site');
  if (!savedState || !savedState.servers.length || !tokenLooksValid(savedState.token)) {
    root.innerHTML = `<div class="card"><p><strong>Welcome to PointWise Companion</strong></p><p class="muted">Configure your PointWise server URL and paste your Companion token (Settings) to enable Checkout Advisor, Card Offers, Statements, and Loyalty Sync.</p><button id="go-settings" type="button" class="primary">Open Settings</button></div>`;
    root.querySelector('#go-settings')?.addEventListener('click', () => setView('settings'));
    return;
  }

  tab = await currentTab();
  const ctx = detectSiteContext(tab?.url, ISSUERS, PROGRAMS, MERCHANTS, savedState.links);

  if (ctx.kind === 'merchant') {
    root.innerHTML = `<div class="card"><div class="title">${esc(ctx.merchant.name)} <span class="badge">${esc(ctx.merchant.category)}</span></div><p class="muted">Loading stack advisor…</p></div>`;
    const sUrl = server ?? (await activeServer(savedState.servers));
    if (!sUrl) {
      root.innerHTML = `<div class="card"><p class="muted">PointWise server unreachable.</p></div>`;
      return;
    }
    const r = await fetchCompanionAdvice(sUrl, savedState.token, ctx.host, 10_000);
    if (!r.ok || !r.body.matched) {
      root.innerHTML = `<div class="card"><div class="title">${esc(ctx.merchant.name)}</div><p class="muted">${esc(r.ok ? 'No recommendations found.' : r.message)}</p></div>`;
      return;
    }
    const a = r.body;
    const portalHref = a.bestPortal?.portalClickPath ? `${sUrl}${a.bestPortal.portalClickPath}` : '';
    const planHref = a.plannerPath ? `${sUrl}${a.plannerPath}` : `${sUrl}/offers/plan`;
    root.innerHTML = `
      <div class="card">
        <div class="title">${esc(a.merchant?.name ?? ctx.merchant.name)} <span class="badge ok">${esc(formatCents(a.expectedStackCents))} stack</span></div>
        <div class="stack" style="margin-top:8px;display:grid;gap:8px;font-size:13px;">
          <div><strong>Best Card:</strong> ${esc(a.bestCard?.cardName ?? 'None')} ${a.bestCard?.rateLabel ? `(${esc(a.bestCard.rateLabel)})` : ''}<div class="muted small">${esc(a.bestCard?.reason ?? '')}</div></div>
          <div><strong>Active Offers (${a.activeOffers?.length ?? 0}):</strong> ${a.activeOffers?.length ? a.activeOffers.map((o) => `<div>${esc(o.title)} · ${esc(o.cardName)}</div>`).join('') : '<span class="muted">None active</span>'}</div>
          <div><strong>Best Portal:</strong> ${a.bestPortal ? `${esc(a.bestPortal.name)} — ${esc(a.bestPortal.label)}${a.bestPortal.boostShareBps ? ` (+${(a.bestPortal.boostShareBps / 100).toFixed(0)}% Boost)` : ''}` : '<span class="muted">None</span>'}</div>
        </div>
        <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap;">
          <button id="inject-pill" type="button" class="secondary">Show Checkout Pill</button>
          ${portalHref ? `<a class="button secondary" href="${esc(portalHref)}" target="_blank" rel="noopener noreferrer">Activate Portal</a>` : ''}
          <a class="button primary" href="${esc(planHref)}" target="_blank" rel="noopener noreferrer">Compare Purchases</a>
        </div>
      </div>
    `;
    root.querySelector('#inject-pill')?.addEventListener('click', () => {
      void (async () => {
        if (!tab?.id || !tab.url) return;
        const ok = await askAccess([`${new URL(tab.url).origin}/*`]);
        if (ok !== true) return say('Allow site access to inject the Checkout Pill.', 'info');
        const spec = buildOverlaySpec(a, sUrl);
        if (spec) {
          await chromeApi().scripting.executeScript({ target: { tabId: tab.id }, func: injectCheckoutOverlayScript, args: [spec] });
          await logActivity({ memberId: member?.id ?? null, subjectCode: ctx.merchant.slug, subjectName: ctx.merchant.name, kind: 'advisor', outcome: 'SHOWN', message: `${formatCents(a.expectedStackCents)} stack (${a.bestCard?.cardName ?? 'card'})` });
          say('Checkout Pill displayed.', 'ok');
        }
      })();
    });
    return;
  }

  if (ctx.kind === 'issuer') {
    const mine = cardsOf(savedState.cardsHousehold, member, ctx.issuer.code);
    const chosenKey = `${member?.id ?? '-'}:${ctx.issuer.code}`;
    const chosenCardId = savedState.cardFor[chosenKey] ?? mine[0]?.walletCardId ?? '';
    const linkedProg = ctx.program;
    const progAcct = linkedProg ? savedState.loyaltyHousehold?.accounts.find((a) => a.memberId === member?.id && a.programCode === linkedProg.code) : undefined;
    const loyaltyCard = linkedProg
      ? `
      <div class="card">
        <div class="title">${esc(linkedProg.name)} <span class="badge">Rewards</span></div>
        <p class="muted small">${esc(accountNote(savedState.loyaltyHousehold, member, linkedProg))}</p>
        <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap;">
          <button id="cap-loyalty" type="button" class="primary">Capture Balance &amp; Cards</button>
          <button id="cap-override" type="button" class="secondary" hidden>Apply Live Reading</button>
          ${progAcct?.autoLogin && progAcct.accountId ? `<button id="fill-login" type="button" class="secondary">Fill Sign-In</button>` : ''}
        </div>
        <details id="cap-debug-box" class="small muted" style="margin-top:8px;" hidden>
          <summary>Capture debug details</summary>
          <pre id="cap-debug-pre" style="white-space:pre-wrap;font-size:11px;margin:4px 0 0;"></pre>
        </details>
      </div>`
      : '';
    const issuerCard = `
      <div class="card">
        <div class="title">${esc(ctx.issuer.name)} <span class="badge">${esc(ctx.issuer.category)}</span></div>
        ${mine.length ? `<label class="small muted">Active card<select id="bank-card">${mine.map((c) => `<option value="${esc(c.walletCardId)}"${c.walletCardId === chosenCardId ? ' selected' : ''}>${esc(c.name)}${c.lastFour ? ` …${esc(c.lastFour)}` : ''}</option>`).join('')}</select></label>` : `<p class="muted">No cards loaded for ${esc(ctx.issuer.name)}.</p>`}
        <p class="small muted" style="margin-top:6px;">${esc(ctx.issuer.termsNote)}</p>
        <div style="display:grid;gap:8px;margin-top:10px;">
          <button id="read-offers" type="button" class="${ctx.preferLoyalty ? 'secondary' : 'primary'}">Read Offers on This Page</button>
          <button id="enroll-offers" type="button" class="secondary">Enroll Approved Offers</button>
          <button id="read-credits" type="button" class="secondary">Read Benefit Credits</button>
        </div>
      </div>`;
    root.innerHTML = ctx.preferLoyalty ? `${loyaltyCard}${issuerCard}` : `${issuerCard}${loyaltyCard}`;
    root.querySelector('#cap-loyalty')?.addEventListener('click', () => { if (linkedProg) void runLoyaltyCapture(linkedProg.code, progAcct?.accountId); });
    root.querySelector('#cap-override')?.addEventListener('click', () => { if (linkedProg) void runLoyaltyCapture(linkedProg.code, progAcct?.accountId, true); });
    if (progAcct?.accountId) {
      root.querySelector('#fill-login')?.addEventListener('click', () => {
        void (async () => {
          if (!server || !savedState) return;
          const res = await autoFill(server, savedState.token, progAcct.accountId!, tab, {
            run: async (tabId, login, password) => {
              const [out] = await chromeApi().scripting.executeScript({ target: { tabId }, func: fillLoginForm as never, args: [login, password] });
              return out?.result as { filled: boolean; reason?: string } | undefined;
            },
          });
          say(res.message, res.ok ? 'ok' : 'error');
        })();
      });
    }
    root.querySelector('#bank-card')?.addEventListener('change', (e) => {
      const val = (e.target as HTMLSelectElement).value;
      if (!savedState) return;
      savedState.cardFor[chosenKey] = val;
      void chromeApi().storage.local.set({ cardFor: savedState.cardFor });
    });
    root.querySelector('#read-offers')?.addEventListener('click', () => void runReadBank(ctx.issuer, 'offers'));
    root.querySelector('#read-credits')?.addEventListener('click', () => void runReadBank(ctx.issuer, 'credits', chosenCardId));
    root.querySelector('#enroll-offers')?.addEventListener('click', () => void runEnrollOffers(ctx.issuer));
    return;
  }

  if (ctx.kind === 'program') {
    const p = ctx.program;
    const acct = savedState.loyaltyHousehold?.accounts.find((a) => a.memberId === member?.id && a.programCode === p.code);
    root.innerHTML = `
      <div class="card">
        <div class="title">${esc(p.name)}</div>
        <p class="muted small">${esc(accountNote(savedState.loyaltyHousehold, member, p))}</p>
        <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap;">
          <button id="cap-loyalty" type="button" class="primary">Capture Balance &amp; Cards</button>
          <button id="cap-override" type="button" class="secondary" hidden>Apply Live Reading</button>
          ${acct?.autoLogin && acct.accountId ? `<button id="fill-login" type="button" class="secondary">Fill Sign-In</button>` : ''}
        </div>
        <details id="cap-debug-box" class="small muted" style="margin-top:8px;" hidden>
          <summary>Capture debug details</summary>
          <pre id="cap-debug-pre" style="white-space:pre-wrap;font-size:11px;margin:4px 0 0;"></pre>
        </details>
      </div>
    `;
    root.querySelector('#cap-loyalty')?.addEventListener('click', () => void runLoyaltyCapture(p.code, acct?.accountId));
    root.querySelector('#cap-override')?.addEventListener('click', () => void runLoyaltyCapture(p.code, acct?.accountId, true));
    if (acct?.accountId) {
      root.querySelector('#fill-login')?.addEventListener('click', () => {
        void (async () => {
          if (!server || !savedState) return;
          const res = await autoFill(server, savedState.token, acct.accountId!, tab, {
            run: async (tabId, login, password) => {
              const [out] = await chromeApi().scripting.executeScript({ target: { tabId }, func: fillLoginForm as never, args: [login, password] });
              return out?.result as { filled: boolean; reason?: string } | undefined;
            },
          });
          say(res.message, res.ok ? 'ok' : 'error');
        })();
      });
    }
    return;
  }

  root.innerHTML = `<div class="card"><p>Open a merchant checkout (${MERCHANTS.length} tracked), bank issuer (${ISSUERS.length} supported), or loyalty program (${PROGRAMS.length} supported) in this tab.</p></div>`;
}

async function runReadBank(issuer: IssuerInfo, kind: 'offers' | 'credits', walletCardId?: string) {
  if (!tab?.id || !tab.url || !savedState || !server) return;
  const chk = checkPage(tab.url, [issuer]);
  if (!chk.ok) return say(chk.reason, 'error');
  const ok = await askAccess([...serverOrigins(savedState.servers), ...bankOrigins(issuer.domains)]);
  if (ok !== true) return say('Allow site access to read this bank page.', 'info');
  say(`Reading ${kind}…`);
  const read = await readBankPage(tab.id, issuer.domains);
  const text = trimText(read.text);
  const path = kind === 'credits' ? 'card-extension/benefits/snapshot' : 'offer-automation/extension/snapshot';
  const payload = kind === 'credits'
    ? { householdMemberId: member?.id, issuerCode: issuer.code, walletCardId, text, capturedAt: new Date().toISOString(), preview: false, ...(read.path ? { pagePath: read.path } : {}) }
    : { issuer: issuer.name, householdMemberId: member?.id, text, capturedAt: new Date().toISOString(), ...(read.path ? { pagePath: read.path } : {}) };
  const res = await postJson<{ accepted?: boolean; accountId?: string | null; reason?: string; found?: number; updated?: number }>(server, savedState.token, path, payload);
  if (res.ok && kind === 'offers' && res.body.accountId) {
    const key = `${member?.id ?? '-'}:${issuer.code}`;
    savedState.offerAccountFor[key] = res.body.accountId;
    void chromeApi().storage.local.set({ offerAccountFor: savedState.offerAccountFor });
  }
  const msg = res.ok ? (kind === 'offers' ? `${res.body.found ?? 0} offers captured.` : `${res.body.updated ?? 0} credits updated.`) : res.message;
  await logActivity({ memberId: member?.id ?? null, subjectCode: issuer.code, subjectName: issuer.name, kind, outcome: res.ok ? 'SAVED' : 'FAILED', message: msg });
  say(msg, res.ok ? 'ok' : 'error');
}

async function runEnrollOffers(issuer: IssuerInfo) {
  if (!tab?.id || !tab.url || !savedState || !server) return;
  const key = `${member?.id ?? '-'}:${issuer.code}`;
  const cachedAccountId = savedState.offerAccountFor[key];
  const qs = new URLSearchParams({ issuer: issuer.name });
  if (cachedAccountId) qs.set('accountId', cachedAccountId);
  if (member?.id) qs.set('householdMemberId', member.id);
  const approved = await getJson<{ accountId?: string | null; toAdd?: AddRequest[]; requests?: AddRequest[] }>(server, savedState.token, `offer-automation/extension/queue?${qs.toString()}`);
  if (!approved.ok) return say(approved.message, 'error');
  const resolvedAccountId = approved.body.accountId ?? cachedAccountId ?? undefined;
  if (resolvedAccountId) {
    savedState.offerAccountFor[key] = resolvedAccountId;
    void chromeApi().storage.local.set({ offerAccountFor: savedState.offerAccountFor });
  }
  const reqs = approved.body.toAdd ?? approved.body.requests ?? [];
  if (!reqs.length) return say('No approved offers waiting to enroll for this bank.', 'info');
  const results = await pressAdd(tab.id, reqs);
  await postJson(server, savedState.token, 'offer-automation/extension/enroll-results', {
    ...(resolvedAccountId ? { accountId: resolvedAccountId } : { issuer: issuer.name, ...(member?.id ? { householdMemberId: member.id } : {}) }),
    results,
  });
  const enrolled = results.filter((r) => r.outcome === 'SUCCESS').length;
  const msg = `Enrolled ${enrolled} of ${reqs.length} approved offers.`;
  await logActivity({ memberId: member?.id ?? null, subjectCode: issuer.code, subjectName: issuer.name, kind: 'offers', outcome: 'ENROLLED', message: msg });
  say(msg, 'ok');
}

async function runLoyaltyCapture(code: string, accountId?: string, confirmOverride = false) {
  if (!tab?.id || !tab.url || !savedState || !server) return;
  const p = PROGRAMS.find((x) => x.code === code);
  if (!p) return;
  const chk = checkCapture(tab.url, code, [p]);
  if (!chk.ok) return say(chk.reason, 'error');
  const ok = await askAccess(loyaltyCaptureOrigins(server, p));
  if (ok !== true) return say('Allow access to capture this loyalty page.', 'info');
  say(confirmOverride ? 'Applying live reading…' : 'Reading balance & cards…');
  const ext = await readLoyaltyExtraction(tab.id);
  const clientDiag = analyzeRewardsExtraction(ext, code);
  if (!confirmOverride && clientDiag.status !== 'NOT_REWARDS_PAGE') {
    say(`${clientDiag.summaryText} Sending…`);
  }
  const res = await sendLoyaltyCapture({
    server,
    token: savedState.token,
    program: p,
    text: ext.text,
    cards: ext.cards,
    reportedTotal: ext.reportedTotal,
    confirmOverride,
    member: member ? { ...memberFields(member), ...(accountId ? { accountId } : {}) } : null,
  });
  const dbgBox = document.getElementById('cap-debug-box') as HTMLDetailsElement | null;
  const dbgPre = document.getElementById('cap-debug-pre') as HTMLPreElement | null;
  if (dbgBox && dbgPre) {
    const serverDiag = res.diagnostics;
    const cardsList = serverDiag?.cardsDiscovered?.length ? serverDiag.cardsDiscovered : ext.cards.map((c) => ({ ...c, programCode: c.inferredProgramCode ?? code }));
    const lines = [
      `Cards discovered: ${cardsList.length}${cardsList.length ? ` (${cardsList.map((c) => `${c.cardName}${c.last4 ? ` ••${c.last4}` : ''}: ${c.balance.toLocaleString('en-US')}`).join('; ')})` : ''}`,
      `Reward programs discovered: ${(serverDiag?.programsDiscovered?.length ? serverDiag.programsDiscovered : clientDiag.programsDiscovered).join(', ') || 'none'}`,
      `Balances extracted: ${serverDiag?.balancesExtracted ?? clientDiag.cardsDiscovered}`,
      `Balances stored: ${serverDiag?.balancesStored ?? 0}`,
      `Validation results: ${serverDiag?.validationResults ?? clientDiag.status}`,
    ];
    dbgPre.textContent = lines.join('\n');
    dbgBox.hidden = false;
    if (!res.ok || clientDiag.status === 'SELECTOR_MISMATCH') dbgBox.open = true;
  }
  const overrideBtn = document.getElementById('cap-override') as HTMLButtonElement | null;
  if (overrideBtn) overrideBtn.hidden = !res.conflicts;
  if (res.mismatch) {
    say(`${res.message} Switch member in toolbar and recapture.`, 'info');
  } else if (res.review) {
    say(`${res.message} If cards are behind a switcher, switch to each card and click Capture again.`, 'info');
  } else {
    say(res.message, res.ok && !res.conflicts ? 'ok' : res.ok ? 'info' : 'error');
    if (res.ok && ext.hasCardSwitcher && res.verification?.status === 'PARTIAL') {
      say(`${res.message} Switch to remaining cards and click Capture again to complete verification.`, 'info');
    }
  }
}

function renderCardsView() {
  const root = $('view-cards');
  const cards = cardsOf(savedState?.cardsHousehold, member);
  const q = cardFilter.toLowerCase();
  const shown = cards.filter((c) => !q || c.name.toLowerCase().includes(q) || c.issuerName.toLowerCase().includes(q) || (c.lastFour ?? '').includes(q));
  root.innerHTML = `
    <div class="filters"><input id="card-q" type="search" value="${esc(cardFilter)}" placeholder="Search cards, banks, digits…" /></div>
    <ul class="list">
      ${shown.length ? shown.map((c) => `<li><div class="main"><div class="name">${esc(c.name)}${c.lastFour ? ` …${esc(c.lastFour)}` : ''}</div><div class="muted small">${esc(c.issuerName)} · ${c.credits.length} credits tracked</div></div></li>`).join('') : '<li class="muted">No cards match.</li>'}
    </ul>
  `;
  root.querySelector('#card-q')?.addEventListener('input', (e) => {
    cardFilter = (e.target as HTMLInputElement).value;
    renderCardsView();
  });
}

function renderLoyaltyView() {
  const root = $('view-loyalty');
  const accts = (savedState?.loyaltyHousehold?.accounts ?? []).filter((a) => a.memberId === member?.id);
  const q = loyaltyFilter.toLowerCase();
  const shown = accts.filter((a) => !q || (a.name ?? '').toLowerCase().includes(q) || (a.programCode ?? '').toLowerCase().includes(q));
  root.innerHTML = `
    <div class="filters"><input id="loy-q" type="search" value="${esc(loyaltyFilter)}" placeholder="Search loyalty programs…" /></div>
    <ul class="list">
      ${shown.length ? shown.map((a) => `<li><div class="main"><div class="name">${esc(a.name ?? a.programCode ?? 'Program')}</div><div class="muted small">${typeof a.balance === 'number' ? a.balance.toLocaleString('en-US') : 'No balance'} ${esc(a.unit ?? 'pts')}</div></div></li>`).join('') : '<li class="muted">No loyalty accounts match.</li>'}
    </ul>
  `;
  root.querySelector('#loy-q')?.addEventListener('input', (e) => {
    loyaltyFilter = (e.target as HTMLInputElement).value;
    renderLoyaltyView();
  });
}

function renderActivityView() {
  const root = $('view-activity');
  const entries = (savedState?.activity ?? []).filter((a: ActivityEntry) => !member || !a.memberId || a.memberId === member.id);
  root.innerHTML = `<ul class="list">${entries.length ? entries.slice(0, 30).map((e) => `<li><div class="main"><div class="name">${esc(e.subjectName)} <span class="badge">${esc(e.kind)}</span></div><div class="small">${esc(e.message)}</div><div class="muted small">${esc(ago(e.at))}</div></div></li>`).join('') : '<li class="muted">No activity yet.</li>'}</ul>`;
}

function renderSettingsView() {
  const root = $('view-settings');
  const s = savedState;
  root.innerHTML = `
    <div class="card" style="display:grid;gap:10px;">
      <label class="small">PointWise server URL(s), one per line<textarea id="s-urls" rows="2">${esc((s?.servers ?? []).join('\n'))}</textarea></label>
      <label class="small">Companion Token (pw_pat_…)<input id="s-token" type="password" value="${esc(s?.token ?? '')}" placeholder="pw_pat_..." /></label>
      <label class="check small"><input id="s-pill" type="checkbox"${s?.checkoutOverlay !== false ? ' checked' : ''} /> <span>Show floating Checkout Advisor pill on recognized shopping sites</span></label>
      <button id="s-save" type="button" class="primary">Save & Connect</button>
    </div>
  `;
  root.querySelector('#s-save')?.addEventListener('click', () => {
    void (async () => {
      const urls = cleanServers(($<HTMLTextAreaElement>('s-urls')).value.split(/\n/));
      const tok = ($<HTMLInputElement>('s-token')).value.trim();
      const overlay = ($<HTMLInputElement>('s-pill')).checked;
      if (!urls.length) return say('Enter at least one PointWise server URL.', 'error');
      if (!tokenLooksValid(tok)) return say('Token must start with pw_pat_.', 'error');
      await askAccess(serverOrigins(urls));
      await chromeApi().storage.local.set({ servers: urls, server: urls[0], token: tok, checkoutOverlay: overlay });
      savedState = await loadSaved();
      await connect(true);
    })();
  });
}

async function render() {
  if (view === 'site') await renderSiteView();
  else if (view === 'cards') renderCardsView();
  else if (view === 'loyalty') renderLoyaltyView();
  else if (view === 'activity') renderActivityView();
  else renderSettingsView();
}

(['site', 'cards', 'loyalty', 'activity', 'settings'] as View[]).forEach((v) => {
  $(`tab-${v}`).addEventListener('click', () => setView(v));
});
$('member').addEventListener('change', (e) => {
  const id = (e.target as HTMLSelectElement).value;
  const members = savedState?.cardsHousehold?.members ?? savedState?.loyaltyHousehold?.members ?? [];
  member = members.find((m) => m.id === id) ?? null;
  void chromeApi().storage.local.set({ memberId: member?.id ?? null });
  void render();
});
chromeApi().tabs.onActivated.addListener(() => {
  if (view === 'site') void renderSiteView();
});
chromeApi().tabs.onUpdated.addListener((_id, info) => {
  if (info.status === 'complete' && view === 'site') void renderSiteView();
});

void (async () => {
  savedState = await loadSaved();
  member = defaultMember(savedState.cardsHousehold ?? savedState.loyaltyHousehold, savedState.memberId);
  renderMembers();
  if (!savedState.servers.length || !tokenLooksValid(savedState.token)) {
    setView('settings');
  } else {
    await connect(false);
  }
})();
