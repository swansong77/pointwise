/**
 * Loyalty mail: the platform's read-only mailbox connector with PointWise's deterministic loyalty rules
 * (src/core/vendor/loyalty-email.ts). The same parser serves forwarded mail.
 */
import { emailRecord, gmailConnector as platformGmail, MailParser, outlookConnector as platformOutlook } from '../../platform/connectors/email/mailbox.connector';
import { Fetch } from '../../platform/connectors/sdk/http';
import { CertCategory, NormalizedObservation, RawRecord } from '../../core/types';
import { loyaltySenderDomains, parseLoyaltyEmail } from '../../core/vendor/loyalty-email';

export { emailRecord };

const CERT_MAP: Record<string, CertCategory> = { FREE_NIGHT: 'FREE_NIGHT', COMPANION: 'COMPANION', UPGRADE: 'UPGRADE' };

/** The vendored PointWise parser's observations, mapped to this service's normalized shape. */
export function normalizeEmail(raw: RawRecord[]): NormalizedObservation[] {
  const out: NormalizedObservation[] = [];
  for (const r of raw) {
    const p = parseLoyaltyEmail(String(r.data.fromDomain), String(r.data.subject ?? ''), String(r.data.text), r.observedAt);
    if (!p.program) continue;
    const provider = p.program.programCode;
    for (const o of p.observations) {
      const base = { provider, rule: `email:${o.rule}`, ruleConfidence: o.ruleConfidence, observedAt: o.observedAt };
      if (o.entity === 'ACCOUNT' && (o.field === 'balance' || o.field === 'pendingBalance' || o.field === 'lifetimePoints') && typeof o.value === 'number') out.push({ ...base, entity: 'ACCOUNT', field: o.field, value: o.value });
      else if (o.entity === 'ACCOUNT' && (o.field === 'expiresAt' || o.field === 'statusDeadline') && o.value instanceof Date) out.push({ ...base, entity: 'ACCOUNT', field: o.field, value: o.value });
      else if (o.entity === 'ACCOUNT' && o.field === 'statusLevel' && typeof o.value === 'string') out.push({ ...base, entity: 'ACCOUNT', field: 'statusLevel', value: o.value });
      else if (o.entity === 'STATUS') {
        const v = o.value as { level: string; expiresAt: Date | null };
        out.push({ ...base, entity: 'STATUS', field: 'status', value: { level: v.level, expiresAt: v.expiresAt } });
      } else if (o.entity === 'CERTIFICATE') {
        const v = o.value as { category: string; name: string; expiresAt: Date | null; quantity: number; pointCap: number | null };
        out.push({ ...base, entity: 'CERTIFICATE', field: 'certificate', value: { category: CERT_MAP[v.category] ?? 'OTHER', name: v.name, expiresAt: v.expiresAt, quantity: v.quantity, pointCap: v.pointCap, externalKey: `email:${r.data.messageId}` } });
      }
    }
  }
  return out;
}

export const LOYALTY_MAIL: MailParser = { senderDomains: loyaltySenderDomains, normalize: normalizeEmail };
const KINDS = ['AIRLINE', 'HOTEL', 'BANK', 'CASHBACK'];

export const gmailConnector = (id: string, secret: string, http: Fetch = fetch) => platformGmail(id, secret, LOYALTY_MAIL, KINDS, http);
export const outlookConnector = (id: string, secret: string, http: Fetch = fetch) => platformOutlook(id, secret, LOYALTY_MAIL, KINDS, http);
