/**
 * LoyaltySync's record kinds (BALANCE, STATUS, CERTIFICATE, CASHBACK), their validation and normalization, and the
 * base class loyalty connectors share. The engine underneath (host allow-list, vault clean-up) is the platform's.
 */
import { BaseConnector } from '../platform/connectors/sdk/base';
import { ConnectorContext, ValidationResult } from '../platform/connectors/sdk/connector';
import { CertCategory, NormalizedObservation, ProgramKind, RawRecord, Tier } from '../core/types';

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const asDate = (v: unknown): Date | null => {
  if (v === null || v === undefined || v === '') return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
};
const CERT_CATEGORIES: CertCategory[] = ['FREE_NIGHT', 'COMPANION', 'UPGRADE', 'TRAVEL_CREDIT', 'ECREDIT', 'TRAVEL_BANK', 'OTHER'];
/** dates outside this range are almost certainly a parsing or unit error */
const MIN_YEAR = 2000;
const MAX_YEARS_AHEAD = 30;
const MAX_POINTS = 2_000_000_000;

export function validateStandard(raw: RawRecord[], now: Date): ValidationResult {
  const ok: RawRecord[] = [];
  const rejected: ValidationResult['rejected'] = [];
  const badDate = (v: unknown) => {
    if (v === null || v === undefined || v === '') return false;
    const d = asDate(v);
    return !d || d.getUTCFullYear() < MIN_YEAR || d.getUTCFullYear() > now.getUTCFullYear() + MAX_YEARS_AHEAD;
  };
  for (const r of raw) {
    const d = r.data;
    let reason: string | null = null;
    if (r.observedAt.getTime() > now.getTime() + 5 * 60_000) reason = 'observed in the future';
    else if (r.kind === 'BALANCE') {
      if (!isNum(d.balance) || d.balance < 0 || d.balance > MAX_POINTS || !Number.isInteger(d.balance)) reason = 'balance must be a whole, non-negative number';
      else if (d.pending !== undefined && d.pending !== null && (!isNum(d.pending) || d.pending < 0)) reason = 'pending must be non-negative';
      else if (badDate(d.expiresAt)) reason = 'expiry date out of range';
    } else if (r.kind === 'STATUS') {
      if (typeof d.level !== 'string' || !d.level.trim() || d.level.length > 60) reason = 'status level missing';
      else if (badDate(d.validThrough)) reason = 'status date out of range';
    } else if (r.kind === 'CERTIFICATE') {
      if (!CERT_CATEGORIES.includes(d.category as CertCategory)) reason = 'unknown certificate category';
      else if (typeof d.name !== 'string' || !d.name.trim()) reason = 'certificate name missing';
      else if (badDate(d.expiresAt)) reason = 'certificate expiry out of range';
      else if (d.quantity !== undefined && (!isNum(d.quantity) || d.quantity < 1)) reason = 'quantity must be at least 1';
    } else if (r.kind === 'CARD') {
      if (typeof d.cardName !== 'string' || !d.cardName.trim()) reason = 'card name missing';
      else if (!isNum(d.balance) || d.balance < 0 || d.balance > MAX_POINTS || !Number.isInteger(d.balance)) reason = 'card balance must be a whole, non-negative number';
      else if (d.pending !== undefined && d.pending !== null && (!isNum(d.pending) || d.pending < 0)) reason = 'card pending balance must be non-negative';
    } else if (r.kind === 'CASHBACK') {
      if (!isNum(d.balanceCents) || d.balanceCents < 0) reason = 'cash-back balance must be non-negative';
    } else if (r.kind !== 'EMAIL_TEXT') reason = `unknown record kind ${r.kind}`;
    if (reason) rejected.push({ record: r, reason });
    else ok.push(r);
  }
  return { ok, rejected };
}

export function normalizeStandard(provider: string, raw: RawRecord[], rule: string, confidence = 95): NormalizedObservation[] {
  const out: NormalizedObservation[] = [];
  const base = (observedAt: Date) => ({ provider, rule, ruleConfidence: confidence, observedAt });
  for (const r of raw) {
    const d = r.data;
    if (r.kind === 'BALANCE') {
      out.push({ ...base(r.observedAt), entity: 'ACCOUNT', field: 'balance', value: d.balance as number });
      if (isNum(d.pending)) out.push({ ...base(r.observedAt), entity: 'ACCOUNT', field: 'pendingBalance', value: d.pending });
      if (isNum(d.lifetime)) out.push({ ...base(r.observedAt), entity: 'ACCOUNT', field: 'lifetimePoints', value: d.lifetime });
      const exp = asDate(d.expiresAt);
      if (exp) out.push({ ...base(r.observedAt), entity: 'ACCOUNT', field: 'expiresAt', value: exp });
      if (typeof d.accountNumber === 'string' && d.accountNumber.trim()) out.push({ ...base(r.observedAt), entity: 'ACCOUNT', field: 'accountNumber', value: d.accountNumber.trim() });
    } else if (r.kind === 'STATUS') {
      const until = asDate(d.validThrough);
      out.push({ ...base(r.observedAt), entity: 'ACCOUNT', field: 'statusLevel', value: String(d.level).trim() });
      if (until) out.push({ ...base(r.observedAt), entity: 'ACCOUNT', field: 'statusDeadline', value: until });
      out.push({ ...base(r.observedAt), entity: 'STATUS', field: 'status', value: { level: String(d.level).trim(), expiresAt: until, progress: isNum(d.progress) ? d.progress : null, required: isNum(d.required) ? d.required : null } });
    } else if (r.kind === 'CERTIFICATE') {
      out.push({
        ...base(r.observedAt),
        entity: 'CERTIFICATE',
        field: 'certificate',
        value: {
          category: d.category as CertCategory,
          name: String(d.name).trim(),
          expiresAt: asDate(d.expiresAt),
          quantity: isNum(d.quantity) ? d.quantity : 1,
          valueCents: isNum(d.valueCents) ? d.valueCents : null,
          pointCap: isNum(d.pointCap) ? d.pointCap : null,
          externalKey: typeof d.externalKey === 'string' ? d.externalKey : undefined,
        },
      });
    } else if (r.kind === 'CARD') {
      const cardName = String(d.cardName).trim();
      const rawLast4 = typeof d.last4 === 'string' ? d.last4.match(/(\d{4,5})$/)?.[1] ?? null : null;
      const externalKey = typeof d.externalKey === 'string' && d.externalKey.trim()
        ? d.externalKey.trim().slice(0, 120)
        : rawLast4
          ? `card:${rawLast4}`
          : `name:${cardName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'unknown'}`;
      out.push({
        ...base(r.observedAt),
        entity: 'SUB_ACCOUNT',
        field: 'cardBalance',
        value: {
          externalKey,
          subType: 'CARD',
          label: cardName.slice(0, 120),
          last4: rawLast4,
          balance: d.balance as number,
          pendingBalance: isNum(d.pending) ? d.pending : null,
          status: typeof d.status === 'string' ? d.status : 'ACTIVE',
        },
      });
    } else if (r.kind === 'CASHBACK') {
      out.push({ ...base(r.observedAt), entity: 'CASHBACK', field: 'cashback', value: { balanceCents: d.balanceCents as number, pendingCents: isNum(d.pendingCents) ? d.pendingCents : undefined, lifetimeCents: isNum(d.lifetimeCents) ? d.lifetimeCents : undefined, expiresAt: asDate(d.expiresAt) } });
    }
  }
  return out;
}

/** The record model for the platform's browser engine. */
export const LOYALTY_RECORDS = {
  validate: (raw: RawRecord[], now: Date = new Date()) => validateStandard(raw, now),
  normalize: (provider: string, raw: RawRecord[]) => normalizeStandard(provider, raw, `agent:${provider}`),
};

export abstract class LoyaltyConnector extends BaseConnector {
  constructor(provider: string, tier: Tier, kinds: ProgramKind[], allowedHosts: string[], reliability?: number) {
    super(provider, tier, kinds, allowedHosts, reliability);
  }

  validate(raw: RawRecord[], now: Date = new Date()): ValidationResult {
    return validateStandard(raw, now);
  }

  normalize(raw: RawRecord[], _ctx: Pick<ConnectorContext, 'now'>): NormalizedObservation[] {
    return normalizeStandard(this.meta.provider, raw, `${this.meta.tier.toLowerCase()}:${this.meta.provider}`);
  }
}
