/** BenefitSync's vocabulary on top of the shared platform types. */
export * from '../platform/core/types';
import { Observation } from '../platform/core/types';

export type Schedule = 'MONTHLY' | 'QUARTERLY' | 'SEMIANNUAL' | 'ANNUAL' | 'CARDMEMBER_YEAR' | 'ONE_TIME';
export type OfferProgram = 'AMEX_OFFERS' | 'CHASE_OFFERS' | 'CITI_MERCHANT_OFFERS' | 'BANKAMERIDEALS' | 'CAPITAL_ONE_OFFERS' | 'WELLS_FARGO_DEALS' | 'OTHER';
export type OfferState = 'AVAILABLE' | 'ADDED' | 'USED' | 'EXPIRED' | 'REMOVED';

export interface CardFact {
  key: string;
  product: string;
  last4?: string | null;
  anniversary?: Date | null;
}

/**
 * What BenefitSync connectors produce:
 *   CARD      a card on the account (product decides which benefits exist)
 *   TRACKER   the issuer's own "used $X of $Y" for a benefit this period (absolute)
 *   CREDIT    one statement credit posted (adds to the period)
 *   ENROLLMENT whether a benefit that needs enrollment is enrolled
 *   OFFER     a merchant offer and its state on that card
 */
export type BenefitField =
  | { entity: 'CARD'; field: 'card'; value: CardFact }
  | { entity: 'TRACKER'; field: 'tracker'; value: { cardKey: string | null; last4?: string | null; name: string; usedCents: number; totalCents?: number | null } }
  | { entity: 'CREDIT'; field: 'credit'; value: { cardKey: string | null; last4?: string | null; merchant: string; amountCents: number; postedAt: Date } }
  | { entity: 'ENROLLMENT'; field: 'enrollment'; value: { cardKey: string | null; last4?: string | null; name: string; enrolled: boolean } }
  | {
      entity: 'OFFER';
      field: 'offer';
      value: { cardKey: string | null; last4?: string | null; program: OfferProgram; externalKey: string; merchant: string; title: string; spendCents?: number | null; rewardCents?: number | null; percentBp?: number | null; capCents?: number | null; expiresAt?: Date | null; state: OfferState };
    };

export type BenefitObservation = BenefitField & Omit<Observation, 'entity' | 'field' | 'value'>;
