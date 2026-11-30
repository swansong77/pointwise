/**
 * BenefitSync's record kinds and how they become observations:
 *   CARD        { key, product, last4?, anniversary? }
 *   TRACKER     { cardKey, name, usedCents, totalCents? }          the issuer's own "used $X of $Y" this period
 *   CREDIT      { cardKey, merchant, amountCents, postedAt }       one statement credit
 *   ENROLLMENT  { cardKey, name, enrolled }
 *   OFFER       { cardKey, externalKey, merchant, title, spendCents?, rewardCents?, percentBp?, capCents?, expiresAt?, state }
 */
import { BaseConnector } from '../platform/connectors/sdk/base';
import { ConnectorContext, ValidationResult } from '../platform/connectors/sdk/connector';
import { BenefitObservation, OfferProgram, OfferState, RawRecord, Tier } from '../core/types';
import { OFFER_PROGRAM_OF } from '../core/catalog';

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const str = (v: unknown, max = 200) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const date = (v: unknown): Date | null => {
  if (v === null || v === undefined || v === '') return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
};
const STATES: OfferState[] = ['AVAILABLE', 'ADDED', 'USED', 'EXPIRED', 'REMOVED'];
const MAX_CENTS = 10_000_00;

export function validateRecords(raw: RawRecord[], now: Date = new Date()): ValidationResult {
  const ok: RawRecord[] = [];
  const rejected: ValidationResult['rejected'] = [];
  for (const r of raw) {
    const d = r.data;
    let reason: string | null = null;
    if (r.observedAt.getTime() > now.getTime() + 5 * 60_000) reason = 'observed in the future';
    else if (r.kind === 'CARD') {
      if (!str(d.key, 120) || !str(d.product, 60)) reason = 'card key and product are required';
    } else if (r.kind === 'TRACKER') {
      if (!str(d.cardKey, 120) || !str(d.name)) reason = 'tracker needs a card and a benefit name';
      else if (!isInt(d.usedCents) || d.usedCents < 0 || d.usedCents > MAX_CENTS) reason = 'used amount must be whole, non-negative cents';
      else if (d.totalCents !== undefined && d.totalCents !== null && (!isInt(d.totalCents) || d.totalCents < d.usedCents)) reason = 'total must be at least the used amount';
    } else if (r.kind === 'CREDIT') {
      if (!str(d.merchant)) reason = 'credit needs a merchant';
      else if (!isInt(d.amountCents) || d.amountCents <= 0 || d.amountCents > MAX_CENTS) reason = 'credit amount must be positive cents';
    } else if (r.kind === 'ENROLLMENT') {
      if (!str(d.cardKey, 120) || !str(d.name) || typeof d.enrolled !== 'boolean') reason = 'enrollment needs a card, a name and a state';
    } else if (r.kind === 'OFFER') {
      if (!str(d.cardKey, 120) || !str(d.externalKey, 120) || !str(d.merchant, 120)) reason = 'offer needs a card, a key and a merchant';
      else if (!STATES.includes(d.state as OfferState)) reason = 'unknown offer state';
      else if ([d.spendCents, d.rewardCents, d.capCents, d.percentBp].some((x) => x !== undefined && x !== null && (!isInt(x) || x < 0))) reason = 'offer terms must be whole, non-negative numbers';
      else if (d.expiresAt && !date(d.expiresAt)) reason = 'bad offer expiry';
    } else if (r.kind !== 'EMAIL_TEXT') reason = `unknown record kind ${r.kind}`;
    if (reason) rejected.push({ record: r, reason });
    else ok.push(r);
  }
  return { ok, rejected };
}

export function normalizeRecords(provider: string, raw: RawRecord[], rule: string): BenefitObservation[] {
  const base = (at: Date) => ({ provider, rule, ruleConfidence: 95, observedAt: at });
  const program = (OFFER_PROGRAM_OF[provider] ?? 'OTHER') as OfferProgram;
  const out: BenefitObservation[] = [];
  for (const r of raw) {
    const d = r.data;
    if (r.kind === 'CARD') out.push({ ...base(r.observedAt), entity: 'CARD', field: 'card', value: { key: String(d.key), product: String(d.product), last4: (d.last4 as string) ?? null, anniversary: date(d.anniversary) } });
    else if (r.kind === 'TRACKER') out.push({ ...base(r.observedAt), entity: 'TRACKER', field: 'tracker', value: { cardKey: String(d.cardKey), name: String(d.name), usedCents: d.usedCents as number, totalCents: (d.totalCents as number) ?? null } });
    else if (r.kind === 'CREDIT') out.push({ ...base(r.observedAt), entity: 'CREDIT', field: 'credit', value: { cardKey: (d.cardKey as string) ?? null, last4: (d.last4 as string) ?? null, merchant: String(d.merchant), amountCents: d.amountCents as number, postedAt: date(d.postedAt) ?? r.observedAt } });
    else if (r.kind === 'ENROLLMENT') out.push({ ...base(r.observedAt), entity: 'ENROLLMENT', field: 'enrollment', value: { cardKey: String(d.cardKey), name: String(d.name), enrolled: d.enrolled as boolean } });
    else if (r.kind === 'OFFER')
      out.push({
        ...base(r.observedAt),
        entity: 'OFFER',
        field: 'offer',
        value: { cardKey: String(d.cardKey), program, externalKey: String(d.externalKey), merchant: String(d.merchant), title: String(d.title ?? `${d.merchant} offer`).slice(0, 240), spendCents: (d.spendCents as number) ?? null, rewardCents: (d.rewardCents as number) ?? null, percentBp: (d.percentBp as number) ?? null, capCents: (d.capCents as number) ?? null, expiresAt: date(d.expiresAt), state: d.state as OfferState },
      });
  }
  return out;
}

/** The record model for the platform's browser engine. */
export const BENEFIT_RECORDS = {
  validate: (raw: RawRecord[], now?: Date) => validateRecords(raw, now),
  normalize: (provider: string, raw: RawRecord[]) => normalizeRecords(provider, raw, `agent:${provider}`),
};

export abstract class BenefitConnector extends BaseConnector {
  constructor(provider: string, tier: Tier, allowedHosts: string[], actions: string[] = []) {
    super(provider, tier, ['CARD_BENEFITS', 'MERCHANT_OFFERS'], allowedHosts, undefined, actions);
  }
  validate(raw: RawRecord[], now: Date = new Date()): ValidationResult {
    return validateRecords(raw, now);
  }
  normalize(raw: RawRecord[], _ctx: Pick<ConnectorContext, 'now'>): BenefitObservation[] {
    return normalizeRecords(this.meta.provider, raw, `${this.meta.tier.toLowerCase()}:${this.meta.provider}`);
  }
}
