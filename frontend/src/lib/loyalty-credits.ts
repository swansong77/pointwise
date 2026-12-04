/** Program credits on the Loyalty page: what GET /loyalty/program-credits returns, and how a credit is described. */
import { money, shortDate } from '@/lib/format';
import type { Band } from '@/lib/loyalty-tracker';

export type CreditStatus = 'AVAILABLE' | 'RESERVED' | 'USED' | 'EXPIRED' | 'CANCELLED';

export interface CreditItem {
  id: string;
  memberId: string;
  member: string;
  type: string;
  source: string | null;
  balanceCents: number;
  annualCents: number | null;
  resets: string | null;
  notes: string | null;
  expiresAt: string | null;
  daysLeft: number | null;
  band: Band;
  status: CreditStatus;
  live: boolean;
  expiringSoon: boolean;
}

export interface ProgramCredits {
  key: string;
  program: string;
  programCode: string | null;
  pointsValueCents: number;
  accounts: number;
  creditsCents: number;
  expiringSoonCents: number;
  credits: CreditItem[];
}

export interface ProgramCreditsView {
  programs: ProgramCredits[];
  totals: { pointsValueCents: number; creditsCents: number; combinedCents: number; expiringSoonCents: number; liveCredits: number };
  byMember: Array<{ memberId: string; member: string; pointsValueCents: number; creditsCents: number }>;
}

export const CREDIT_STATUS_LABEL: Record<CreditStatus, string> = { AVAILABLE: 'Available', RESERVED: 'Reserved', USED: 'Used', EXPIRED: 'Expired', CANCELLED: 'Cancelled' };

/** "$50.00 available · $100.00 a year · Calendar year": the balance first, then the yearly value and reset rule. */
export function creditAmountLine(c: Pick<CreditItem, 'balanceCents' | 'annualCents' | 'resets' | 'live'>): string {
  return [`${money(c.balanceCents)}${c.live ? ' available' : ''}`, c.annualCents != null && `${money(c.annualCents)} a year`, c.resets].filter(Boolean).join(' · ');
}

/** "Expires Mar 1, 2027 (in 12 days)", "No expiry date", "Expired Jan 2, 2026". */
export function creditExpiryLine(c: Pick<CreditItem, 'expiresAt' | 'daysLeft' | 'status'>): string {
  if (!c.expiresAt) return 'No expiry date';
  const when = shortDate(c.expiresAt);
  if (c.status === 'EXPIRED' || (c.daysLeft != null && c.daysLeft < 0)) return `Expired ${when}`;
  if (c.daysLeft == null) return `Expires ${when}`;
  return `Expires ${when} (${c.daysLeft === 0 ? 'today' : c.daysLeft === 1 ? 'tomorrow' : `in ${c.daysLeft} days`})`;
}

/** "$25.50" / "25.5" / "" → cents (null when blank, NaN-safe). */
export function dollarsToCents(v: string): number | null {
  const t = v.replace(/[$,\s]/g, '');
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
}
