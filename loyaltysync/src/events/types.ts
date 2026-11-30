/** LoyaltySync's events (on the platform contract, events/contract.ts). */
export type LoyaltyEventType = 'PointsUpdated' | 'StatusChanged' | 'CertificateAdded' | 'CertificateExpiring' | 'PointsExpiring' | 'TravelCreditExpiring';
export const EXPIRY_THRESHOLDS_DAYS = [90, 60, 30, 7] as const;

/** The event subject for a loyalty account. */
export const accountSubject = (a: { id: string; provider: string; programType: string; accountLast4: string | null }) => ({ id: a.id, kind: 'LOYALTY_ACCOUNT', provider: a.provider, type: a.programType, last4: a.accountLast4, label: null });
