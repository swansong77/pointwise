import { Prisma } from '@prisma/client';
import { config } from '../config';
import { masterKey, seal, unwrapDataKey } from '../platform/vault/envelope';

/** Full account numbers are sealed with the tenant's data key; the API only ever returns the last four. */
export async function encryptForTenant(tx: Prisma.TransactionClient, tenantId: string, value: string): Promise<string> {
  const t = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { dataKeyEnc: true } });
  return seal(unwrapDataKey(masterKey(config().masterKey), t.dataKeyEnc, tenantId), Buffer.from(value, 'utf8'), `acct:${tenantId}`);
}
