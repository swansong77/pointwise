// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * BaseConnector: metadata, the host allow-list and vault clean-up. A service's own base class adds its record
 * kinds and how they are validated and normalized.
 */
import { Observation, RawRecord, Tier, TIER_RELIABILITY } from '../../core/types';
import { AuthState, ConnectInput, ConnectorContext, ConnectorMeta, IConnector, ValidationResult } from './connector';

export abstract class BaseConnector implements IConnector {
  readonly meta: ConnectorMeta;

  constructor(provider: string, tier: Tier, kinds: string[], allowedHosts: string[], reliability?: number, actions: string[] = []) {
    this.meta = { provider, tier, kinds, allowedHosts, reliability: reliability ?? TIER_RELIABILITY[tier], readOnly: true, actions };
  }

  abstract connect(ctx: ConnectorContext, input: ConnectInput): Promise<Record<string, string>>;
  abstract authenticate(ctx: ConnectorContext, step: AuthState['step']): Promise<AuthState>;
  abstract sync(ctx: ConnectorContext, since: Date | null): Promise<RawRecord[]>;

  abstract validate(raw: RawRecord[], now?: Date): ValidationResult;
  abstract normalize(raw: RawRecord[], ctx: Pick<ConnectorContext, 'now'>): Observation[];

  async disconnect(ctx: ConnectorContext): Promise<void> {
    for (const ref of Object.values(ctx.vaultRefs)) await ctx.vault.delete(ctx.tenantId, { ref }).catch(() => undefined);
  }

  /** guard for every outbound request */
  protected assertHost(url: string): void {
    const host = new URL(url).hostname.toLowerCase();
    if (!this.meta.allowedHosts.some((h) => host === h || host.endsWith(`.${h}`))) throw new Error(`Host ${host} is not allowed for ${this.meta.provider}`);
  }
}
