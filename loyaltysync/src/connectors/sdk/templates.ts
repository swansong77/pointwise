/**
 * Templates per program family. Each sets the kinds it covers and any unit handling; a new provider subclasses one
 * and supplies only how to authenticate and how to read (see docs/loyaltysync-connector-sdk.md).
 */
import { NormalizedObservation, ProgramKind, RawRecord, Tier } from '../../core/types';
import { ConnectorContext, ValidationResult } from '../../platform/connectors/sdk/connector';
import { LoyaltyConnector, normalizeStandard, validateStandard } from '../standard';

abstract class Template extends LoyaltyConnector {
  constructor(provider: string, tier: Tier, allowedHosts: string[], kinds: ProgramKind[], reliability?: number) {
    super(provider, tier, kinds, allowedHosts, reliability);
  }
}

export abstract class AirlineConnector extends Template {
  constructor(provider: string, tier: Tier, allowedHosts: string[], reliability?: number) {
    super(provider, tier, allowedHosts, ['AIRLINE'], reliability);
  }
}

export abstract class HotelConnector extends Template {
  constructor(provider: string, tier: Tier, allowedHosts: string[], reliability?: number) {
    super(provider, tier, allowedHosts, ['HOTEL'], reliability);
  }
}

export abstract class FinancialRewardsConnector extends Template {
  constructor(provider: string, tier: Tier, allowedHosts: string[], reliability?: number) {
    super(provider, tier, allowedHosts, ['BANK'], reliability);
  }
}

export abstract class MerchantConnector extends Template {
  constructor(provider: string, tier: Tier, allowedHosts: string[], kinds: ProgramKind[] = ['MERCHANT', 'DINING', 'GAS', 'ENTERTAINMENT'], reliability?: number) {
    super(provider, tier, allowedHosts, kinds, reliability);
  }
}

/**
 * Cash back: sites report dollars. A BALANCE record in dollars (`balanceDollars`) becomes a CASHBACK record in cents,
 * so the warehouse never has to guess the unit.
 */
export abstract class CashbackConnector extends Template {
  constructor(provider: string, tier: Tier, allowedHosts: string[], reliability?: number) {
    super(provider, tier, allowedHosts, ['CASHBACK'], reliability);
  }

  static toCents(dollars: unknown): number | null {
    const n = typeof dollars === 'number' ? dollars : typeof dollars === 'string' ? Number(dollars.replace(/[$,\s]/g, '')) : NaN;
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
  }

  /** BALANCE in dollars → CASHBACK in cents, before validation and normalization */
  static convert(raw: RawRecord[]): RawRecord[] {
    return raw.map((r) => {
      if (r.kind !== 'BALANCE' || r.data.balanceDollars === undefined) return r;
      const cents = CashbackConnector.toCents(r.data.balanceDollars);
      return { ...r, kind: 'CASHBACK', data: { balanceCents: cents ?? -1, pendingCents: CashbackConnector.toCents(r.data.pendingDollars) ?? undefined, lifetimeCents: CashbackConnector.toCents(r.data.lifetimeDollars) ?? undefined, expiresAt: r.data.expiresAt } };
    });
  }

  override validate(raw: RawRecord[], now: Date = new Date()): ValidationResult {
    return validateStandard(CashbackConnector.convert(raw), now);
  }

  override normalize(raw: RawRecord[], _ctx: Pick<ConnectorContext, 'now'>): NormalizedObservation[] {
    return normalizeStandard(this.meta.provider, CashbackConnector.convert(raw), `${this.meta.tier.toLowerCase()}:${this.meta.provider}`);
  }
}
