/**
 * Pure shopping intelligence helpers for PointWise Companion.
 * Matches the current tab against known shopping domains locally before querying the member's PointWise server,
 * and injects a CSP-safe closed Shadow DOM pill on opt-in merchant checkouts showing Best Card + Offer + Portal.
 */
import { hostMatches } from './common/net.js';

export interface MerchantHost {
  slug: string;
  name: string;
  category: string;
  hosts: string[];
}

export interface CompanionBestCard {
  walletCardId: string;
  cardName: string;
  centsPerDollar: number;
  rateLabel: string;
  reason: string;
  isPinned: boolean;
  estimatedEarnCents: number;
}

export interface CompanionOffer {
  id: string;
  title: string;
  cardName: string;
  valueCents: number;
  endsAt: string | null;
  activated: boolean;
}

export interface CompanionPortal {
  site: string;
  name: string;
  label: string;
  expectedCents: number;
  portalClickPath: string | null;
  boostShareBps: number;
}

export interface CompanionAdvice {
  matched: boolean;
  merchant: { id?: string; slug: string; name: string; hosts: string[] } | null;
  amountCents?: number;
  bestCard?: CompanionBestCard | null;
  activeOffers?: CompanionOffer[];
  bestPortal?: CompanionPortal | null;
  expectedStackCents?: number;
  plannerPath?: string;
}

export function normalizeHost(raw: string): string {
  return raw.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0].split(':')[0].replace(/^www\./, '');
}

/** Local-first merchant lookup so non-merchant browsing never touches the PointWise API. */
export function findMerchantForHost(urlOrHost: string | undefined, merchants: MerchantHost[]): MerchantHost | null {
  if (!urlOrHost) return null;
  let host: string;
  if (/^https?:\/\//i.test(urlOrHost)) {
    try {
      const u = new URL(urlOrHost);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
      host = u.hostname;
    } catch {
      return null;
    }
  } else {
    host = normalizeHost(urlOrHost);
  }
  if (!host) return null;
  let best: { m: MerchantHost; len: number } | null = null;
  for (const m of merchants) {
    for (const h of m.hosts) {
      if (hostMatches(host, [h]) && (!best || h.length > best.len)) {
        best = { m, len: h.length };
      }
    }
  }
  return best?.m ?? null;
}

export function formatCents(cents: number | undefined): string {
  const n = typeof cents === 'number' && Number.isFinite(cents) ? cents : 0;
  return `$${(n / 100).toFixed(2)}`;
}

export function companionTooltip(advice: CompanionAdvice): string {
  if (!advice.matched || !advice.merchant) return 'PointWise Companion';
  const parts = [`PointWise · ${advice.merchant.name}`];
  if (advice.bestCard) parts.push(`Best card: ${advice.bestCard.cardName} (${advice.bestCard.rateLabel})`);
  if (advice.bestPortal) parts.push(`Portal: ${advice.bestPortal.name} (${advice.bestPortal.label})`);
  if (advice.activeOffers?.length) parts.push(`${advice.activeOffers.length} offer(s)`);
  return parts.join(' — ');
}

export interface OverlaySpec {
  merchantName: string;
  stackValue: string;
  cardName: string;
  cardRate: string;
  cardReason: string;
  offerSummary: string;
  portalSummary: string;
  plannerUrl: string;
}

export function buildOverlaySpec(advice: CompanionAdvice, server: string): OverlaySpec | null {
  if (!advice.matched || !advice.merchant) return null;
  const topOffer = advice.activeOffers?.[0];
  return {
    merchantName: advice.merchant.name,
    stackValue: formatCents(advice.expectedStackCents),
    cardName: advice.bestCard?.cardName ?? 'No card matched',
    cardRate: advice.bestCard?.rateLabel ?? '',
    cardReason: advice.bestCard?.reason ?? '',
    offerSummary: topOffer ? `${topOffer.title} (${topOffer.cardName})` : 'No active merchant offer',
    portalSummary: advice.bestPortal ? `${advice.bestPortal.name}: ${advice.bestPortal.label}` : 'No portal recommendation',
    plannerUrl: advice.plannerPath ? `${server.replace(/\/$/, '')}${advice.plannerPath}` : `${server.replace(/\/$/, '')}/offers/plan`,
  };
}

/**
 * Self-contained page-side Shadow DOMCheckout Advisor pill.
 * Uses textContent everywhere (zero innerHTML interpolation) so it is safe under strict site CSPs.
 */
export function injectCheckoutOverlayScript(spec: OverlaySpec): void {
  const HOST_ID = 'pw-companion-checkout-root';
  document.getElementById(HOST_ID)?.remove();

  const host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText = 'position:fixed;bottom:18px;right:18px;z-index:2147483647;font-family:system-ui,-apple-system,sans-serif;';
  const shadow = host.attachShadow({ mode: 'closed' });

  const style = document.createElement('style');
  style.textContent = [
    '.pill{display:flex;align-items:center;gap:8px;background:#0f172a;color:#fff;border:1px solid #334155;border-radius:999px;padding:8px 14px;cursor:pointer;box-shadow:0 10px 25px rgba(15,23,42,.28);font-size:13px;font-weight:600}',
    '.pill:hover{background:#1e293b}',
    '.badge{background:#16a34a;color:#fff;border-radius:999px;padding:2px 8px;font-size:11px;font-weight:700}',
    '.card{width:300px;background:#fff;color:#0f172a;border:1px solid #cbd5e1;border-radius:12px;box-shadow:0 16px 36px rgba(15,23,42,.24);padding:12px;font-size:12px;line-height:1.45}',
    '.head{display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;padding-bottom:6px;border-bottom:1px solid #e2e8f0}',
    '.title{font-weight:700;font-size:13px;color:#0f172a}',
    '.close{background:none;border:0;color:#64748b;cursor:pointer;font-size:16px;padding:0 4px}',
    '.row{margin:6px 0}',
    '.lbl{font-size:10px;text-transform:uppercase;letter-spacing:.04em;color:#64748b;font-weight:700}',
    '.val{font-size:12px;color:#0f172a;font-weight:600}',
    '.sub{font-size:11px;color:#475569}',
    '.actions{display:flex;gap:8px;margin-top:10px}',
    '.btn{display:inline-block;background:#2563eb;color:#fff;text-decoration:none;border-radius:6px;padding:6px 10px;font-size:11px;font-weight:600}',
    '.btn:hover{background:#1d4ed8}',
  ].join('\n');
  shadow.appendChild(style);

  const pill = document.createElement('button');
  pill.type = 'button';
  pill.className = 'pill';
  const pillLabel = document.createElement('span');
  pillLabel.textContent = `PointWise · ${spec.cardName}`;
  const pillVal = document.createElement('span');
  pillVal.className = 'badge';
  pillVal.textContent = `${spec.stackValue} stack`;
  pill.append(pillLabel, pillVal);

  const panel = document.createElement('div');
  panel.className = 'card';
  panel.hidden = true;

  const head = document.createElement('div');
  head.className = 'head';
  const title = document.createElement('span');
  title.className = 'title';
  title.textContent = `${spec.merchantName} · ${spec.stackValue} est.`;
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'close';
  close.textContent = '×';
  close.title = 'Dismiss';
  head.append(title, close);
  panel.appendChild(head);

  const addRow = (label: string, value: string, sub?: string) => {
    const r = document.createElement('div');
    r.className = 'row';
    const l = document.createElement('div');
    l.className = 'lbl';
    l.textContent = label;
    const v = document.createElement('div');
    v.className = 'val';
    v.textContent = value;
    r.append(l, v);
    if (sub) {
      const s = document.createElement('div');
      s.className = 'sub';
      s.textContent = sub;
      r.appendChild(s);
    }
    panel.appendChild(r);
  };

  addRow('Best Card', `${spec.cardName}${spec.cardRate ? ` (${spec.cardRate})` : ''}`, spec.cardReason);
  addRow('Merchant Offer', spec.offerSummary);
  addRow('Cashback Portal', spec.portalSummary);

  const actions = document.createElement('div');
  actions.className = 'actions';
  const link = document.createElement('a');
  link.className = 'btn';
  link.href = spec.plannerUrl;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = 'Open Stack Planner';
  actions.appendChild(link);
  panel.appendChild(actions);

  pill.addEventListener('click', () => {
    pill.hidden = true;
    panel.hidden = false;
  });
  close.addEventListener('click', () => host.remove());

  shadow.append(pill, panel);
  document.documentElement.appendChild(host);
}
