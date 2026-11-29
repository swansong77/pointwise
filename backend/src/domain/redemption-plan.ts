/**
 * Redemption planner (pure): "family trip to Hawaii, 5 nights" → an ordered plan that pays for the stay and the
 * flights with what the household already holds — free night certificates first (they expire and cannot be
 * transferred), then hotel points, then flights with airline miles or a bank-point transfer, then travel credits and
 * cash back for what is left. Expiring assets are used before healthy ones.
 *
 * Award prices are planning estimates from coarse tables, never a program's live price; every plan says so.
 */
import { Cabin, estimateAwardPoints, Region } from './award-trip';

export interface PlanAccount {
  id: string;
  member: string;
  program: string;
  code: string | null;
  kind: string;
  isBank: boolean;
  balance: number;
  centsPerPoint: number;
  daysLeft: number | null;
}
export interface PlanCertificate {
  id: string;
  member: string;
  name: string;
  program: string | null;
  category: string;
  daysLeft: number | null;
  valueCents: number;
  quantity: number;
}
export interface PlanTransfer {
  currencyCode: string;
  currencyName: string;
  programCode: string;
  programName: string;
  programKind: string;
  ratioFrom: number;
  ratioTo: number;
  bonusPercent: number | null;
}
export interface PlanCashback {
  site: string;
  member: string;
  balanceCents: number;
}

export interface TripRequest {
  destination: string;
  nights: number;
  travelers: number;
  /** a night at the hotel in cash, for valuing the points; defaults by destination */
  cashRateCents?: number;
  cabin?: Cabin;
  region?: Region;
  hotelPrefs?: string[];
  airlinePrefs?: string[];
  /** stay only, flights only, or both */
  include?: 'BOTH' | 'HOTEL' | 'FLIGHT';
}

export type StepKind = 'CERTIFICATE' | 'HOTEL_POINTS' | 'AIRLINE_MILES' | 'TRANSFER' | 'TRAVEL_CREDIT' | 'CASHBACK' | 'CASH';

export interface PlanStep {
  kind: StepKind;
  text: string;
  member: string | null;
  /** points or miles used (or transferred) */
  points: number | null;
  /** nights covered, for the stay */
  nights: number | null;
  /** cash this step saves */
  valueCents: number;
  /** why this step comes first: expiring assets are used before healthy ones */
  urgent: boolean;
  refId: string | null;
}

export interface RedemptionPlan {
  destination: string;
  region: Region;
  nights: number;
  travelers: number;
  steps: PlanStep[];
  /** nights and award tickets not covered */
  uncovered: { nights: number; flights: boolean };
  totalValueCents: number;
  assumptions: string[];
}

/** One award night, in points — rough planning numbers per program, not any program's chart. */
export const HOTEL_NIGHT_POINTS: Record<string, number> = {
  HH_HONORS: 80_000,
  MAR_BONVOY: 50_000,
  WOH_HYATT: 25_000,
  IHG_ONE: 45_000,
  WYN_REWARDS: 30_000,
  CHOICE_PRIV: 30_000,
  BW_REWARDS: 36_000,
  ACCOR_ALL: 20_000,
};

const HAWAII = /\b(hawaii|honolulu|maui|kauai|oahu|kona|waikiki|big island|lanai|molokai)\b/i;
const NEAR_INTL = /\b(mexico|cancun|caribbean|bahamas|jamaica|aruba|puerto rico|canada|toronto|vancouver|montreal|costa rica|dominican|punta cana|bermuda|cabo)\b/i;
const LONG = /\b(europe|london|paris|rome|italy|spain|france|germany|japan|tokyo|asia|australia|sydney|africa|india|china|korea|seoul|singapore|thailand|bali|dubai|greece|portugal|lisbon|iceland|new zealand|maldives)\b/i;

/** Hawaii prices like a short international trip from the mainland; the rest by a few region words. */
export function regionFor(destination: string): Region {
  if (LONG.test(destination)) return 'LONG_HAUL';
  if (HAWAII.test(destination) || NEAR_INTL.test(destination)) return 'SHORT_INTERNATIONAL';
  return 'DOMESTIC';
}

const defaultNightCents = (region: Region, destination: string) => (HAWAII.test(destination) ? 45_000 : region === 'LONG_HAUL' ? 30_000 : region === 'SHORT_INTERNATIONAL' ? 32_000 : 22_000);
const prefers = (prefs: string[] | undefined, name: string) => !prefs?.length || prefs.some((p) => name.toLowerCase().includes(p.toLowerCase()) || p.toLowerCase().includes(name.toLowerCase().split(' ')[0]));
const urgentDays = 90;
const fmt = (n: number) => n.toLocaleString('en-US');
const usd = (c: number) => `$${(c / 100).toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
/** soonest-expiring first, then the largest */
const byUrgency = <T extends { daysLeft: number | null }>(a: T, b: T) => (a.daysLeft ?? 99_999) - (b.daysLeft ?? 99_999);

export function planRedemption(
  trip: TripRequest,
  assets: { accounts: PlanAccount[]; certificates: PlanCertificate[]; transfers: PlanTransfer[]; cashback: PlanCashback[] },
): RedemptionPlan {
  const region = trip.region ?? regionFor(trip.destination);
  const nights = Math.max(1, Math.min(30, Math.round(trip.nights)));
  const travelers = Math.max(1, Math.min(10, Math.round(trip.travelers)));
  const cabin = trip.cabin ?? 'ECONOMY';
  const include = trip.include ?? 'BOTH';
  const nightCents = trip.cashRateCents ?? defaultNightCents(region, trip.destination);
  const steps: PlanStep[] = [];
  const assumptions = [
    'Award prices are planning estimates, not live prices; check each program before booking.',
    `A night is valued at about ${usd(nightCents)} in cash${trip.cashRateCents ? '' : ' (a typical rate for the destination)'}.`,
  ];
  const left = new Map(assets.accounts.map((a) => [a.id, a.balance]));
  let nightsLeft = include === 'FLIGHT' ? 0 : nights;

  // 1. free night certificates: they expire and cannot be moved, so they go first
  for (const c of assets.certificates.filter((x) => x.category === 'FREE_NIGHT' && prefers(trip.hotelPrefs, `${x.program ?? ''} ${x.name}`)).sort(byUrgency)) {
    if (nightsLeft <= 0) break;
    const use = Math.min(nightsLeft, Math.max(1, c.quantity));
    nightsLeft -= use;
    steps.push({ kind: 'CERTIFICATE', text: `Use ${c.member}'s ${c.name}${use > 1 ? ` ×${use}` : ''} for ${use} night${use === 1 ? '' : 's'}${c.daysLeft != null && c.daysLeft <= urgentDays ? ` (it expires in ${c.daysLeft} days)` : ''}.`, member: c.member, points: null, nights: use, valueCents: use * nightCents, urgent: c.daysLeft != null && c.daysLeft <= urgentDays, refId: c.id });
  }

  // 2. hotel points, pooled per program across the household, expiring balances first
  const hotelPrograms = new Map<string, PlanAccount[]>();
  for (const a of assets.accounts.filter((x) => x.kind === 'HOTEL' && x.code && HOTEL_NIGHT_POINTS[x.code] && prefers(trip.hotelPrefs, x.program))) hotelPrograms.set(a.code!, [...(hotelPrograms.get(a.code!) ?? []), a]);
  const programOrder = [...hotelPrograms.entries()].sort(([ca, a], [cb, b]) => Math.min(...a.map((x) => x.daysLeft ?? 99_999)) - Math.min(...b.map((x) => x.daysLeft ?? 99_999)) || b.reduce((s, x) => s + x.balance, 0) / HOTEL_NIGHT_POINTS[cb] - a.reduce((s, x) => s + x.balance, 0) / HOTEL_NIGHT_POINTS[ca]);
  for (const [code, accts] of programOrder) {
    if (nightsLeft <= 0) break;
    const per = HOTEL_NIGHT_POINTS[code];
    for (const a of accts.sort(byUrgency)) {
      if (nightsLeft <= 0) break;
      const can = Math.floor((left.get(a.id) ?? 0) / per);
      if (can < 1) continue;
      const use = Math.min(nightsLeft, can);
      nightsLeft -= use;
      left.set(a.id, (left.get(a.id) ?? 0) - use * per);
      steps.push({ kind: 'HOTEL_POINTS', text: `Use ${fmt(use * per)} ${a.program} points from ${a.member} for ${use} night${use === 1 ? '' : 's'} (about ${fmt(per)} a night).`, member: a.member, points: use * per, nights: use, valueCents: use * nightCents, urgent: a.daysLeft != null && a.daysLeft <= urgentDays, refId: a.id });
    }
  }

  // 3. flights: airline miles the household holds, else a transfer from bank points
  let flightsCovered = include === 'HOTEL';
  if (!flightsCovered) {
    const need = estimateAwardPoints(cabin, region, travelers, true);
    assumptions.push(`Flights: about ${fmt(need)} miles for ${travelers} round trip${travelers === 1 ? '' : 's'} in ${cabin.toLowerCase().replace('_', ' ')}.`);
    const fareCents = Math.round(need * 1.4);
    const airline = new Map<string, PlanAccount[]>();
    for (const a of assets.accounts.filter((x) => x.kind === 'AIRLINE' && prefers(trip.airlinePrefs, x.program))) airline.set(a.code ?? a.program, [...(airline.get(a.code ?? a.program) ?? []), a]);
    const enough = [...airline.values()].map((as) => ({ as, total: as.reduce((s, a) => s + (left.get(a.id) ?? 0), 0) })).filter((x) => x.total >= need).sort((x, y) => Math.min(...x.as.map((a) => a.daysLeft ?? 99_999)) - Math.min(...y.as.map((a) => a.daysLeft ?? 99_999)) || y.total - x.total)[0];
    if (enough) {
      let still = need;
      for (const a of enough.as.sort(byUrgency)) {
        if (still <= 0) break;
        const use = Math.min(still, left.get(a.id) ?? 0);
        still -= use;
        left.set(a.id, (left.get(a.id) ?? 0) - use);
        steps.push({ kind: 'AIRLINE_MILES', text: `Book the flights with ${fmt(use)} ${a.program} miles from ${a.member}.`, member: a.member, points: use, nights: null, valueCents: Math.round((use / need) * fareCents), urgent: a.daysLeft != null && a.daysLeft <= urgentDays, refId: a.id });
      }
      flightsCovered = true;
    } else {
      // the transfer that needs the fewest bank points, counting any bonus
      const options = assets.transfers
        .filter((t) => t.programKind === 'AIRLINE' && prefers(trip.airlinePrefs, t.programName))
        .flatMap((t) => {
          const have = assets.accounts.filter((a) => a.isBank && a.code === t.currencyCode).map((a) => ({ a, bal: left.get(a.id) ?? 0 }));
          const inProgram = [...(airline.get(t.programCode) ?? [])].reduce((s, a) => s + (left.get(a.id) ?? 0), 0);
          const miles = Math.max(0, need - inProgram);
          const perMile = t.ratioFrom / (t.ratioTo * (1 + (t.bonusPercent ?? 0) / 100));
          const bankNeeded = Math.ceil((miles * perMile) / 1000) * 1000;
          const src = have.filter((h) => h.bal >= bankNeeded).sort((x, y) => byUrgency(x.a, y.a))[0];
          return src ? [{ t, src: src.a, bankNeeded, inProgram }] : [];
        })
        .sort((x, y) => x.bankNeeded - y.bankNeeded);
      const best = options[0];
      if (best) {
        left.set(best.src.id, (left.get(best.src.id) ?? 0) - best.bankNeeded);
        steps.push({
          kind: 'TRANSFER',
          text: `Transfer ${fmt(best.bankNeeded)} ${best.t.currencyName} from ${best.src.member} to ${best.t.programName}${best.t.bonusPercent ? ` (${best.t.bonusPercent}% bonus now)` : ''}${best.inProgram ? `, add to the ${fmt(best.inProgram)} miles already there,` : ''} and book the flights. Transfers usually cannot be undone: confirm award space first.`,
          member: best.src.member,
          points: best.bankNeeded,
          nights: null,
          valueCents: fareCents,
          urgent: !!best.t.bonusPercent,
          refId: best.src.id,
        });
        flightsCovered = true;
      }
    }
  }

  // 4. what is still to pay: travel credits, then cash back
  const stillCents = nightsLeft * nightCents;
  let toCover = stillCents + (flightsCovered ? 0 : Math.round(estimateAwardPoints(cabin, region, travelers, true) * 1.4));
  for (const c of assets.certificates.filter((x) => x.category === 'TRAVEL_CREDIT').sort(byUrgency)) {
    if (toCover <= 0) break;
    const use = Math.min(toCover, c.valueCents);
    toCover -= use;
    steps.push({ kind: 'TRAVEL_CREDIT', text: `Apply ${c.member}'s ${c.name} (${usd(use)}).`, member: c.member, points: null, nights: null, valueCents: use, urgent: c.daysLeft != null && c.daysLeft <= urgentDays, refId: c.id });
  }
  for (const c of [...assets.cashback].sort((a, b) => b.balanceCents - a.balanceCents)) {
    if (toCover <= 0 || c.balanceCents < 500) continue;
    const use = Math.min(toCover, c.balanceCents);
    toCover -= use;
    steps.push({ kind: 'CASHBACK', text: `Cash out ${usd(use)} of ${c.member}'s ${c.site} cash back toward the trip.`, member: c.member, points: null, nights: null, valueCents: use, urgent: false, refId: null });
  }
  if (nightsLeft > 0) steps.push({ kind: 'CASH', text: `Pay cash for ${nightsLeft} night${nightsLeft === 1 ? '' : 's'} (about ${usd(nightsLeft * nightCents)}), on the card that earns the most for hotels.`, member: null, points: null, nights: nightsLeft, valueCents: 0, urgent: false, refId: null });
  if (!flightsCovered) steps.push({ kind: 'CASH', text: 'Pay cash for the flights: the household does not hold enough miles or transferable points for them.', member: null, points: null, nights: null, valueCents: 0, urgent: false, refId: null });

  return {
    destination: trip.destination,
    region,
    nights,
    travelers,
    steps,
    uncovered: { nights: nightsLeft, flights: !flightsCovered },
    totalValueCents: steps.reduce((s, x) => s + x.valueCents, 0),
    assumptions,
  };
}
