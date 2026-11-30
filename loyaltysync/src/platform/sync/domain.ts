// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * The seam between the platform and a service. The platform runs links (governor, authentication, reading,
 * validation, normalization, scheduling, events); the service says what a link's activity is, where observations go,
 * which approved actions to perform after a read, and what its daily scan emits.
 */
import { Recipe } from '../connectors/agent/recipe';
import { RecordModel } from '../connectors/agent/agent.connector';
import { IConnector, ConnectorContext } from '../connectors/sdk/connector';
import { Observation, Tier } from '../core/types';
import { SyncSummary } from '../events/contract';
import { ActivityInput } from '../safety/activity';

export interface LinkRef {
  id: string;
  tenantId: string;
  memberId: string;
  provider: string;
  tier: Tier;
  permissions: string[];
}

export interface SinkContext {
  tenantId: string;
  memberId: string;
  linkId: string | null;
  tier: Tier;
  reliability: number;
  now: Date;
}

export interface ConsentExtra {
  permission: string;
  /** shown as an extra, optional checkbox on the connect page */
  text: string;
  /** only for connectors that declare this action */
  action: string;
}

export interface SyncDomain {
  activityFor(link: LinkRef, now: Date): Promise<ActivityInput>;
  apply(ctx: SinkContext, obs: Observation[]): Promise<{ changes: number }>;
  /** after a successful read: perform approved actions (stops on the first push-back by throwing) */
  afterRead?(link: LinkRef, connector: IConnector, ctx: ConnectorContext, now: Date): Promise<{ actions: number }>;
  /** once a day from the worker: expiry and reset events */
  dailyScan?(now: Date): Promise<number>;
  /** fictional fixture providers whose terms need no review */
  fixturePolicies?: Array<{ provider: string; tier: Tier }>;
  consentExtras?: ConsentExtra[];
  /**
   * The link's state after a successful run, from the warehouse (not only this run's pages, so a targeted refresh
   * that read one page does not look like a change). Hashed into the run's SyncResult.
   */
  summarize?(link: LinkRef): Promise<(SyncSummary & { accountId: string | null }) | null>;
  /** recipe connectors (connectors/agent/recipe.ts): where the starters are, and how their records are read */
  recipes?: RecipeHook;
}

export interface RecipeHook {
  /** a folder of *.json starter recipes for this service */
  dir: string;
  model: RecordModel;
  /** the program or card kinds a recipe's connector covers */
  kinds(recipe: Recipe): string[];
  /** action → the permission the member must grant (for example ADD_OFFER → ADD_OFFERS) */
  permissions?: Record<string, string>;
  /** recipes built at start-up (the fictional fixture site, whose address depends on the configuration) */
  fixtures?(): Recipe[];
  /** the same recipe as the member's own computer sees it (a fixture site published on another address) */
  forRunner?(recipe: Recipe): Recipe;
}

export const SYNC_DOMAIN = Symbol('SYNC_DOMAIN');
