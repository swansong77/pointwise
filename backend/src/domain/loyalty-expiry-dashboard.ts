/**
 * The Expiration Dashboard: everything that can be lost — points, certificates, travel credits, elite status and
 * cash back — grouped by how soon it goes (30 / 60 / 90 / 180 days) with a colour band and the value at stake.
 * Pure: the loyalty service passes in its views.
 *
 * Bands: red under 30 days, orange 30–90, yellow 90–180, green beyond (healthy), grey once expired.
 */

export type Band = 'EXPIRED' | 'RED' | 'ORANGE' | 'YELLOW' | 'GREEN';
export type Bucket = 'D30' | 'D60' | 'D90' | 'D180' | 'LATER' | 'PAST';
export type ExpiryType = 'POINTS' | 'CERTIFICATE' | 'TRAVEL_CREDIT' | 'STATUS' | 'CASHBACK';

export const BUCKETS: Array<{ key: Bucket; label: string; maxDays: number }> = [
  { key: 'D30', label: '30 days', maxDays: 30 },
  { key: 'D60', label: '60 days', maxDays: 60 },
  { key: 'D90', label: '90 days', maxDays: 90 },
  { key: 'D180', label: '180 days', maxDays: 180 },
];

export const BAND_LABEL: Record<Band, string> = { EXPIRED: 'Expired', RED: 'Under 30 days', ORANGE: '30–90 days', YELLOW: '90–180 days', GREEN: 'Healthy' };
/** Fill colours (ARGB without the alpha) shared by the web page and the exported workbook. */
export const BAND_COLOR: Record<Band, string> = { EXPIRED: 'D1D5DB', RED: 'FCA5A5', ORANGE: 'FDBA74', YELLOW: 'FDE68A', GREEN: 'BBF7D0' };

const DAY = 86_400_000;
export const daysUntil = (date: Date, now: Date) => Math.ceil((date.getTime() - now.getTime()) / DAY);

export function bandFor(daysLeft: number | null): Band {
  if (daysLeft == null) return 'GREEN';
  if (daysLeft < 0) return 'EXPIRED';
  if (daysLeft < 30) return 'RED';
  if (daysLeft <= 90) return 'ORANGE';
  if (daysLeft <= 180) return 'YELLOW';
  return 'GREEN';
}

export function bucketFor(daysLeft: number): Bucket {
  if (daysLeft < 0) return 'PAST';
  for (const b of BUCKETS) if (daysLeft <= b.maxDays) return b.key;
  return 'LATER';
}

/**
 * How urgently to act, 0-100: mostly time left (under a week is the most urgent), then value at stake (log-scaled so
 * a $5,000 balance does not drown everything else). HIGH from 70, MEDIUM from 40.
 */
export function expiryPriority(daysLeft: number, valueCents: number): { score: number; level: 'HIGH' | 'MEDIUM' | 'LOW' } {
  if (daysLeft < 0) return { score: 0, level: 'LOW' };
  const time = daysLeft <= 7 ? 1 : daysLeft <= 30 ? 0.85 : daysLeft <= 60 ? 0.65 : daysLeft <= 90 ? 0.5 : daysLeft <= 180 ? 0.3 : 0.1;
  const value = Math.min(1, Math.log10(1 + Math.max(0, valueCents) / 100) / Math.log10(1 + 2000));
  const score = Math.round(100 * (0.65 * time + 0.35 * value));
  return { score, level: score >= 70 ? 'HIGH' : score >= 40 ? 'MEDIUM' : 'LOW' };
}

/** What to do about each kind of expiring thing. */
export function expirySuggestion(type: ExpiryType, category: string | null): string {
  if (type === 'POINTS') return 'Earn or redeem a few points to reset the clock, or use them for a booking.';
  if (type === 'TRAVEL_CREDIT') return 'Book a flight that uses it, or ask the airline to extend it.';
  if (type === 'STATUS') return 'Check what is still needed to requalify, or ask about a status challenge.';
  if (type === 'CASHBACK') return 'Request the payout before it expires.';
  if (category === 'COMPANION') return 'Book the companion fare before it expires; the travel itself can usually be later.';
  if (category === 'UPGRADE') return 'Apply it to an upcoming flight or stay.';
  return 'Book a stay that uses it before it expires.';
}

export interface ExpiryItem {
  type: ExpiryType;
  /** FREE_NIGHT, COMPANION … for certificates */
  category: string | null;
  label: string;
  program: string;
  owner: string;
  /** points, or cents for cash back */
  balance: number | null;
  unit: string | null;
  date: Date;
  daysLeft: number;
  /** what is lost if nothing is done */
  valueCents: number;
  band: Band;
  bucket: Bucket;
  /** id of the account, certificate, status or cash-back row */
  refId: string;
  priority: { score: number; level: 'HIGH' | 'MEDIUM' | 'LOW' };
  suggestion: string;
}

export interface ExpiryInputs {
  accounts: Array<{ id: string; programName: string; member: string; unit: string; balance: number; centsPerPoint: number; active?: boolean; prediction: { expiresAt: Date | null; atRiskPoints: number; tranches?: Array<{ date: Date; points: number }> } }>;
  certificates: Array<{ id: string; category: string; name: string; program: string | null; member: string; quantity: number; potentialValueCents: number; valueCents?: number | null; expiresAt: Date | null; view: { effectiveStatus: string } }>;
  statuses: Array<{ id: string; program: string; level: string; member: string; expiresAt: Date | null; valueCents: number; current: boolean; lifetime?: boolean; maintained?: boolean }>;
  cashback: Array<{ id: string; site: string; member: string; balanceCents: number; pendingCents: number; expiresAt: Date | null }>;
}

export interface BucketTotal {
  count: number;
  valueCents: number;
}

export interface ExpiryDashboard {
  generatedAt: Date;
  /** certificates and travel credits by window */
  certificates: Record<Exclude<Bucket, 'LATER' | 'PAST'>, ExpiryItem[]>;
  points: ExpiryItem[];
  statuses: ExpiryItem[];
  cashback: ExpiryItem[];
  /** every item in date order (expired ones last) */
  all: ExpiryItem[];
  totals: Record<Bucket, BucketTotal>;
  /** value at stake in the next 180 days */
  atRiskCents: number;
}

const item = (o: Omit<ExpiryItem, 'daysLeft' | 'band' | 'bucket' | 'priority' | 'suggestion'>, now: Date): ExpiryItem => {
  const daysLeft = daysUntil(o.date, now);
  return { ...o, daysLeft, band: bandFor(daysLeft), bucket: bucketFor(daysLeft), priority: expiryPriority(daysLeft, o.valueCents), suggestion: expirySuggestion(o.type, o.category) };
};

export function buildExpiryDashboard(i: ExpiryInputs, now: Date): ExpiryDashboard {
  const points: ExpiryItem[] = [];
  for (const a of i.accounts) {
    if (a.active === false || a.balance <= 0) continue;
    const p = a.prediction;
    // dated tranches (fixed-term points) are separate items; otherwise the whole at-risk balance on its date
    const lots = p.tranches?.length ? p.tranches : p.expiresAt && p.atRiskPoints > 0 ? [{ date: p.expiresAt, points: p.atRiskPoints }] : [];
    for (const t of lots) {
      points.push(item({ type: 'POINTS', category: null, label: `${a.programName} ${a.unit}`, program: a.programName, owner: a.member, balance: t.points, unit: a.unit, date: t.date, valueCents: Math.round(t.points * a.centsPerPoint), refId: a.id }, now));
    }
  }
  const certs: ExpiryItem[] = [];
  for (const c of i.certificates) {
    if (!c.expiresAt) continue;
    const live = c.view.effectiveStatus === 'AVAILABLE' || c.view.effectiveStatus === 'RESERVED';
    if (!live && c.view.effectiveStatus !== 'EXPIRED') continue;
    const value = (c.valueCents ?? c.potentialValueCents) * Math.max(1, c.quantity);
    certs.push(item({ type: c.category === 'TRAVEL_CREDIT' ? 'TRAVEL_CREDIT' : 'CERTIFICATE', category: c.category, label: c.quantity > 1 ? `${c.name} ×${c.quantity}` : c.name, program: c.program ?? c.name, owner: c.member, balance: c.quantity, unit: c.category === 'TRAVEL_CREDIT' ? 'credit' : 'certificate', date: c.expiresAt, valueCents: value, refId: c.id }, now));
  }
  const statuses: ExpiryItem[] = [];
  for (const s of i.statuses) {
    if (!s.current || s.lifetime || !s.expiresAt || s.maintained) continue;
    statuses.push(item({ type: 'STATUS', category: null, label: `${s.program} ${s.level}`, program: s.program, owner: s.member, balance: null, unit: null, date: s.expiresAt, valueCents: s.valueCents, refId: s.id }, now));
  }
  const cashback: ExpiryItem[] = [];
  for (const c of i.cashback) {
    if (!c.expiresAt || c.balanceCents + c.pendingCents <= 0) continue;
    cashback.push(item({ type: 'CASHBACK', category: null, label: `${c.site} cash back`, program: c.site, owner: c.member, balance: c.balanceCents, unit: 'cents', date: c.expiresAt, valueCents: c.balanceCents, refId: c.id }, now));
  }

  const order = (a: ExpiryItem, b: ExpiryItem) => (a.daysLeft < 0 ? 1 : 0) - (b.daysLeft < 0 ? 1 : 0) || a.daysLeft - b.daysLeft || b.valueCents - a.valueCents;
  const all = [...points, ...certs, ...statuses, ...cashback].sort(order);
  const totals = Object.fromEntries((['D30', 'D60', 'D90', 'D180', 'LATER', 'PAST'] as Bucket[]).map((k) => [k, { count: 0, valueCents: 0 }])) as Record<Bucket, BucketTotal>;
  for (const x of all) {
    totals[x.bucket].count++;
    totals[x.bucket].valueCents += x.valueCents;
  }
  const certificates = { D30: [] as ExpiryItem[], D60: [] as ExpiryItem[], D90: [] as ExpiryItem[], D180: [] as ExpiryItem[] };
  for (const c of certs.sort(order)) if (c.bucket in certificates) certificates[c.bucket as keyof typeof certificates].push(c);
  return {
    generatedAt: now,
    certificates,
    points: points.sort(order),
    statuses: statuses.sort(order),
    cashback: cashback.sort(order),
    all,
    totals,
    atRiskCents: all.filter((x) => x.daysLeft >= 0 && x.daysLeft <= 180).reduce((s, x) => s + x.valueCents, 0),
  };
}
