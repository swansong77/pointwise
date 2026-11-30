import { SecretVault } from '../../src/platform/vault/vault';
import { ConnectorContext } from '../../src/platform/connectors/sdk/connector';
import { masterKey, newWrappedDataKey } from '../../src/platform/vault/envelope';
import { LocalEnvelopeVault, MemorySealedStore } from '../../src/platform/vault/local-envelope.vault';

const MASTER = 'unit-test-master-key-0123456789abcdef0123';

export function testVault() {
  const k = newWrappedDataKey(masterKey(MASTER), 't1');
  return new LocalEnvelopeVault(new MemorySealedStore(), async () => k, MASTER);
}

export interface Recorded {
  logins: boolean[];
  audits: Array<[string, string]>;
}

export function testContext(vault: SecretVault = testVault(), over: Partial<ConnectorContext> = {}): ConnectorContext & { rec: Recorded } {
  const rec: Recorded = { logins: [], audits: [] };
  const ctx: ConnectorContext & { rec: Recorded } = {
    tenantId: 't1',
    linkId: 'l1',
    memberId: 'm1',
    username: null,
    vault,
    vaultRefs: {},
    saveRef: async (name, ref) => {
      ctx.vaultRefs[name] = ref;
    },
    now: new Date(),
    hintFields: [],
    permissions: [],
    onLogin: async (ok) => {
      rec.logins.push(ok);
    },
    audit: async (a, o) => {
      rec.audits.push([a, o]);
    },
    rec,
    ...over,
  };
  return ctx;
}
