/** LoyaltySync's vocabulary on top of the shared platform types. */
export * from '../platform/core/types';
import { Observation } from '../platform/core/types';

export type ProgramKind = 'AIRLINE' | 'HOTEL' | 'BANK' | 'CASHBACK' | 'MERCHANT' | 'GAS' | 'DINING' | 'ENTERTAINMENT' | 'CAR_RENTAL' | 'OTHER';
export type CertCategory = 'FREE_NIGHT' | 'COMPANION' | 'UPGRADE' | 'TRAVEL_CREDIT' | 'ECREDIT' | 'TRAVEL_BANK' | 'OTHER';

/**
 * What every loyalty connector produces after normalize(): one typed fact about one account. The field names match
 * PointWise's ParsedObservation so a tenant can feed them to its own ingest without translation.
 */
export type NormalizedField =
  | { entity: 'ACCOUNT'; field: 'balance' | 'pendingBalance' | 'lifetimePoints'; value: number }
  | { entity: 'ACCOUNT'; field: 'statusLevel'; value: string }
  | { entity: 'ACCOUNT'; field: 'expiresAt' | 'statusDeadline'; value: Date }
  | { entity: 'ACCOUNT'; field: 'accountNumber'; value: string }
  | { entity: 'STATUS'; field: 'status'; value: { level: string; expiresAt: Date | null; progress?: number | null; required?: number | null } }
  | { entity: 'CERTIFICATE'; field: 'certificate'; value: { category: CertCategory; name: string; expiresAt: Date | null; quantity: number; valueCents?: number | null; pointCap?: number | null; externalKey?: string } }
  | { entity: 'SUB_ACCOUNT'; field: 'cardBalance'; value: { externalKey: string; subType: 'CARD' | 'SUB_POOL'; label: string; last4: string | null; balance: number; pendingBalance?: number | null; status?: string } }
  | { entity: 'CASHBACK'; field: 'cashback'; value: { balanceCents: number; pendingCents?: number; lifetimeCents?: number; expiresAt?: Date | null } };

export type NormalizedObservation = NormalizedField & Omit<Observation, 'entity' | 'field' | 'value'>;
