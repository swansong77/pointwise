/**
 * Pure formatting and context-detection helpers for PointWise Companion UI.
 */
import { CATEGORY_LABEL as CARD_CAT_LABEL, issuerForHost, type IssuerInfo } from './cards-capture.js';
import { findMerchantForHost, type MerchantHost } from './checkout-advisor.js';
import { hostMatches, programForHost, type Category as ProgramCategory, type ProgramInfo } from './loyalty-capture.js';
import type { SiteLink } from './actions.js';

export const PROGRAM_CATEGORY_LABEL: Record<ProgramCategory, string> = {
  AIRLINE: 'Airlines',
  HOTEL: 'Hotels',
  BANK: 'Bank rewards',
  OTHER: 'Other',
};

export { CARD_CAT_LABEL };

export type TabContext =
  | { kind: 'none' }
  | { kind: 'issuer'; issuer: IssuerInfo; host: string; program?: ProgramInfo; preferLoyalty?: boolean }
  | { kind: 'program'; program: ProgramInfo; host: string; linked?: SiteLink }
  | { kind: 'merchant'; merchant: MerchantHost; host: string }
  | { kind: 'unknown'; host: string };

const REWARDS_PORTAL_RE = /ultimatereward|thankyou|membershiprewards|rewards|points|redemption/i;

export function detectSiteContext(
  tabUrl: string | undefined,
  issuers: IssuerInfo[],
  programs: ProgramInfo[],
  merchants: MerchantHost[],
  links: SiteLink[] = [],
): TabContext {
  if (!tabUrl) return { kind: 'none' };
  let u: URL;
  try {
    u = new URL(tabUrl);
  } catch {
    return { kind: 'none' };
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { kind: 'none' };
  const host = u.hostname.toLowerCase();

  const program = u.protocol === 'https:' ? programForHost(host, programs) : null;
  const issuer = u.protocol === 'https:' ? issuerForHost(host, issuers) : null;
  if (issuer) {
    const preferLoyalty = Boolean(program && (REWARDS_PORTAL_RE.test(host) || REWARDS_PORTAL_RE.test(u.pathname)));
    return { kind: 'issuer', issuer, host, ...(program ? { program } : {}), ...(preferLoyalty ? { preferLoyalty: true } : {}) };
  }

  if (program) return { kind: 'program', program, host };

  const merchant = findMerchantForHost(host, merchants);
  if (merchant) return { kind: 'merchant', merchant, host };

  const linked = links.find((l) => hostMatches(host, [l.host]));
  if (linked) {
    return {
      kind: 'program',
      program: { code: linked.accountId, name: linked.label, domains: [linked.host], tuned: false },
      host,
      linked,
    };
  }
  return u.protocol === 'https:' ? { kind: 'unknown', host } : { kind: 'none' };
}

export function ago(iso: string | null | undefined, now = new Date()): string {
  if (!iso) return 'never';
  const ms = now.getTime() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return 'just now';
  const m = Math.floor(ms / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

export function money(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}
