/**
 * The popup: a quick card for the open tab (its bank and the member's cards there) and the button to the side panel,
 * where everything happens (panel.ts). Chrome closes a popup when it shows a permission prompt or a file picker, so
 * the popup itself reads and sends nothing.
 */
import { CATEGORY_LABEL, esc } from './capture.js';
import { chromeApi, currentTab, loadSaved } from './actions.js';
import { cardsOf, memberLabel, pickMember } from './household.js';
import { ISSUERS } from './issuers.generated.js';
import { detectIssuer, statusBadge } from './view-model.js';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

async function load() {
  const s = await loadSaved();
  const tab = await currentTab();
  const member = pickMember(s.household?.members, s.memberId);
  $('who').textContent = member ? `for ${memberLabel(member)}` : '';
  const card = $('card');
  if (!s.servers.length || !s.token) {
    card.innerHTML = '<p>Set up your PointWise address and token in the panel first.</p>';
    return;
  }
  const m = detectIssuer(tab?.url, ISSUERS);
  if (m.kind !== 'issuer') {
    card.innerHTML = `<p>${m.kind === 'unknown' ? `${esc(m.host)} is not a bank PointWise knows.` : 'Open your bank’s website in this tab.'}</p><p class="muted small">${ISSUERS.length} banks recognised. In the panel you can also drop a statement file from any bank.</p>`;
    return;
  }
  const mine = cardsOf(s.household, member, m.issuer.code);
  const now = new Date();
  card.innerHTML = `<div class="title">${esc(m.issuer.name)} <span class="badge">${esc(CATEGORY_LABEL[m.issuer.category])}</span></div>
    ${mine.length ? `<ul class="list">${mine.map((c) => { const b = statusBadge(c, now); return `<li><div class="main"><div class="name">${esc(c.name)}${c.lastFour ? ` <span class="nw">…${esc(c.lastFour)}</span>` : ''}</div></div><span class="badge ${b.kind}">${esc(b.label)}</span></li>`; }).join('')}</ul>` : `<p class="muted">${member ? `${esc(member.name)} has no ${esc(m.issuer.name)} card in PointWise.` : 'Load your household in the panel.'}</p>`}
    <p class="muted small">Statements, benefit credits${m.issuer.offersUrl ? ' and offers' : ''} are in the panel.</p>`;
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
  $('status').textContent = 'Open the panel from the PointWise icon’s right-click menu, or update Chrome.';
  $('status').className = 'error';
}

$('open-panel').addEventListener('click', () => void openPanel());
void load().catch(() => {
  $('status').textContent = 'Something went wrong. Open the panel instead.';
  $('status').className = 'error';
});
