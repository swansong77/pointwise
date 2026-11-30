// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
import { Provider } from '@nestjs/common';
import { PlatformConfig as Config, CONFIG } from '../config';
import { PrismaService } from '../prisma.service';
import { HashiCorpVault } from './hashicorp.vault';
import { LocalEnvelopeVault, SealedStore } from './local-envelope.vault';
import { SECRET_VAULT, SecretVault } from './vault';

/** VaultSecret rows hold the sealed values for the local vault. */
export const prismaSealedStore = (prisma: PrismaService): SealedStore => ({
  async get(id) {
    const r = await prisma.vaultSecret.findUnique({ where: { id } });
    return r ? { tenantId: r.tenantId, sealed: r.sealed } : null;
  },
  async set(id, tenantId, sealed) {
    await prisma.vaultSecret.upsert({ where: { id }, create: { id, tenantId, sealed }, update: { sealed } });
  },
  async delete(id) {
    await prisma.vaultSecret.deleteMany({ where: { id } });
  },
});

export const vaultProvider: Provider = {
  provide: SECRET_VAULT,
  inject: [PrismaService, CONFIG],
  useFactory: (prisma: PrismaService, cfg: Config): SecretVault => {
    if (cfg.vault === 'hashicorp') {
      if (!cfg.hcv.addr || !cfg.hcv.token) throw new Error('LS_VAULT=hashicorp needs LS_HCV_ADDR and LS_HCV_TOKEN');
      return new HashiCorpVault(cfg.hcv.addr, cfg.hcv.token, cfg.hcv.mount);
    }
    return new LocalEnvelopeVault(
      prismaSealedStore(prisma),
      async (tenantId) => (await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { dataKeyEnc: true } })).dataKeyEnc,
      cfg.masterKey,
    );
  },
};
