/**
 * Household Loyalty Summary: bank points by currency, airline and hotel points by program, other programs by kind,
 * live certificates, program credits and cash back, each with the members who hold them. Pure.
 *
 * Program credits (travel credits held with a program: TravelBank cash, Travel Funds) are cash, so they are a line of
 * their own, never part of certificates or of a program's points value; the total adds them after the other lines.
 *
 * Certificates count every live one (available or reserved, not past its date), valued or not. Each is worth the value
 * entered, else an estimate (loyalty-assets.ts certWorth); one with neither counts as "no value yet", never as $0 worth
 * hiding it. "Everything" (totals.totalCents) = bank + airlines + hotels + other programs + certificates + program
 * credits + cash back (available and pending) = the sum of byMember totals.
 */

export interface SummaryAccount {
  program: string;
  code: string | null;
  kind: string;
  isBank: boolean;
  member: string;
  balance: number;
  unit: string;
  valueCents: number;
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
  /** count is by quantity; estimatedCents is the part of valueCents that is an estimate; unvaluedCount have no value yet */
  certificates: { count: number; valueCents: number; estimatedCents: number; unvaluedCount: number; byCategory: Array<{ category: string; count: number; valueCents: number }> };
  /** live program credits, by program */
  credits: { count: number; valueCents: number; byProgram: Array<{ program: string; count: number; valueCents: number }> };
  cashback: { balanceCents: number; pendingCents: number; sites: Array<{ site: string; member: string; balanceCents: number; pendingCents: number }> };
  byMember: Array<{ member: string; pointsValueCents: number; certificatesValueCents: number; certificatesCount: number; certificatesUnvalued: number; creditsCents: number; cashbackCents: number; totalCents: number }>;
  totals: { bankCents: number; airlinesCents: number; hotelsCents: number; otherCents: number; certificatesCents: number; creditsCents: number; cashbackCents: number; totalCents: number };
}

function group(accts: SummaryAccount[]): ProgramTotal[] {
  const m = new Map<string, ProgramTotal>();
  for (const a of accts) {
    const key = a.code ?? `custom:${a.program.toLowerCase()}`;
    const t = m.get(key) ?? { program: a.program, code: a.code, kind: a.kind, unit: a.unit, points: 0, valueCents: 0, members: [] };
    t.points += a.balance;
    t.valueCents += a.valueCents;
    const mem = t.members.find((x) => x.member === a.member);
    if (mem) {
      mem.points += a.balance;
      mem.valueCents += a.valueCents;
    } else t.members.push({ member: a.member, points: a.balance, valueCents: a.valueCents });
    m.set(key, t);
  }
  return [...m.values()].map((t) => ({ ...t, members: t.members.sort((a, b) => b.points - a.points) })).sort((a, b) => b.valueCents - a.valueCents || a.program.localeCompare(b.program));
}

const sum = (xs: ProgramTotal[]) => xs.reduce((s, x) => s + x.valueCents, 0);

export function buildLoyaltySummary(
  accounts: SummaryAccount[],
  allCertificates: Array<{ category: string; member: string; quantity: number; valueCents: number; program?: string | null; basis?: 'ENTERED' | 'ESTIMATED' | 'NONE' }>,
  cashback: Array<{ site: string; member: string; balanceCents: number; pendingCents: number }>,
): LoyaltySummary {
  const certificates = allCertificates.filter((c) => c.category !== 'TRAVEL_CREDIT');
  const credits = allCertificates.filter((c) => c.category === 'TRAVEL_CREDIT');
  const byProgram = new Map<string, { program: string; count: number; valueCents: number }>();
  for (const c of credits) {
    const name = c.program || 'Other credits';
    const t = byProgram.get(name) ?? { program: name, count: 0, valueCents: 0 };
    t.count += 1;
    t.valueCents += c.valueCents;
    byProgram.set(name, t);
  }
  const creditValue = credits.reduce((s, c) => s + c.valueCents, 0);
  const bank = group(accounts.filter((a) => a.isBank));
  const airlines = group(accounts.filter((a) => !a.isBank && a.kind === 'AIRLINE'));
  const hotels = group(accounts.filter((a) => !a.isBank && a.kind === 'HOTEL'));
  const other = group(accounts.filter((a) => !a.isBank && a.kind !== 'AIRLINE' && a.kind !== 'HOTEL'));
  const byCat = new Map<string, { category: string; count: number; valueCents: number }>();
  for (const c of certificates) {
    const t = byCat.get(c.category) ?? { category: c.category, count: 0, valueCents: 0 };
    t.count += Math.max(1, c.quantity);
    t.valueCents += c.valueCents;
    byCat.set(c.category, t);
  }
  const qty = (c: { quantity: number }) => Math.max(1, c.quantity);
  const unvalued = (c: { valueCents: number; basis?: string }) => c.basis === 'NONE' || (!c.basis && c.valueCents <= 0);
  const certCount = certificates.reduce((s, c) => s + qty(c), 0);
  const certValue = certificates.reduce((s, c) => s + c.valueCents, 0);
  const certEstimated = certificates.filter((c) => c.basis === 'ESTIMATED').reduce((s, c) => s + c.valueCents, 0);
  const certUnvalued = certificates.filter(unvalued).reduce((s, c) => s + qty(c), 0);
  const cashBal = cashback.reduce((s, c) => s + c.balanceCents, 0);
  const cashPend = cashback.reduce((s, c) => s + c.pendingCents, 0);

  const members = new Map<string, LoyaltySummary['byMember'][number]>();
  const mem = (name: string) => {
    const m = members.get(name) ?? { member: name, pointsValueCents: 0, certificatesValueCents: 0, certificatesCount: 0, certificatesUnvalued: 0, creditsCents: 0, cashbackCents: 0, totalCents: 0 };
    members.set(name, m);
    return m;
  };
  for (const a of accounts) mem(a.member).pointsValueCents += a.valueCents;
  for (const c of certificates) {
    const m = mem(c.member);
    m.certificatesValueCents += c.valueCents;
    m.certificatesCount += qty(c);
    if (unvalued(c)) m.certificatesUnvalued += qty(c);
  }
  for (const c of credits) mem(c.member).creditsCents += c.valueCents;
  for (const c of cashback) mem(c.member).cashbackCents += c.balanceCents + c.pendingCents;
  for (const m of members.values()) m.totalCents = m.pointsValueCents + m.certificatesValueCents + m.creditsCents + m.cashbackCents;

  const totals = { bankCents: sum(bank), airlinesCents: sum(airlines), hotelsCents: sum(hotels), otherCents: sum(other), certificatesCents: certValue, creditsCents: creditValue, cashbackCents: cashBal + cashPend, totalCents: 0 };
  totals.totalCents = totals.bankCents + totals.airlinesCents + totals.hotelsCents + totals.otherCents + totals.certificatesCents + totals.creditsCents + totals.cashbackCents;
  return {
    bank,
    airlines,
    hotels,
    other,
    certificates: { count: certCount, valueCents: certValue, estimatedCents: certEstimated, unvaluedCount: certUnvalued, byCategory: [...byCat.values()].sort((a, b) => b.valueCents - a.valueCents) },
    credits: { count: credits.length, valueCents: creditValue, byProgram: [...byProgram.values()].sort((a, b) => b.valueCents - a.valueCents || a.program.localeCompare(b.program)) },
    cashback: { balanceCents: cashBal, pendingCents: cashPend, sites: [...cashback].sort((a, b) => b.balanceCents - a.balanceCents) },
    byMember: [...members.values()].sort((a, b) => b.totalCents - a.totalCents),
    totals,
  };
}
