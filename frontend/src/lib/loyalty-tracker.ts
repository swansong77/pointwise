/** Types and helpers for the Loyalty Membership Tracker: summary, expiration dashboard, cash back, import, redemption plan, value created. */

import { money } from './format';

export type Band = 'EXPIRED' | 'RED' | 'ORANGE' | 'YELLOW' | 'GREEN';
export type Bucket = 'D30' | 'D60' | 'D90' | 'D180' | 'LATER' | 'PAST';

export interface ExpiryItem {
  type: 'POINTS' | 'CERTIFICATE' | 'TRAVEL_CREDIT' | 'STATUS' | 'CASHBACK';
  category: string | null;
  label: string;
  program: string;
  owner: string;
  balance: number | null;
  unit: string | null;
  date: string;
  daysLeft: number;
  valueCents: number;
  band: Band;
  bucket: Bucket;
  refId: string;
  priority: { score: number; level: 'HIGH' | 'MEDIUM' | 'LOW' };
  suggestion: string;
}

export interface ExpiryDashboard {
  generatedAt: string;
  certificates: Record<'D30' | 'D60' | 'D90' | 'D180', ExpiryItem[]>;
  points: ExpiryItem[];
  statuses: ExpiryItem[];
  cashback: ExpiryItem[];
  all: ExpiryItem[];
  totals: Record<Bucket, { count: number; valueCents: number }>;
  atRiskCents: number;
}

export interface ProgramTotal {
  program: string;
  code: string | null;
  kind: string;
  unit: string;
  points: number;
  valueCents: number;
  members: Array<{ member: string; points: number; valueCents: number }>;
}

export interface LoyaltySummary {
  bank: ProgramTotal[];
  airlines: ProgramTotal[];
  hotels: ProgramTotal[];
  other: ProgramTotal[];
  /** count is by quantity; estimatedCents is the part of valueCents that is an estimate; unvaluedCount have no value yet (older servers send none) */
  certificates: { count: number; valueCents: number; estimatedCents?: number; unvaluedCount?: number; byCategory: Array<{ category: string; count: number; valueCents: number }> };
  /** live program credits (cash held with a program), apart from certificates; older servers send none */
  credits?: { count: number; valueCents: number; byProgram: Array<{ program: string; count: number; valueCents: number }> };
  cashback: { balanceCents: number; pendingCents: number; sites: Array<{ site: string; member: string; balanceCents: number; pendingCents: number }> };
  byMember: Array<{ member: string; pointsValueCents: number; certificatesValueCents: number; certificatesCount?: number; certificatesUnvalued?: number; creditsCents?: number; cashbackCents: number; totalCents: number }>;
  totals: { bankCents: number; airlinesCents: number; hotelsCents: number; otherCents: number; certificatesCents: number; creditsCents?: number; cashbackCents: number; totalCents: number };
}

/** "$540 · 9 certificates, 4 with no value yet": a certificate count with how many have no dollar value yet. */
export function certificateCountLine(count: number, unvalued = 0): string {
  if (!count) return 'none';
  const n = `${count} certificate${count === 1 ? '' : 's'}`;
  return unvalued ? `${n}, ${unvalued === count ? (count === 1 ? 'no value yet' : 'none valued yet') : `${unvalued} with no value yet`}` : n;
}

/** "$1,535.00 estimated · 2 with no value yet" for one category (Certificates hub); "none" when there are none. */
export function categoryNote(t: { count: number; valueCents: number; estimatedCents: number; unvaluedCount: number } | undefined): string {
  if (!t?.count) return 'none';
  if (t.unvaluedCount === t.count) return 'no value yet';
  const fx = (c: number) => money(c, { fixed: true });
  const est = !t.estimatedCents ? '' : t.estimatedCents === t.valueCents ? ' estimated' : ` (${fx(t.estimatedCents)} estimated)`;
  return `${fx(t.valueCents)}${est}${t.unvaluedCount ? ` · ${t.unvaluedCount} with no value yet` : ''}`;
}

export interface CashbackRow {
  id: string;
  memberId: string;
  member: string;
  siteCode: string;
  site: string;
  kind: string;
  balanceCents: number;
  pendingCents: number;
  lifetimeCents: number;
  expiresAt: string | null;
  balanceUpdatedAt: string | null;
  source: string;
}

export interface PlanStep {
  kind: 'CERTIFICATE' | 'HOTEL_POINTS' | 'AIRLINE_MILES' | 'TRANSFER' | 'TRAVEL_CREDIT' | 'CASHBACK' | 'CASH';
  text: string;
  member: string | null;
  points: number | null;
  nights: number | null;
  valueCents: number;
  urgent: boolean;
  refId: string | null;
}

export interface RedemptionPlan {
  destination: string;
  region: string;
  nights: number;
  travelers: number;
  steps: PlanStep[];
  uncovered: { nights: number; flights: boolean };
  totalValueCents: number;
  assumptions: string[];
}

export interface ValueTotals {
  totalCents: number;
  byComponent: Array<{ component: string; label: string; cents: number }>;
}

export interface ValueCreated {
  asOf: string;
  lifetime: ValueTotals;
  annual: ValueTotals;
  monthly: ValueTotals;
  byMonth: Array<{ month: string; cents: number }>;
  household: ValueTotals;
  perMember: Array<{ member: string; totalCents: number; byComponent: ValueTotals['byComponent'] }>;
  top: Array<{ component: string; label: string; member: string | null; date: string; cents: number }>;
  notes: string[];
}

export type ImportKind = 'LOYALTY' | 'MEMBERSHIP' | 'CERTIFICATE' | 'CREDIT' | 'STATUS' | 'CASHBACK';
type Counts = { NEW: number; UPDATE: number; DUPLICATE: number; ERROR: number; SKIPPED: number };

export interface LoyaltyImportJob {
  id: string;
  source: string;
  status: 'PREVIEW' | 'COMMITTED' | 'FAILED' | 'DISCARDED';
  fileName: string | null;
  createdAt: string;
  summary: {
    kind: 'LOYALTY';
    owners: string[];
    newMembers: string[];
    sheetsRead: Array<{ name: string; kind: string; rows: number }>;
    programs: Counts;
    /** older previews (before memberships were their own rows) have none */
    memberships?: Counts;
    certificates: Counts;
    /** older previews (before the Credits tab) have none */
    credits?: Counts;
    statuses: Counts;
    cashback: Counts;
    result?: LoyaltyImportResult;
  };
  errors: Array<{ sheet: string; row: number; message: string; severity: 'ERROR' | 'WARNING' }>;
  rows: Array<{ id: string; kind: ImportKind; rowNumber: number; result: 'NEW' | 'UPDATE' | 'DUPLICATE' | 'SKIPPED' | 'ERROR'; message: string | null; data: { parsed: Record<string, unknown> } }>;
}

export interface LoyaltyImportResult {
  accountsCreated: number;
  accountsUpdated: number;
  membershipsCreated?: number;
  membershipsUpdated?: number;
  /** memberships an earlier import had put on Loyalty programs as 0-point accounts, moved to Memberships */
  accountsMovedToMemberships?: number;
  certificatesCreated: number;
  creditsCreated?: number;
  creditsUpdated?: number;
  statusesCreated: number;
  statusesUpdated: number;
  cashbackUpdated: number;
  /** rows from the Trips tab */
  tripsCreated?: number;
  membersCreated: number;
  failed: Array<{ kind: string; row: number; message: string }>;
}

export const IMPORT_KIND_LABEL: Record<ImportKind, string> = { LOYALTY: 'Programs', MEMBERSHIP: 'Memberships', CERTIFICATE: 'Certificates', CREDIT: 'Credits', STATUS: 'Elite status', CASHBACK: 'Cash back' };
/** The workbook tab each kind of row comes from (row numbers are that tab's rows). */
export const IMPORT_KIND_SHEET: Record<ImportKind, string> = { LOYALTY: 'Loyalty_Programs', MEMBERSHIP: 'Loyalty_Programs', CERTIFICATE: 'Certificates', CREDIT: 'Credits', STATUS: 'Elite Status', CASHBACK: 'Cashback' };

/** What a preview row is about: the program or certificate, and for credits the credit's type. */
export function importRowTitle(kind: ImportKind, parsed: Record<string, unknown>): string {
  const s = (k: string) => (typeof parsed[k] === 'string' ? (parsed[k] as string) : '');
  if (kind === 'CREDIT') return [s('program'), s('creditType')].filter(Boolean).join(' · ');
  return s('programName') || s('name') || s('program') || s('merchant');
}

/** Colour classes for each band; the text colours meet contrast on their backgrounds. */
export const BAND_CLASS: Record<Band, string> = {
  EXPIRED: 'bg-slate-200 text-slate-800',
  RED: 'bg-red-100 text-red-900',
  ORANGE: 'bg-orange-100 text-orange-900',
  YELLOW: 'bg-yellow-100 text-yellow-900',
  GREEN: 'bg-green-100 text-green-900',
};
export const BAND_LABEL: Record<Band, string> = { EXPIRED: 'Expired', RED: 'Under 30 days', ORANGE: '30–90 days', YELLOW: '90–180 days', GREEN: 'Healthy' };
export const BUCKET_LABEL: Record<'D30' | 'D60' | 'D90' | 'D180', string> = { D30: 'Within 30 days', D60: '31–60 days', D90: '61–90 days', D180: '91–180 days' };
export const TYPE_LABEL: Record<ExpiryItem['type'], string> = { POINTS: 'Points', CERTIFICATE: 'Certificate', TRAVEL_CREDIT: 'Travel credit', STATUS: 'Status', CASHBACK: 'Cash back' };

/** The certificate category each Certificates page shows. */
export const CERT_PAGES: Record<string, { category: string; title: string; subtitle: string }> = {
  'free-nights': { category: 'FREE_NIGHT', title: 'Free nights', subtitle: 'Hotel free-night awards: Hilton, Marriott 35K/50K, Hyatt category certificates, IHG anniversary nights.' },
  companion: { category: 'COMPANION', title: 'Companion certificates', subtitle: 'Southwest Companion Pass, Delta and Alaska companion fares, Amex companion tickets.' },
  upgrades: { category: 'UPGRADE', title: 'Upgrade certificates', subtitle: 'Suite upgrade awards and airline upgrade instruments.' },
  'travel-credits': { category: 'TRAVEL_CREDIT', title: 'Travel credits', subtitle: 'TravelBank cash, airline vouchers and future-flight credits.' },
};

/** "45 days", "today", "3 days ago" */
export function daysText(n: number): string {
  if (n === 0) return 'today';
  if (n < 0) return `${-n} day${n === -1 ? '' : 's'} ago`;
  return `${n} day${n === 1 ? '' : 's'}`;
}

/** The last characters of a Google Sheets link are kept out of logs and messages; this only checks the shape. */
export function looksLikeSheetUrl(url: string): boolean {
  return /^https:\/\/docs\.google\.com\/spreadsheets\/d\//.test(url.trim());
}
