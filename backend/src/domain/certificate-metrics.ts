/**
 * Certificate counts and values, computed once for every screen that shows them (Loyalty Overview, the Certificates hub,
 * the per-member lines). Pure.
 *
 * The rules:
 * - Only live certificates count: available or reserved, and not past their date (loyalty-assets.ts isLive).
 * - Travel credits are not certificates here: they are cash and count under Program credits.
 * - Counts are by quantity (a row of 4 lounge passes is 4), never by row.
 * - A certificate's value is what was entered for it (× quantity); else an estimate from its point cap (a free night up
 *   to 35K at the program's cents per point); else it has no value yet. A certificate with no value yet is counted but
 *   adds $0, and is reported as such, never as worth $0.
 */

export type CertBasis = 'ENTERED' | 'ESTIMATED' | 'NONE';

/** One live certificate as the totals see it: valueCents is already for its whole quantity (loyalty-assets.ts certWorth). */
export interface CertWorthRow {
  category: string;
  member: string;
  quantity: number;
  valueCents: number;
  basis?: CertBasis;
  program?: string | null;
}

export interface CertTotals {
  /** by quantity */
  count: number;
  valueCents: number;
  /** the part of valueCents that is an estimate */
  estimatedCents: number;
  /** how many (by quantity) have no value yet */
  unvaluedCount: number;
}

export interface CertificateMetrics extends CertTotals {
  /** programs the certificates belong to (rows with no program are not counted) */
  programs: number;
  byCategory: Array<CertTotals & { category: string }>;
  byMember: Array<CertTotals & { member: string }>;
}

export const qty = (c: { quantity: number }) => Math.max(1, c.quantity);
export const isUnvalued = (c: { valueCents: number; basis?: CertBasis }) => c.basis === 'NONE' || (!c.basis && c.valueCents <= 0);

const zero = (): CertTotals => ({ count: 0, valueCents: 0, estimatedCents: 0, unvaluedCount: 0 });

function add(t: CertTotals, c: CertWorthRow) {
  t.count += qty(c);
  t.valueCents += c.valueCents;
  if (c.basis === 'ESTIMATED') t.estimatedCents += c.valueCents;
  if (isUnvalued(c)) t.unvaluedCount += qty(c);
}

/** Totals over live certificates; travel credits in the input are left out (they are Program credits). */
export function certificateMetrics(rows: CertWorthRow[]): CertificateMetrics {
  const total = zero();
  const cats = new Map<string, CertTotals & { category: string }>();
  const members = new Map<string, CertTotals & { member: string }>();
  const programs = new Set<string>();
  for (const c of rows) {
    if (c.category === 'TRAVEL_CREDIT') continue;
    add(total, c);
    const cat = cats.get(c.category) ?? { category: c.category, ...zero() };
    add(cat, c);
    cats.set(c.category, cat);
    const m = members.get(c.member) ?? { member: c.member, ...zero() };
    add(m, c);
    members.set(c.member, m);
    if (c.program) programs.add(c.program);
  }
  return {
    ...total,
    programs: programs.size,
    byCategory: [...cats.values()].sort((a, b) => b.valueCents - a.valueCents || b.count - a.count || a.category.localeCompare(b.category)),
    byMember: [...members.values()].sort((a, b) => b.valueCents - a.valueCents || a.member.localeCompare(b.member)),
  };
}
