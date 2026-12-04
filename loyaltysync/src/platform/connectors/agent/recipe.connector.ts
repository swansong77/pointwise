// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * A browser-agent connector built from a recipe. The same recipe runs on one of two engines, chosen per provider:
 *   - HEADLESS: Chromium inside the service. The member's credential is in the vault; a saved session (cookies, also
 *     in the vault) is tried first; MFA only with a code the member typed into an approval; any CAPTCHA stops the run.
 *   - LOCAL: the member's own computer (sync-runner/). The service hands the run to the paired runner and waits; the
 *     runner opens the member's own browser profile, and the member signs in, answers MFA and completes any CAPTCHA
 *     there themselves. No password is stored anywhere for a LOCAL link.
 * Either way the governor decided first (consent, terms, caps, backoff), the records go through the service's own
 * validation and normalization, and every push-back is a signal, never something worked around.
 */
import { z } from 'zod';
import { Observation, RawRecord, SyncSignal, SyncSignalError } from '../../core/types';
import { BaseConnector } from '../sdk/base';
import { ActionResult, AuthState, ConnectInput, ConnectorAction, ConnectorContext, Engine, ValidationResult } from '../sdk/connector';
import { RecordModel } from './agent.connector';
import { BrowserSession, SessionFactory } from './browser';
import { StoredCookie } from './driver';
import { Recipe, RECORD_KINDS } from './recipe';
import { addOffer, ensureSignedIn, isSignedIn, pushBack, readPages } from './recipe-run';

export interface RunnerJobSpec {
  kind: 'READ' | 'ACTION';
  hintFields: string[];
  action?: ConnectorAction;
}

const SIGNALS = ['THROTTLED', 'ACCESS_DENIED', 'CAPTCHA', 'MFA_REQUIRED', 'RESTRICTED', 'SESSION_EXPIRED', 'LOGIN_FAILED', 'UNAVAILABLE'] as const;
const Primitive = z.union([z.string().max(500), z.number().finite(), z.boolean(), z.null()]);

/** What a runner may report: records of the recipe's kinds with plain values, or one signal. Nothing else is accepted. */
export const RunnerResultSchema = z.object({
  records: z.array(z.object({ kind: z.enum(RECORD_KINDS), data: z.record(z.string().max(40), Primitive) })).max(500).default([]),
  signal: z.enum(SIGNALS).nullable().default(null),
  message: z.string().max(300).nullable().default(null),
  /** the member signed in during this run (counted like a sign-in) */
  signedIn: z.boolean().default(false),
  /** ACTION jobs: the change showed on the page afterwards */
  confirmed: z.boolean().default(false),
  /** required recipe fields that were not found (the recipe needs teaching) */
  missing: z.array(z.string().max(80)).max(50).default([]),
});
export type RunnerResult = z.infer<typeof RunnerResultSchema>;

/** Hands one job to the tenant's paired runner and waits for the result (runner/runner.service.ts). */
export interface RunnerBridge {
  run(ctx: ConnectorContext, recipe: Recipe, spec: RunnerJobSpec): Promise<RunnerResult>;
}

interface Session {
  cookies: StoredCookie[];
  expiresAt: string | null;
}

export interface RecipeEngines {
  /** null when the service has no browser (agentDriver fetch): HEADLESS runs are refused */
  headless: SessionFactory | null;
  runner: RunnerBridge | null;
}

export class RecipeConnector extends BaseConnector {
  private readonly sessions = new WeakMap<ConnectorContext, BrowserSession>();

  constructor(
    readonly recipe: Recipe,
    private readonly model: RecordModel,
    kinds: string[],
    private readonly engines: RecipeEngines,
    private readonly permissions: Record<string, string> = {},
  ) {
    super(recipe.provider, 'AGENT', kinds, recipe.hosts, undefined, Object.keys(recipe.actions ?? {}));
    this.meta.engines = ['LOCAL', 'HEADLESS'];
    this.meta.defaultEngine = recipe.defaultEngine;
    this.meta.recipe = { name: recipe.name, verified: recipe.verified, source: recipe.source, prohibited: recipe.prohibited, termsNote: recipe.termsNote, method: recipe.method };
  }

  engineFor(ctx: Pick<ConnectorContext, 'engine'>): Engine {
    return ctx.engine ?? this.recipe.defaultEngine;
  }

  validate(raw: RawRecord[], now?: Date): ValidationResult {
    return this.model.validate(raw, now);
  }

  normalize(raw: RawRecord[]): Observation[] {
    return this.model.normalize(this.meta.provider, raw);
  }

  /**
   * LOCAL: consent (the member signs in in their own browser), plus the credential when the member asked PointWise Sync
   * to fill in their sign-in. HEADLESS: the credential goes into the vault.
   */
  async connect(ctx: ConnectorContext, input: ConnectInput): Promise<Record<string, string>> {
    if (this.engineFor(ctx) === 'LOCAL') {
      await ctx.saveRef('runner', 'local');
      if (!input.username || !input.password) return { runner: 'local' };
      const cred = await ctx.vault.put(ctx.tenantId, 'credential', JSON.stringify({ username: input.username, password: input.password }));
      await ctx.saveRef('credential', cred.ref);
      return { runner: 'local', credential: cred.ref };
    }
    if (!input.username || !input.password) throw new Error('A username and password are required');
    const cred = await ctx.vault.put(ctx.tenantId, 'credential', JSON.stringify({ username: input.username, password: input.password }));
    await ctx.saveRef('credential', cred.ref);
    return { credential: cred.ref };
  }

  async disconnect(ctx: ConnectorContext): Promise<void> {
    for (const [name, ref] of Object.entries(ctx.vaultRefs)) if (name !== 'runner' && name !== 'sessionExpiresAt') await ctx.vault.delete(ctx.tenantId, { ref }).catch(() => undefined);
  }

  private async session(ctx: ConnectorContext): Promise<BrowserSession> {
    let s = this.sessions.get(ctx);
    if (!s) {
      if (!this.engines.headless) throw new SyncSignalError('UNAVAILABLE', 'this service has no headless browser (set the AGENT_DRIVER to playwright, or use the local runner)');
      s = await this.engines.headless();
      this.sessions.set(ctx, s);
    }
    return s;
  }

  private bridge(): RunnerBridge {
    if (!this.engines.runner) throw new SyncSignalError('UNAVAILABLE', 'no local runner support in this service');
    return this.engines.runner;
  }

  async authenticate(ctx: ConnectorContext, step: AuthState['step']): Promise<AuthState> {
    // LOCAL: the runner's own browser profile is the session; sign-in, if needed, happens in the member's window
    if (this.engineFor(ctx) === 'LOCAL') return { step, sessionExpiresAt: null };
    const s = await this.session(ctx);
    if (step === 'SESSION') {
      if (!ctx.vaultRefs.session) throw new SyncSignalError('SESSION_EXPIRED', 'no stored session');
      const saved = JSON.parse(await ctx.vault.get(ctx.tenantId, { ref: ctx.vaultRefs.session })) as Session;
      await s.setCookies(saved.cookies);
      const snap = await s.goto(this.recipe.pages[0].url);
      const sig = pushBack(this.recipe, snap);
      if (sig) throw new SyncSignalError(sig, `${sig} at ${new URL(snap.url).pathname}`);
      if (!(await isSignedIn(s, this.recipe, snap))) {
        await ctx.audit('SESSION_REFRESH', 'EXPIRED');
        throw new SyncSignalError('SESSION_EXPIRED', 'session no longer accepted');
      }
      await ctx.audit('SESSION_REFRESH', 'REUSED');
      return { step, sessionExpiresAt: saved.expiresAt ? new Date(saved.expiresAt) : null };
    }
    if (step === 'REFRESH') throw new SyncSignalError('SESSION_EXPIRED', 'no refresh tokens for browser sessions');
    if (!ctx.vaultRefs.credential) throw new SyncSignalError('SESSION_EXPIRED', 'no credential');
    const credentials = JSON.parse(await ctx.vault.get(ctx.tenantId, { ref: ctx.vaultRefs.credential })) as { username: string; password: string };
    if (ctx.mfaCode) await ctx.audit('MFA', 'CODE_SUBMITTED');
    await ensureSignedIn(s, this.recipe, { credentials, mfaCode: ctx.mfaCode ?? null, askCode: ctx.askCode ?? null, onLogin: ctx.onLogin, now: ctx.now });
    await this.saveSession(ctx, s);
    return { step, sessionExpiresAt: null };
  }

  private async saveSession(ctx: ConnectorContext, s: BrowserSession) {
    const cookies = (await s.cookies()).filter((c) => this.recipe.hosts.some((h) => c.domain === h || c.domain.endsWith(`.${h}`) || h.endsWith(`.${c.domain}`)));
    const exp = cookies.map((c) => c.expires).filter((x): x is number => !!x);
    const saved: Session = { cookies, expiresAt: exp.length ? new Date(Math.min(...exp) * 1000).toISOString() : null };
    if (ctx.vaultRefs.session) await ctx.vault.rotate(ctx.tenantId, { ref: ctx.vaultRefs.session }, JSON.stringify(saved));
    else await ctx.saveRef('session', (await ctx.vault.put(ctx.tenantId, 'session', JSON.stringify(saved))).ref);
    if (saved.expiresAt) await ctx.saveRef('sessionExpiresAt', saved.expiresAt);
  }

  private async fromRunner(ctx: ConnectorContext, r: RunnerResult): Promise<RunnerResult> {
    if (r.signedIn) await ctx.onLogin(true);
    if (r.missing.length) await ctx.audit('RECIPE', 'INCOMPLETE', { missing: r.missing.slice(0, 10) });
    if (r.signal) throw new SyncSignalError(r.signal as SyncSignal, r.message ?? r.signal);
    return r;
  }

  async sync(ctx: ConnectorContext, _since: Date | null): Promise<RawRecord[]> {
    if (this.engineFor(ctx) === 'LOCAL') {
      const r = await this.fromRunner(ctx, await this.bridge().run(ctx, this.recipe, { kind: 'READ', hintFields: ctx.hintFields }));
      // the run's own clock: the runner's records are as of this run
      return r.records.map((x) => ({ kind: x.kind, data: Object.fromEntries(Object.entries(x.data).filter(([, v]) => v !== null)), observedAt: ctx.now }));
    }
    const s = await this.session(ctx);
    const out = await readPages(s, this.recipe, { hintFields: ctx.hintFields, now: ctx.now });
    if (out.missing.length) await ctx.audit('RECIPE', 'INCOMPLETE', { missing: out.missing.slice(0, 10) });
    await this.saveSession(ctx, s);
    return out.records;
  }

  async act(ctx: ConnectorContext, action: ConnectorAction): Promise<ActionResult> {
    if (!this.recipe.actions?.[action.type as 'ADD_OFFER']) throw new Error(`${this.meta.provider} has no ${action.type} action`);
    const permission = this.permissions[action.type];
    if (!permission || !ctx.permissions.includes(permission)) throw new Error(`The member has not allowed ${permission ?? action.type}`);
    let confirmed: boolean;
    if (this.engineFor(ctx) === 'LOCAL') confirmed = (await this.fromRunner(ctx, await this.bridge().run(ctx, this.recipe, { kind: 'ACTION', hintFields: [], action }))).confirmed;
    else confirmed = (await addOffer(await this.session(ctx), this.recipe, action.key, { now: ctx.now })).confirmed;
    await ctx.audit('ACTION', confirmed ? 'CONFIRMED' : 'NOT_CONFIRMED', { type: action.type, key: action.key });
    return { confirmed };
  }

  async release(ctx: ConnectorContext): Promise<void> {
    const s = this.sessions.get(ctx);
    this.sessions.delete(ctx);
    await s?.close().catch(() => undefined);
  }
}
