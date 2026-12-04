// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * The connector contract. Every provider, whatever the tier, implements IConnector; the SyncService drives it and
 * the SyncGovernor decides whether it may run at all. A connector never decides to retry, never solves a CAPTCHA and
 * never bypasses MFA: it raises a SyncSignalError and stops.
 */
import { Observation, RawRecord, Tier } from '../../core/types';
import { AuthStep } from '../../safety/session';
import { SecretVault } from '../../vault/vault';

export interface ConnectorMeta {
  /** provider code (catalog) or, for mailboxes, GMAIL / OUTLOOK / FORWARDED */
  provider: string;
  tier: Tier;
  /** the program or card kinds it covers (service vocabulary) */
  kinds: string[];
  /** 0–100; defaults to the tier's reliability */
  reliability: number;
  /** hosts this connector may contact; anything else is refused */
  allowedHosts: string[];
  /** never writes on its own: reads, plus only the declared actions the member approved one by one */
  readOnly: true;
  /** write actions it can perform when approved (for example ADD_OFFER); empty for read-only connectors */
  actions: string[];
  /** recipe connectors: where the browser may run, and the recipe's default */
  engines?: Engine[];
  defaultEngine?: Engine;
  /** recipe connectors: whether the selectors were confirmed on the real site, and where they came from */
  recipe?: { name: string; verified: boolean; source: 'starter' | 'recorded'; prohibited: boolean; termsNote: string; method?: 'agent' | 'extension' | 'manual' };
}

/** Where a browser-agent run happens: in the member's own browser (local runner) or headless in the service. */
export type Engine = 'LOCAL' | 'HEADLESS';

export interface ConnectorContext {
  tenantId: string;
  linkId: string;
  memberId: string;
  username: string | null;
  vault: SecretVault;
  /** named references into the vault: credential, session, oauth */
  vaultRefs: Record<string, string>;
  /** persist a new or rotated reference on the link */
  saveRef(name: string, ref: string): Promise<void>;
  now: Date;
  /** fields a targeted refresh needs (empty = everything) */
  hintFields: string[];
  /** extra permissions the member granted on the consent page (for example ADD_OFFERS) */
  permissions: string[];
  /** a one-time code the member entered for an MFA approval */
  mfaCode?: string | null;
  /** recipe connectors: the engine for this run (the provider's policy, else the recipe's default) */
  engine?: Engine;
  /** headless browser runs: ask the member for a verification code while the session waits (the live MFA wait) */
  askCode?: (message: string) => Promise<string | null>;
  /** counts a sign-in attempt against the thresholds and the audit log */
  onLogin(ok: boolean): Promise<void>;
  audit(action: string, outcome: string, detail?: Record<string, unknown>): Promise<void>;
}

export interface ConnectInput {
  username?: string | null;
  /** AGENT tier only: kept in the vault, never stored on the link */
  password?: string | null;
  /** API / EMAIL tier: an OAuth authorization code and its PKCE verifier */
  code?: string | null;
  codeVerifier?: string | null;
  redirectUri?: string | null;
}


export interface AuthState {
  step: Exclude<AuthStep, 'NEEDS_MEMBER'>;
  sessionExpiresAt: Date | null;
}

export interface ValidationResult {
  ok: RawRecord[];
  rejected: Array<{ record: RawRecord; reason: string }>;
}

export interface IConnector {
  readonly meta: ConnectorMeta;
  /** store the credential, grant or session for a new link; returns vault refs to keep */
  connect(ctx: ConnectorContext, input: ConnectInput): Promise<Record<string, string>>;
  /** establish access using `step` (session → refresh → sign-in); throws SyncSignalError on push-back */
  authenticate(ctx: ConnectorContext, step: AuthState['step']): Promise<AuthState>;
  /** read only; `since` lets incremental sources skip what they already saw */
  sync(ctx: ConnectorContext, since: Date | null): Promise<RawRecord[]>;
  /** `now` is the run's clock (records observed after it are rejected) */
  validate(raw: RawRecord[], now?: Date): ValidationResult;
  normalize(raw: RawRecord[], ctx: Pick<ConnectorContext, 'now'>): Observation[];
  /** revoke what can be revoked and delete every vault entry */
  disconnect(ctx: ConnectorContext): Promise<void>;
  /** frees per-run resources (a browser); called whenever a run ends */
  release?(ctx: ConnectorContext): Promise<void>;
  /**
   * A write action the member approved (the only kind there is). Called by the service after a successful read, one
   * action at a time, under the action caps (safety/actions.ts). Throws SyncSignalError on any push-back.
   */
  act?(ctx: ConnectorContext, action: ConnectorAction): Promise<ActionResult>;
}

export interface ConnectorAction {
  type: string;
  /** the subject's key at the provider (for example an offer id) */
  key: string;
}

export interface ActionResult {
  /** the provider confirmed the change when the page was read again */
  confirmed: boolean;
  detail?: string;
}

/** Which auth steps exist for this link right now (from the vault refs), for the governor. */
export interface AuthAvailability {
  hasSession: boolean;
  sessionExpiresAt: Date | null;
  hasRefreshToken: boolean;
  loginAuthorized: boolean;
}
