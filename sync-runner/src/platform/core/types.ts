// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * sync-platform: the vocabulary every sync service shares. Plain types, no framework imports.
 * A service adds its own observation shapes (loyalty fields, benefit usage, offers) on top of Observation.
 */
export type Tier = 'API' | 'EMAIL' | 'AGENT';
export type Frequency = 'HIGH' | 'MEDIUM' | 'LOW';
export type Risk = 'LOW' | 'MEDIUM' | 'HIGH';

/** One typed fact about one subject (an account, a card, an offer) from one provider. */
export interface Observation<E extends string = string, F extends string = string> {
  provider: string;
  entity: E;
  field: F;
  value: unknown;
  /** the rule or API field that produced it */
  rule: string;
  /** 0–100, how sure the parser is (separate from the tier's reliability) */
  ruleConfidence: number;
  observedAt: Date;
}

/** Raw output of sync(): opaque to the framework, interpreted by the same connector's validate/normalize. */
export interface RawRecord {
  kind: string;
  data: Record<string, unknown>;
  observedAt: Date;
}

/** Signals a connector raises instead of fighting a site. The governor turns them into backoff or approvals. */
export type SyncSignal = 'THROTTLED' | 'ACCESS_DENIED' | 'CAPTCHA' | 'MFA_REQUIRED' | 'RESTRICTED' | 'SESSION_EXPIRED' | 'LOGIN_FAILED' | 'UNAVAILABLE';

export class SyncSignalError extends Error {
  constructor(
    readonly signal: SyncSignal,
    message?: string,
  ) {
    super(message ?? signal);
  }
}

/** Default reliability per tier, on the 0–100 scale tenants use for provenance. */
export const TIER_RELIABILITY: Record<Tier, number> = { API: 100, EMAIL: 80, AGENT: 70 };

/** A service's provider catalog (data): name, kind and default sync frequency per provider code. */
export interface ProviderInfo {
  code: string;
  name: string;
  kind: string;
  frequency: Frequency;
}

export interface ProviderCatalog {
  info(code: string): ProviderInfo;
  list(): ProviderInfo[];
}

export const PROVIDER_CATALOG = Symbol('PROVIDER_CATALOG');

export function catalogOf(list: ProviderInfo[]): ProviderCatalog {
  const by = new Map(list.map((p) => [p.code, p]));
  return { info: (code) => by.get(code) ?? { code, name: code, kind: 'OTHER', frequency: 'LOW' }, list: () => list };
}
