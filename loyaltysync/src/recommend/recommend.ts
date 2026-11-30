/**
 * Recommendations from warehouse data. Pure and deterministic; any model rewording would see only these results,
 * never accounts or credentials. PointWise has its own richer planner; this serves every tenant.
 */
import { estimateValueCents, providerInfo } from '../core/providers';

export interface AccountView {
  memberId: string;
  memberName: string;
  provider: string;
  balance: number;
  expiresAt: Date | null;
  statusLevel: string | null;
  statusThrough: Date | null;
}

export interface CertificateView {
  memberId: string;
  memberName: string;
  provider: string;
  category: string;
  name: string;
  expiresAt: Date | null;
  valueCents: number | null;
  used: boolean;
}

export interface Recommendation {
  kind: 'PREVENT_EXPIRY' | 'USE_CERTIFICATE' | 'TRANSFER' | 'STATUS_REQUAL' | 'FAMILY_POOL';
  priority: number;
  memberId: string | null;
  provider: string;
  title: string;
  valueCents: number;
  dueAt: Date | null;
}

/** Bank currency → partner programs it transfers to at 1:1 (planning data; ratios vary by partner). */
export const TRANSFER_PARTNERS: Record<string, string[]> = {
  CHASE_UR: ['UA_MILEAGEPLUS', 'WN_RAPIDREWARDS', 'WOH_HYATT', 'MAR_BONVOY', 'IHG_ONE'],
  AMEX_MR: ['DL_SKYMILES', 'HH_HONORS', 'MAR_BONVOY'],
  CITI_TYP: ['AA_AADVANTAGE'],
  C1_MILES: ['WOH_HYATT'],
  BILT_POINTS: ['AA_AADVANTAGE', 'UA_MILEAGEPLUS', 'WOH_HYATT', 'IHG_ONE', 'MAR_BONVOY', 'HH_HONORS'],
};

const daysTo = (d: Date | null, now: Date) => (d ? Math.ceil((d.getTime() - now.getTime()) / 86_400_000) : null);
const urgency = (days: number | null) => (days === null ? 0 : days <= 7 ? 50 : days <= 30 ? 40 : days <= 60 ? 30 : days <= 90 ? 20 : 0);
const valueWeight = (cents: number) => Math.min(40, Math.round(Math.log10(Math.max(1, cents)) * 10));

export function recommend(accounts: AccountView[], certs: CertificateView[], now: Date): Recommendation[] {
  const out: Recommendation[] = [];
  for (const a of accounts) {
    const d = daysTo(a.expiresAt, now);
    if (d !== null && d >= 0 && d <= 90 && a.balance > 0) {
      const value = estimateValueCents(a.provider, a.balance);
      out.push({ kind: 'PREVENT_EXPIRY', priority: urgency(d) + valueWeight(value), memberId: a.memberId, provider: a.provider, title: `${a.memberName}: any earn or redeem keeps ${a.balance.toLocaleString('en-US')} ${providerInfo(a.provider).name} points from expiring in ${d} days`, valueCents: value, dueAt: a.expiresAt });
    }
    const s = daysTo(a.statusThrough, now);
    if (a.statusLevel && s !== null && s >= 0 && s <= 60) out.push({ kind: 'STATUS_REQUAL', priority: urgency(s) + 10, memberId: a.memberId, provider: a.provider, title: `${a.memberName}: ${providerInfo(a.provider).name} ${a.statusLevel} ends in ${s} days — check qualification progress`, valueCents: 0, dueAt: a.statusThrough });
  }
  for (const c of certs) {
    if (c.used) continue;
    const d = daysTo(c.expiresAt, now);
    if (d === null || d < 0 || d > 120) continue;
    const value = c.valueCents ?? 0;
    out.push({ kind: 'USE_CERTIFICATE', priority: urgency(d) + valueWeight(value) + 5, memberId: c.memberId, provider: c.provider, title: `${c.memberName}: plan a use for "${c.name}" before it expires in ${d} days`, valueCents: value, dueAt: c.expiresAt });
  }
  // transfer: a partner balance about to expire can be kept alive by a small transfer from a bank currency in the same household
  const byProvider = new Map<string, AccountView[]>();
  for (const a of accounts) byProvider.set(a.provider, [...(byProvider.get(a.provider) ?? []), a]);
  for (const [bank, partners] of Object.entries(TRANSFER_PARTNERS)) {
    const banks = (byProvider.get(bank) ?? []).filter((b) => b.balance >= 1000);
    if (!banks.length) continue;
    for (const p of partners)
      for (const a of byProvider.get(p) ?? []) {
        const d = daysTo(a.expiresAt, now);
        if (d === null || d < 0 || d > 60) continue;
        const from = banks.find((b) => b.memberId === a.memberId) ?? banks[0];
        out.push({ kind: 'TRANSFER', priority: urgency(d) + 15, memberId: a.memberId, provider: p, title: `Transfer 1,000 ${providerInfo(bank).name} points${from.memberId === a.memberId ? '' : ` (${from.memberName})`} to ${providerInfo(p).name} to reset its expiry`, valueCents: estimateValueCents(p, a.balance), dueAt: a.expiresAt });
      }
  }
  // family pooling: two or more members with small balances in the same program
  for (const [provider, list] of byProvider) {
    const small = list.filter((a) => a.balance > 0 && a.balance < 10_000);
    if (small.length >= 2) {
      const total = small.reduce((s, a) => s + a.balance, 0);
      out.push({ kind: 'FAMILY_POOL', priority: 10, memberId: null, provider, title: `${small.length} members hold ${total.toLocaleString('en-US')} ${providerInfo(provider).name} points between them — pool them if the program allows it`, valueCents: estimateValueCents(provider, total), dueAt: null });
    }
  }
  return out.sort((a, b) => b.priority - a.priority || b.valueCents - a.valueCents);
}
