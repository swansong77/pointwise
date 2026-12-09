/**
 * Purchase planner (pure): for "I am about to spend $X at merchant Y", rank the household's cards by net return
 * (card earn + applicable offer + portal, stacked per offer-stack rules), and test splitting the spend across two
 * cards. Every plan carries its justification, evidence and confidence; a claim without evidence is omitted
 * (ADR-012). No model is involved.
 *
 * purchase-plan/3 adds Shopping Mode v3: protection/extended-warranty scoring on durable goods,
 * explicit bestLoyaltyProgram output, and Visa/category exclusion awareness.
 */
import { buildStack, StackComponent, StackResult } from './offer-stack';
import { confidenceCap } from './offer-import';
import { eligibilityState, OfferTerms, offerValueCents } from './offer-engine';

export const PLAN_VERSION = 'purchase-plan/3';
/** earn rules come from the card catalog, not a user claim */
export const EARN_CONFIDENCE = 90;
/** a split must beat the best single card by at least this much to be suggested */
export const MIN_SPLIT_GAIN_CENTS = 100;

export interface PlanCard {
  walletCardId: string;
  cardName: string;
  /** household member who holds the card */
  member: string | null;
  isAuthorizedUser: boolean;
  /** rewards earned per dollar at this merchant, in cents (from the ranking engine) */
  centsPerDollar: number;
  earnReason: string;
  /** points earned per dollar and what a point is worth, for a points currency; leave out for cash back */
  pointsPerDollar?: number;
  centsPerPoint?: number;
  isCash?: boolean;
  /** card network (VISA, MASTERCARD, AMEX, DISCOVER) when known */
  network?: string | null;
  /** card carries extended warranty or purchase protection on durables */
  hasExtendedWarranty?: boolean;
}

/** An unused credit on a card (a benefit) that covers this purchase. */
export interface PlanCredit {
  walletCardId: string;
  title: string;
  remainingCents: number;
  expiresOn: Date | null;
  /** 0–100: lower when the match to this purchase is only suggested */
  confidence: number;
}

/** A certificate a household member holds (free night, companion, upgrade) that applies to this merchant. */
export interface PlanCertificate {
  id: string;
  name: string;
  member: string | null;
  valueCents: number;
  expiresAt: Date | null;
  confidence: number;
}

/** A welcome bonus that is still earnable on a card: spend here counts toward it. */
export interface PlanBonus {
  walletCardId: string;
  requiredCents: number;
  remainingCents: number;
  bonusValueCents: number;
  deadline: Date | null;
}

/** What transferring this card's points to the best known partner could add, in cents per point above their plain value. */
export interface PlanTransfer {
  walletCardId: string;
  upliftCentsPerPoint: number;
  partner: string;
  note: string;
}

export interface PlanOffer {
  terms: OfferTerms;
  title: string;
  /** wallet cards the offer can be on */
  eligibleWalletCardIds: string[];
  userOffers: Array<{ walletCardId: string; status: 'ACTIVE' | 'REDEEMED' | 'EXPIRED'; activationStatus: 'NOT_REQUIRED' | 'PENDING' | 'ACTIVATED' | 'FAILED' }>;
  offersUrl?: string | null;
}

export interface PortalRateInput {
  portal: string;
  ratePercent: number;
  source: string;
  /** 0–100 */
  reliability: number;
}

export interface PlanInput {
  merchant: { id: string | null; name: string };
  amountCents: number;
  now: Date;
  cards: PlanCard[];
  offers: PlanOffer[];
  portalRates: PortalRateInput[];
  /** resolution confidence for the merchant (0–1); below 0.8 the plan says so */
  merchantConfidence?: number;
  credits?: PlanCredit[];
  certificates?: PlanCertificate[];
  bonuses?: PlanBonus[];
  transfers?: PlanTransfer[];
  /** context that never changes the ranking: an annual fee about to post, and similar */
  notes?: Array<{ walletCardId: string; message: string }>;
  /** purchase is durable electronics/appliances eligible for extended warranty / purchase protection */
  protectionEligible?: boolean;
}

export interface PlanBreakdown {
  cashbackCents: number;
  estimatedPoints: number;
  offersCents: number;
  creditsCents: number;
  certificateCents: number;
  portalCents: number;
  bonusProgressCents: number;
  protectionCents?: number;
  /** extra value if the points are transferred to the best partner; not part of the expected return */
  transferUpliftCents: number;
}

export interface PlanLeg {
  walletCardId: string;
  cardName: string;
  member: string | null;
  isAuthorizedUser: boolean;
  amountCents: number;
  earnCents: number;
  offerCents: number;
  offerTitle: string | null;
  needsActivation: boolean;
  offersUrl: string | null;
}

export interface Plan {
  kind: 'SINGLE' | 'SPLIT';
  legs: PlanLeg[];
  portal: { portal: string; cents: number } | null;
  stack: StackResult;
  /** risk-weighted net return, cents */
  expectedCents: number;
  maxCents: number;
  confidence: number;
  justification: string[];
  evidence: string[];
  warnings: string[];
  actions: string[];
  /** the household member who pays (the first leg) */
  member: string | null;
  breakdown: PlanBreakdown;
  /** what the plan returns in total (the expected return) and what is left to pay after it */
  totalValueReturnedCents: number;
  netCostCents: number;
  /** only the parts backed by a reliable source (confidence 75 or more) */
  sureCents: number;
  /** the expected return plus the transfer uplift */
  maxRewardsCents: number;
  transfer: { partner: string; note: string } | null;
  bestLoyaltyProgram: { programName: string; estimatePoints: number; centsPerPoint: number; valueCents: number; reason: string } | null;
  reasoning: string;
}

/** components at or above this confidence count as dependable for the conservative strategy */
export const SURE_CONFIDENCE = 75;

const usd = (c: number) => `$${(c / 100).toFixed(2)}`;

interface Candidate {
  card: PlanCard;
  offer: PlanOffer | null;
  offerCents: number;
  needsActivation: boolean;
  offerConfidence: number;
  offerMinOk: boolean;
}

function bestOfferFor(card: PlanCard, amount: number, offers: PlanOffer[], now: Date): Candidate {
  let best: Candidate = { card, offer: null, offerCents: 0, needsActivation: false, offerConfidence: 0, offerMinOk: true };
  for (const o of offers) {
    if (!o.eligibleWalletCardIds.includes(card.walletCardId)) continue;
    const cap = confidenceCap(o.terms.source, o.terms.verification);
    if (cap === 0) continue;
    const uo = o.userOffers.find((u) => u.walletCardId === card.walletCardId) ?? null;
    const state = eligibilityState(o.terms, uo, 0, now);
    if (state === 'EXPIRED' || state === 'COMPLETED') continue;
    if (o.terms.startsAt && o.terms.startsAt > now) continue;
    const minOk = o.terms.minSpendCents == null || amount >= o.terms.minSpendCents;
    // below the minimum the offer pays nothing, but it is kept so the plan can say what is missing
    const cents = minOk ? offerValueCents(o.terms, amount) : o.terms.valueCents;
    if (best.offer && best.offerMinOk && !minOk) continue;
    if (best.offer && best.offerMinOk === minOk && cents <= best.offerCents) continue;
    best = { card, offer: o, offerCents: cents, needsActivation: state === 'ELIGIBLE' && o.terms.enrollmentRequired, offerConfidence: cap, offerMinOk: minOk };
  }
  return best;
}

function portalFor(rates: PortalRateInput[], amount: number): { rate: PortalRateInput; cents: number } | null {
  let best: { rate: PortalRateInput; cents: number } | null = null;
  for (const r of rates) {
    const cents = Math.round((amount * r.ratePercent) / 100);
    if (cents > (best?.cents ?? 0)) best = { rate: r, cents };
  }
  return best;
}

function makePlan(kind: Plan['kind'], legs: Array<{ c: Candidate; amount: number; earn: number; offerCents: number }>, input: PlanInput): Plan {
  const portal = portalFor(input.portalRates, input.amountCents);
  const comps: StackComponent[] = [];
  const evidence: string[] = [];
  const justification: string[] = [];
  const warnings: string[] = [];
  const actions: string[] = [];
  let transferUplift = 0;
  let transfer: { partner: string; note: string; cents: number } | null = null;
  let cashback = 0;
  let points = 0;
  let protectionCents = 0;
  for (const l of legs) {
    const who = `${l.c.card.cardName}${l.c.card.member ? ` (${l.c.card.member})` : ''}`;
    comps.push({ kind: 'CARD_EARN', label: `${who} earn`, cents: l.earn, confidence: EARN_CONFIDENCE, evidence: l.c.card.earnReason });
    evidence.push(`card earn: ${who} — ${l.c.card.earnReason}`);
    justification.push(`${who} returns ${usd(l.earn)} on ${usd(l.amount)} (${l.c.card.centsPerDollar.toFixed(2)}¢ per $).`);
    if (input.protectionEligible && l.c.card.hasExtendedWarranty && protectionCents === 0) {
      protectionCents = Math.min(5_000, Math.round(l.amount * 0.015));
      if (protectionCents > 0) {
        comps.push({ kind: 'BENEFIT_CREDIT', label: 'Extended warranty & purchase protection', cents: protectionCents, confidence: 65, evidence: `${who} includes card purchase protection / extended warranty` });
        evidence.push(`protection: ${who} adds estimated ${usd(protectionCents)} warranty/protection coverage on durable goods`);
        justification.push(`${who} adds extended warranty / purchase protection coverage (est. ${usd(protectionCents)} value).`);
      }
    }
    if (l.c.card.isAuthorizedUser) warnings.push(`${who} is an authorized-user card; its offers and rewards belong to the primary account.`);
    if (l.offerCents > 0 && l.c.offer) {
      const t = l.c.offer.terms;
      comps.push({ kind: 'ISSUER_OFFER', label: l.c.offer.title, cents: l.offerCents, confidence: l.c.offerConfidence, evidence: `offer ${t.id} (${t.source}, ${t.verification})` });
      evidence.push(`offer ${t.id}: ${l.c.offer.title} — source ${t.source}, ${t.verification.toLowerCase()}, confidence cap ${l.c.offerConfidence}`);
      justification.push(`${l.c.offer.title} credits ${usd(l.offerCents)}${t.minSpendCents ? ` once ${usd(t.minSpendCents)} is spent` : ''}.`);
      if (l.c.needsActivation) actions.push(`Activate "${l.c.offer.title}" on ${l.c.card.cardName} before paying${l.c.offer.offersUrl ? ` (${l.c.offer.offersUrl})` : ''}.`);
    }
    // unused benefit credits on this card that cover part of the leg
    let room = l.amount;
    for (const cr of (input.credits ?? []).filter((x) => x.walletCardId === l.c.card.walletCardId).sort((a, b) => b.remainingCents - a.remainingCents)) {
      const cents = Math.min(cr.remainingCents, room);
      if (cents <= 0) continue;
      room -= cents;
      comps.push({ kind: 'BENEFIT_CREDIT', label: cr.title, cents, confidence: cr.confidence, evidence: `benefit credit "${cr.title}" on ${who}` });
      evidence.push(`benefit credit: ${who} — ${cr.title}, ${usd(cr.remainingCents)} unused${cr.expiresOn ? `, period ends ${cr.expiresOn.toISOString().slice(0, 10)}` : ''}`);
      justification.push(`Your unused "${cr.title}" on ${who} covers ${usd(cents)}${cr.expiresOn ? ` (use it by ${cr.expiresOn.toISOString().slice(0, 10)})` : ''}.`);
    }
    // a welcome bonus still to earn: the spend counts toward it
    for (const b of (input.bonuses ?? []).filter((x) => x.walletCardId === l.c.card.walletCardId)) {
      const applied = Math.min(l.amount, b.remainingCents);
      const cents = b.requiredCents > 0 ? Math.round((b.bonusValueCents * applied) / b.requiredCents) : 0;
      if (applied <= 0 || cents <= 0) continue;
      comps.push({ kind: 'BONUS_PROGRESS', label: `welcome bonus progress on ${l.c.card.cardName}`, cents, confidence: 70, evidence: `bonus needs ${usd(b.requiredCents)}, ${usd(b.remainingCents)} still to spend` });
      evidence.push(`welcome bonus: ${who} — ${usd(b.remainingCents)} of ${usd(b.requiredCents)} still to spend${b.deadline ? ` by ${b.deadline.toISOString().slice(0, 10)}` : ''}`);
      justification.push(`This ${usd(applied)} counts toward ${who}'s welcome bonus (${usd(Math.max(0, b.remainingCents - applied))} left after it), worth about ${usd(cents)} of the bonus.`);
      if (b.deadline && (b.deadline.getTime() - input.now.getTime()) / 86_400_000 <= 30) warnings.push(`${who}'s welcome bonus spend window ends ${b.deadline.toISOString().slice(0, 10)}.`);
    }
    // points transferred to the best partner are worth more than their plain value: shown apart from the expected return
    const t = (input.transfers ?? []).find((x) => x.walletCardId === l.c.card.walletCardId);
    if (t && (l.c.card.pointsPerDollar ?? 0) > 0) {
      const points = (l.amount / 100) * (l.c.card.pointsPerDollar as number);
      const cents = Math.round(points * t.upliftCentsPerPoint);
      if (cents > 0) {
        transferUplift += cents;
        if (!transfer || cents > transfer.cents) transfer = { partner: t.partner, note: t.note, cents };
      }
    }
    for (const n of (input.notes ?? []).filter((x) => x.walletCardId === l.c.card.walletCardId)) warnings.push(n.message);
    if (l.c.card.isCash === false || (l.c.card.isCash === undefined && l.c.card.pointsPerDollar)) points += Math.round((l.amount / 100) * (l.c.card.pointsPerDollar ?? 0));
    else cashback += l.earn;
  }
  // a certificate held by the member who pays (one per plan, the most valuable)
  const heldBy = new Set(legs.map((l) => l.c.card.member));
  const cert = (input.certificates ?? []).filter((c) => heldBy.has(c.member)).sort((a, b) => b.valueCents - a.valueCents)[0];
  if (cert) {
    const biggest = Math.max(...legs.filter((l) => l.c.card.member === cert.member).map((l) => l.amount));
    const cents = Math.min(cert.valueCents, biggest);
    if (cents > 0) {
      comps.push({ kind: 'CERTIFICATE', label: cert.name, cents, confidence: cert.confidence, evidence: `certificate "${cert.name}"${cert.member ? ` held by ${cert.member}` : ''}` });
      evidence.push(`certificate: ${cert.name}${cert.member ? ` (${cert.member})` : ''}, worth about ${usd(cert.valueCents)}${cert.expiresAt ? `, expires ${cert.expiresAt.toISOString().slice(0, 10)}` : ''}`);
      justification.push(`${cert.member ? `${cert.member}'s` : 'Your'} certificate "${cert.name}" is worth about ${usd(cents)} here.`);
      actions.push(`Redeem "${cert.name}" for this purchase before paying.`);
    }
  }
  if (portal) {
    comps.push({ kind: 'PORTAL', label: `${portal.rate.portal} ${portal.rate.ratePercent}%`, cents: portal.cents, confidence: portal.rate.reliability, evidence: `portal rate: ${portal.rate.source}` });
    evidence.push(`portal ${portal.rate.portal}: ${portal.rate.ratePercent}% — ${portal.rate.source}`);
    justification.push(`${portal.rate.portal} adds ${usd(portal.cents)} (${portal.rate.ratePercent}%) if you click through first.`);
    actions.push(`Start from the ${portal.rate.portal} link, then pay with the card above.`);
  }
  const stack = buildStack(comps);
  for (const w of stack.warnings) warnings.push(`${w.pair.join(' + ')}: ${w.note}${w.verified ? '' : ' (community-reported, not confirmed)'}`);
  for (const x of stack.excluded) warnings.push(`Not counted: ${x.component.label} — ${x.because}`);
  if ((input.merchantConfidence ?? 1) < 0.8) warnings.push('The merchant name was matched with low confidence; confirm it is the right merchant.');
  const firstPointLeg = legs.find((l) => l.c.card.isCash === false && (l.c.card.pointsPerDollar ?? 0) > 0);
  const bestLoyaltyProgram = firstPointLeg
    ? (() => {
        const legPts = Math.round((firstPointLeg.amount / 100) * (firstPointLeg.c.card.pointsPerDollar ?? 0));
        const baseCpp = firstPointLeg.c.card.centsPerPoint ?? 1;
        const tr = transfer;
        const programName = tr ? tr.partner : `${firstPointLeg.c.card.cardName} Points`;
        const valueCents = Math.round(legPts * baseCpp) + (tr?.cents ?? 0);
        const effCpp = legPts > 0 ? Number((valueCents / legPts).toFixed(2)) : baseCpp;
        return {
          programName,
          estimatePoints: legPts,
          centsPerPoint: effCpp,
          valueCents,
          reason: tr ? `Earn ${legPts.toLocaleString('en-US')} pts (${tr.note})` : `Earn ${legPts.toLocaleString('en-US')} pts at ${effCpp}¢/pt`,
        };
      })()
    : null;
  return {
    kind,
    legs: legs.map((l) => ({
      walletCardId: l.c.card.walletCardId,
      cardName: l.c.card.cardName,
      member: l.c.card.member,
      isAuthorizedUser: l.c.card.isAuthorizedUser,
      amountCents: l.amount,
      earnCents: l.earn,
      offerCents: l.offerCents,
      offerTitle: l.offerCents > 0 ? l.c.offer?.title ?? null : null,
      needsActivation: l.offerCents > 0 && l.c.needsActivation,
      offersUrl: l.c.offer?.offersUrl ?? null,
    })),
    portal: portal ? { portal: portal.rate.portal, cents: portal.cents } : null,
    stack,
    expectedCents: stack.expectedCents,
    maxCents: stack.maxCents,
    confidence: stack.confidence,
    justification,
    evidence,
    warnings,
    actions,
    member: legs[0].c.card.member,
    breakdown: {
      cashbackCents: cashback,
      estimatedPoints: points,
      offersCents: sumKind(stack, 'ISSUER_OFFER'),
      creditsCents: Math.max(0, sumKind(stack, 'BENEFIT_CREDIT') - protectionCents),
      certificateCents: sumKind(stack, 'CERTIFICATE'),
      portalCents: sumKind(stack, 'PORTAL'),
      bonusProgressCents: sumKind(stack, 'BONUS_PROGRESS'),
      ...(protectionCents > 0 ? { protectionCents } : {}),
      transferUpliftCents: transferUplift,
    },
    totalValueReturnedCents: stack.expectedCents,
    netCostCents: input.amountCents - stack.expectedCents,
    sureCents: stack.included.filter((c) => c.confidence >= SURE_CONFIDENCE).reduce((s, c) => s + c.cents, 0),
    maxRewardsCents: stack.maxCents + transferUplift,
    transfer: transfer ? { partner: (transfer as { partner: string }).partner, note: (transfer as { note: string }).note } : null,
    bestLoyaltyProgram,
    reasoning: justification.join(' '),
  };
}

const sumKind = (stack: StackResult, kind: StackComponent['kind']) => stack.included.filter((c) => c.kind === kind).reduce((s, c) => s + c.cents, 0);

/** Ranked plans, best first. Empty when there is no card to evaluate. */
export function planPurchase(input: PlanInput): Plan[] {
  const { amountCents: amount, cards } = input;
  if (!cards.length || amount <= 0) return [];
  const earn = (c: PlanCard, a: number) => Math.round((a * c.centsPerDollar) / 100);
  const singles = cards.map((card) => {
    const c = bestOfferFor(card, amount, input.offers, input.now);
    // an offer whose minimum is not met by this purchase counts nothing on a single card
    const offerCents = c.offerMinOk ? c.offerCents : 0;
    const plan = makePlan('SINGLE', [{ c, amount, earn: earn(card, amount), offerCents }], input);
    if (c.offer && !c.offerMinOk && c.offer.terms.minSpendCents != null)
      plan.warnings.push(`"${c.offer.title}" needs ${usd(c.offer.terms.minSpendCents)}; this purchase is ${usd(amount)}, so it earns nothing from it.`);
    return plan;
  });
  singles.sort((a, b) => b.expectedCents - a.expectedCents || a.legs[0].cardName.localeCompare(b.legs[0].cardName));
  const plans: Plan[] = [...singles];

  // split: put the offer's minimum on the card holding it, the rest on the best earner
  const bestSingle = singles[0];
  let bestSplit: Plan | null = null;
  for (const y of cards) {
    const cy = bestOfferFor(y, amount, input.offers, input.now);
    const min = cy.offer?.terms.minSpendCents;
    if (!cy.offer || !min || min >= amount) continue;
    const offerCents = offerValueCents(cy.offer.terms, min);
    for (const x of cards) {
      if (x.walletCardId === y.walletCardId) continue;
      const cx = bestOfferFor(x, amount - min, input.offers, input.now);
      const split = makePlan(
        'SPLIT',
        [
          { c: cy, amount: min, earn: earn(y, min), offerCents },
          { c: { ...cx, offer: null, offerCents: 0, needsActivation: false }, amount: amount - min, earn: earn(x, amount - min), offerCents: 0 },
        ],
        input,
      );
      if (split.expectedCents >= bestSingle.expectedCents + MIN_SPLIT_GAIN_CENTS && (!bestSplit || split.expectedCents > bestSplit.expectedCents)) bestSplit = split;
    }
  }
  if (bestSplit) {
    bestSplit.warnings.push('Splitting assumes the offer minimum can be met in one separate transaction; check the offer terms.');
    bestSplit.justification.unshift(`Splitting beats the best single card by ${usd(bestSplit.expectedCents - bestSingle.expectedCents)}.`);
    plans.unshift(bestSplit);
  }
  return plans;
}
