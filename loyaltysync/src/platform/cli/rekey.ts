// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * Moves a sync service's data to new keys (see vault/rekey.ts). deploy/migrate.sh runs it on the new server, with the
 * service stopped, before the service first starts there:
 *
 *   docker compose run --rm --no-deps -e REKEY_OLD_MASTER_KEY -e REKEY_OLD_TENANT_KEY -e REKEY_OLD_ADMIN_KEY \
 *     loyaltysync node dist/platform/cli/rekey.js LS
 *
 * The new values are the service's own settings (<prefix>_MASTER_KEY, _BOOTSTRAP_TENANT_KEY, _BOOTSTRAP_WEBHOOK_SECRET,
 * _ADMIN_KEY); the old ones come from REKEY_OLD_*. It runs in one transaction and is safe to run again. It prints a JSON
 * summary with counts only, never a key.
 */
import { PrismaClient } from '@prisma/client';
import { rekey, RekeyDb } from '../vault/rekey';

async function main() {
  const prefix = process.argv[2];
  if (!prefix || !/^[A-Z]{2,8}$/.test(prefix)) throw new Error('usage: node dist/platform/cli/rekey.js <service prefix, e.g. LS or BS>');
  const env = (k: string) => process.env[k] || undefined;
  const oldMasterKey = env('REKEY_OLD_MASTER_KEY');
  const newMasterKey = env(`${prefix}_MASTER_KEY`);
  if (!oldMasterKey || !newMasterKey) throw new Error(`REKEY_OLD_MASTER_KEY and ${prefix}_MASTER_KEY must both be set`);
  const prisma = new PrismaClient();
  try {
    const summary = await prisma.$transaction(
      (tx) =>
        rekey(tx as unknown as RekeyDb, {
          oldMasterKey,
          newMasterKey,
          oldTenantKey: env('REKEY_OLD_TENANT_KEY'),
          newTenantKey: env(`${prefix}_BOOTSTRAP_TENANT_KEY`),
          newWebhookSecret: env(`${prefix}_BOOTSTRAP_WEBHOOK_SECRET`),
          oldAdminKey: env('REKEY_OLD_ADMIN_KEY'),
          newAdminKey: env(`${prefix}_ADMIN_KEY`),
          bootstrapLabel: `bootstrap (${prefix}_BOOTSTRAP_TENANT_KEY)`,
        }),
      { timeout: 120_000 },
    );
    console.log(JSON.stringify({ ok: true, ...summary }));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e: Error) => {
  console.error(JSON.stringify({ ok: false, error: e.message }));
  process.exit(1);
});
