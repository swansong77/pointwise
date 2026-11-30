import { FailureKind } from '../domain/offer-sync-plan';
import { InvItem } from '../domain/offer-snapshot-diff';

/**
 * The connector contract for sources PointWise reads WITHOUT signing in anywhere. PointWise holds no issuer
 * credentials and makes no issuer sign-ins: automated reading and member-approved adding live in the separate
 * BenefitSync service (docs/benefitsync-architecture.md), whose results arrive as signed events. What is left here is
 * the in-process mock issuer (tests and demos); the extension, email and manual paste feed the same funnel.
 */
export interface InventoryResult {
  items: InvItem[];
  /** card labels the issuer shows for the account, e.g. last four digits (used to link offers to wallet cards) */
  cards: Array<{ cardKey: string; label: string; lastFour: string | null }>;
}

export type EnrollOutcome = 'SUCCESS' | 'ALREADY_ADDED' | 'FAILURE' | 'PARTIAL';

export interface EnrollRequest {
  externalId: string;
  cardKey: string;
}

export interface EnrollResponse {
  externalId: string;
  cardKey: string;
  outcome: EnrollOutcome;
  message?: string;
}

export interface ConnectorContext {
  accountId: string;
  /** the account's label, never a credential */
  accountLabel: string;
  /** public offers page of the issuer (Issuer.offersUrl), when known */
  offersUrl: string | null;
}

export interface OfferConnector {
  id: string;
  /** issuer names this connector serves (matched case-insensitively against Issuer.name and aliases) */
  issuers: string[];
  /** false = never checked against a real site */
  verified: boolean;
  canEnroll: boolean;
  fetchInventory(ctx: ConnectorContext): Promise<InventoryResult>;
  /** the result is verified by reading the inventory again */
  enroll(req: EnrollRequest, ctx: ConnectorContext): Promise<EnrollResponse>;
  healthCheck(ctx: ConnectorContext): Promise<{ ok: boolean; message: string }>;
}

/** A failure a connector reports; the sync pipeline maps its kind to health, retry and lock. */
export class ConnectorError extends Error {
  constructor(
    public readonly kind: FailureKind,
    message: string,
  ) {
    super(message);
  }
}

export class ConnectorRegistry {
  private readonly byId = new Map<string, OfferConnector>();
  register(c: OfferConnector): this {
    this.byId.set(c.id, c);
    return this;
  }
  get(id: string): OfferConnector | undefined {
    return this.byId.get(id);
  }
  /** the connector serving an issuer, or undefined */
  forIssuer(name: string): OfferConnector | undefined {
    const n = name.trim().toLowerCase();
    return [...this.byId.values()].find((c) => c.id !== 'mock' && c.issuers.some((i) => i.toLowerCase() === n));
  }
  list(): Array<{ id: string; issuers: string[]; verified: boolean; canEnroll: boolean }> {
    return [...this.byId.values()].map((c) => ({ id: c.id, issuers: c.issuers, verified: c.verified, canEnroll: c.canEnroll }));
  }
}
