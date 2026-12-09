/**
 * PointWise Companion Popup:
 * Context-aware 1-click view for the open tab:
 *  - Merchant site -> Best Card + Active Offer + Best Portal + Total Stack Value + Show Page Pill
 *  - Bank / Card site -> Matched cards & quick panel launch
 *  - Loyalty site -> Quick 1-click "Capture this page" (when permitted) or open panel
 */
import { activeServer, askAccess, chromeApi, currentTab, fetchCompanionAdvice, loadSaved, loyaltyCaptureOrigins, openCompanionPanel, readLoyaltyExtraction, sendLoyaltyCapture, type Tab } from './actions.js';
import { esc } from './cards-capture.js';
import { buildOverlaySpec, formatCents, injectCheckoutOverlayScript } from './checkout-advisor.js';
import { cardsOf, defaultMember, memberFields, memberLabel } from './household.js';
import { ISSUERS } from './issuers.generated.js';
import { analyzeRewardsExtraction, checkCapture } from './loyalty-capture.js';
import { MERCHANTS } from './merchants.generated.js';
import { PROGRAMS } from './programs.generated.js';
import { CARD_CAT_LABEL, detectSiteContext, PROGRAM_CATEGORY_LABEL } from './view-model.js';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const say = (text: string, kind: 'ok' | 'error' | 'info' = 'info') => {
  $('status').textContent = text;
  $('status').className = kind;
};

let tab: Tab | undefined;

async function load() {
  const s = await loadSaved();
  tab = await currentTab();
  const member = defaultMember(s.cardsHousehold ?? s.loyaltyHousehold, s.memberId);
  $('who').textContent = member ? `for ${memberLabel(member)}` : '';
  const card = $('card');

  if (!s.servers.length || !s.token) {
    card.innerHTML = `<p>Connect your PointWise server and Companion token in the panel Settings.</p><p class="muted small">${MERCHANTS.length} merchants · ${ISSUERS.length} banks · ${PROGRAMS.length} loyalty programs.</p>`;
    return;
  }

  const ctx = detectSiteContext(tab?.url, ISSUERS, PROGRAMS, MERCHANTS, s.links);
  if (ctx.kind === 'merchant') {
    card.innerHTML = `<div class="title">${esc(ctx.merchant.name)} <span class="badge">${esc(ctx.merchant.category)}</span></div><p class="muted small">Checking Best Card, Offers & Portal…</p>`;
    const server = await activeServer(s.servers);
    if (!server) {
      card.innerHTML = `<div class="title">${esc(ctx.merchant.name)}</div><p class="muted">Server offline. Open panel to verify your address.</p>`;
      return;
    }
    const r = await fetchCompanionAdvice(server, s.token, ctx.host, 10_000);
    if (!r.ok || !r.body.matched) {
      card.innerHTML = `<div class="title">${esc(ctx.merchant.name)}</div><p class="muted">${esc(r.ok ? 'No card recommendations available yet.' : r.message)}</p>`;
      return;
    }
    const a = r.body;
    const portalHref = a.bestPortal?.portalClickPath ? `${server}${a.bestPortal.portalClickPath}` : '';
    const planHref = a.plannerPath ? `${server}${a.plannerPath}` : `${server}/offers/plan`;
    card.innerHTML = `
      <div class="title">${esc(a.merchant?.name ?? ctx.merchant.name)} <span class="badge ok">${esc(formatCents(a.expectedStackCents))} stack</span></div>
      <div style="margin-top:8px;font-size:12px;">
        <div><strong>Best Card:</strong> ${esc(a.bestCard?.cardName ?? 'None')} ${a.bestCard?.rateLabel ? `<span class="muted">(${esc(a.bestCard.rateLabel)})</span>` : ''}</div>
        <div><strong>Active Offers:</strong> ${a.activeOffers?.length ? esc(`${a.activeOffers[0].title} (${a.activeOffers[0].cardName})`) : '<span class="muted">None active</span>'}</div>
        <div><strong>Portal:</strong> ${a.bestPortal ? esc(`${a.bestPortal.name} (${a.bestPortal.label})`) : '<span class="muted">None</span>'}</div>
      </div>
      <div style="display:flex;gap:6px;margin-top:10px;flex-wrap:wrap;">
        <button id="show-pill" type="button" class="secondary">Show Checkout Pill</button>
        ${portalHref ? `<a class="button secondary" href="${esc(portalHref)}" target="_blank" rel="noopener noreferrer">Activate Portal</a>` : ''}
        <a class="button primary" href="${esc(planHref)}" target="_blank" rel="noopener noreferrer">Full Plan</a>
      </div>
    `;
    $('show-pill').addEventListener('click', () => {
      void (async () => {
        if (!tab?.id || !tab.url) return;
        const origin = `${new URL(tab.url).origin}/*`;
        const ok = await askAccess([origin]);
        if (ok !== true) return say('Allow site access to show the Checkout Advisor overlay on this site.', 'info');
        const spec = buildOverlaySpec(a, server);
        if (spec) {
          await chromeApi().scripting.executeScript({ target: { tabId: tab.id }, func: injectCheckoutOverlayScript, args: [spec] });
          say('Checkout Advisor pill shown on page.', 'ok');
        }
      })();
    });
    return;
  }

  if (ctx.kind === 'issuer') {
    const mine = cardsOf(s.cardsHousehold, member, ctx.issuer.code);
    const linkedProg = ctx.program;
    card.innerHTML = `
      <div class="title">${esc(ctx.issuer.name)} <span class="badge">${esc(CARD_CAT_LABEL[ctx.issuer.category])}</span></div>
      ${mine.length ? `<ul class="list">${mine.slice(0, 4).map((c) => `<li><div class="main"><div class="name">${esc(c.name)}${c.lastFour ? ` …${esc(c.lastFour)}` : ''}</div></div></li>`).join('')}</ul>` : `<p class="muted">Open the Companion panel to capture offers, credits, or statements.</p>`}
      ${linkedProg ? `<button id="cap-prog" type="button" class="primary" style="margin-top:8px;">Capture ${esc(linkedProg.name)}</button>` : ''}
    `;
    if (linkedProg) {
      $('cap-prog').addEventListener('click', () => {
        void (async () => {
          if (!tab?.id || !tab.url) return;
          const chk = checkCapture(tab.url, linkedProg.code, [linkedProg]);
          if (!chk.ok) return say(chk.reason, 'error');
          const server = await activeServer(s.servers);
          if (!server) return say('Server unreachable.', 'error');
          if (!(await chromeApi().permissions.contains({ origins: loyaltyCaptureOrigins(server, linkedProg) }))) {
            await openCompanionPanel();
            window.close();
            return;
          }
          say('Reading balance & cards…');
          const ext = await readLoyaltyExtraction(tab.id);
          const diag = analyzeRewardsExtraction(ext, linkedProg.code);
          const res = await sendLoyaltyCapture({ server, token: s.token, program: linkedProg, text: ext.text, cards: ext.cards, reportedTotal: ext.reportedTotal, member: member ? memberFields(member) : null });
          say(res.ok ? res.message : res.diagnostics?.summary ?? (diag.status === 'SELECTOR_MISMATCH' ? diag.summaryText : res.message), res.ok ? 'ok' : 'error');
        })();
      });
    }
    return;
  }

  if (ctx.kind === 'program') {
    const p = ctx.program;
    card.innerHTML = `
      <div class="title">${esc(p.name)} <span class="badge">${esc(PROGRAM_CATEGORY_LABEL[p.category ?? 'OTHER'])}</span></div>
      <button id="capture" type="button" class="primary">Capture this page</button>
    `;
    $('capture').addEventListener('click', () => {
      void (async () => {
        if (!tab?.id || !tab.url) return;
        const chk = checkCapture(tab.url, p.code, [p]);
        if (!chk.ok) return say(chk.reason, 'error');
        const server = await activeServer(s.servers);
        if (!server) return say('Server unreachable.', 'error');
        if (!(await chromeApi().permissions.contains({ origins: loyaltyCaptureOrigins(server, p) }))) {
          await openCompanionPanel();
          window.close();
          return;
        }
        say('Reading balance & cards…');
        const ext = await readLoyaltyExtraction(tab.id);
        const diag = analyzeRewardsExtraction(ext, p.code);
        const res = await sendLoyaltyCapture({ server, token: s.token, program: p, text: ext.text, cards: ext.cards, reportedTotal: ext.reportedTotal, member: member ? memberFields(member) : null });
        say(res.ok ? res.message : res.diagnostics?.summary ?? (diag.status === 'SELECTOR_MISMATCH' ? diag.summaryText : res.message), res.ok ? 'ok' : 'error');
      })();
    });
    return;
  }

  card.innerHTML = `<p>Open a merchant checkout, bank portal, or loyalty page to use PointWise Companion.</p><p class="muted small">${MERCHANTS.length} merchants · ${ISSUERS.length} banks · ${PROGRAMS.length} programs.</p>`;
}

$('open-panel').addEventListener('click', () => {
  void openCompanionPanel().then((ok) => {
    if (ok) window.close();
    else say('Open Companion from your browser toolbar menu.', 'error');
  });
});

void load().catch(() => say('Open the Companion panel for full tools.', 'error'));
