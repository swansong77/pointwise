// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/** Connectors by provider and tier. The service registers them at start-up; nothing else constructs one. */
import { Tier } from '../../core/types';
import { IConnector } from './connector';

export class ConnectorRegistry {
  private readonly byKey = new Map<string, IConnector>();

  register(c: IConnector): this {
    const k = `${c.meta.provider}:${c.meta.tier}`;
    if (this.byKey.has(k)) throw new Error(`Connector ${k} registered twice`);
    if (c.meta.readOnly !== true) throw new Error(`Connector ${k} must be read-only`);
    this.byKey.set(k, c);
    return this;
  }

  /** registers or swaps a connector (an uploaded recipe replaces the starter without a restart) */
  replace(c: IConnector): this {
    if (c.meta.readOnly !== true) throw new Error(`Connector ${c.meta.provider} must be read-only`);
    this.byKey.set(`${c.meta.provider}:${c.meta.tier}`, c);
    return this;
  }

  get(provider: string, tier: Tier): IConnector | null {
    return this.byKey.get(`${provider}:${tier}`) ?? null;
  }

  list(): IConnector[] {
    return [...this.byKey.values()];
  }
}

export const CONNECTOR_REGISTRY = Symbol('CONNECTOR_REGISTRY');
