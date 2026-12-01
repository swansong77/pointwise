// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * Agent tier engine: reads a member's own account pages in a browser, only when the operator has reviewed the
 * provider's terms and the member consented (both enforced by the governor before this runs).
 *
 * What it can do is fixed by construction: open pages on the script's hosts; submit the sign-in form; submit the MFA
 * form, only with a code the member typed; and perform a declared action (for example "add offer") only when the
 * member granted that permission and approved that one item. On any push-back (CAPTCHA, MFA, throttling, denial,
 * restriction) it stops and raises a signal; it never solves, waits out or works around one.
 * Credentials are read from the vault inside this process and are never logged or returned.
 */
import { Observation, RawRecord, SyncSignalError } from '../../core/types';
import { BaseConnector } from '../sdk/base';
import { ActionResult, AuthState, ConnectInput, ConnectorAction, ConnectorContext, ValidationResult } from '../sdk/connector';
import { detectSignal, DriverFactory, Page, PageDriver, StoredCookie } from './driver';

export interface SiteAction {
  /** the permission the member must have granted on the consent page */
  permission: string;
  /** the form the provider's own button posts to, for this item */
  formAction(key: string): string;
  fields(key: string): Record<string, string>;
  /** the page to read afterwards, and whether it shows the change */
  confirmPage(key: string): string;
  confirmed(page: Page, key: string): boolean;
}

export interface SiteScript {
  provider: string;
  hosts: string[];
  loginUrl: string;
  /** the URL the sign-in form posts to */
  loginAction: string;
  mfaAction?: string;
  usernameField: string;
  passwordField: string;
  mfaField?: string;
  /** pages to read, by hint field; the first one is always read */
  pages: Record<string, string>;
  /** true when the page shows the sign-in form (the session is gone) */
  isLoginPage(p: Page): boolean;
  extract(field: string, p: Page, observedAt: Date): RawRecord[];
  actions?: Record<string, SiteAction>;
}

/** How a service turns this script's records into observations. */
export interface RecordModel {
  validate(raw: RawRecord[], now?: Date): ValidationResult;
  normalize(provider: string, raw: RawRecord[]): Observation[];
}

interface Session {
  cookies: StoredCookie[];
  expiresAt: string | null;
}

export class BrowserAgentConnector extends BaseConnector {
  private readonly drivers = new WeakMap<ConnectorContext, PageDriver>();

  constructor(
    private readonly script: SiteScript,
    private readonly factory: DriverFactory,
    private readonly model: RecordModel,
    kinds: string[],
  ) {
    super(script.provider, 'AGENT', kinds, script.hosts, undefined, Object.keys(script.actions ?? {}));
  }

  validate(raw: RawRecord[], now?: Date): ValidationResult {
    return this.model.validate(raw, now);
  }

  normalize(raw: RawRecord[]): Observation[] {
    return this.model.normalize(this.meta.provider, raw);
  }

  async connect(ctx: ConnectorContext, input: ConnectInput): Promise<Record<string, string>> {
    if (!input.username || !input.password) throw new Error('A username and password are required');
    const cred = await ctx.vault.put(ctx.tenantId, 'credential', JSON.stringify({ username: input.username, password: input.password }));
    await ctx.saveRef('credential', cred.ref);
    return { credential: cred.ref };
  }

  private async driver(ctx: ConnectorContext): Promise<PageDriver> {
    let d = this.drivers.get(ctx);
    if (!d) {
      d = await this.factory();
      this.drivers.set(ctx, d);
    }
    return d;
  }

  private check(p: Page): void {
    this.assertHost(p.url);
    const hit = detectSignal(p);
    if (hit) throw new SyncSignalError(hit.signal, `${hit.signal} at ${new URL(p.url).pathname}: ${hit.evidence}`.slice(0, 400));
  }

  private async open(ctx: ConnectorContext, url: string): Promise<Page> {
    this.assertHost(url);
    const p = await (await this.driver(ctx)).goto(url);
    this.check(p);
    return p;
  }

  async authenticate(ctx: ConnectorContext, step: AuthState['step']): Promise<AuthState> {
    const d = await this.driver(ctx);
    const first = Object.values(this.script.pages)[0];
    if (step === 'SESSION') {
      if (!ctx.vaultRefs.session) throw new SyncSignalError('SESSION_EXPIRED', 'no stored session');
      const s = JSON.parse(await ctx.vault.get(ctx.tenantId, { ref: ctx.vaultRefs.session })) as Session;
      await d.setCookies(s.cookies);
      const p = await this.open(ctx, first);
      if (this.script.isLoginPage(p)) {
        await ctx.audit('SESSION_REFRESH', 'EXPIRED');
        throw new SyncSignalError('SESSION_EXPIRED', 'session no longer accepted');
      }
      await ctx.audit('SESSION_REFRESH', 'REUSED');
      return { step, sessionExpiresAt: s.expiresAt ? new Date(s.expiresAt) : null };
    }
    if (step === 'REFRESH') throw new SyncSignalError('SESSION_EXPIRED', 'no refresh tokens for browser sessions');
    // LOGIN: the member authorized it (consent + credential); counted against the thresholds by the caller
    if (!ctx.vaultRefs.credential) throw new SyncSignalError('SESSION_EXPIRED', 'no credential');
    const cred = JSON.parse(await ctx.vault.get(ctx.tenantId, { ref: ctx.vaultRefs.credential })) as { username: string; password: string };
    await this.open(ctx, this.script.loginUrl);
    this.assertHost(this.script.loginAction);
    let p = await d.submitForm(this.script.loginAction, { [this.script.usernameField]: cred.username, [this.script.passwordField]: cred.password });
    try {
      this.check(p);
    } catch (e) {
      const mfa = e instanceof SyncSignalError && e.signal === 'MFA_REQUIRED' && this.script.mfaAction && this.script.mfaField;
      // the member typed this code (into an approval, or into PointWise while this session waits): their own action
      const code = mfa ? (ctx.mfaCode ?? (ctx.askCode ? await ctx.askCode(`The program sent you a verification code. Enter it to finish signing in.`) : null)) : null;
      if (mfa && code) {
        this.assertHost(this.script.mfaAction!);
        p = await d.submitForm(this.script.mfaAction!, { [this.script.mfaField!]: code });
        await ctx.audit('MFA', 'CODE_SUBMITTED');
        this.check(p);
      } else throw e;
    }
    if (this.script.isLoginPage(p)) {
      await ctx.onLogin(false);
      throw new SyncSignalError('LOGIN_FAILED', 'sign-in was not accepted');
    }
    await ctx.onLogin(true);
    await this.saveSession(ctx, d);
    return { step, sessionExpiresAt: null };
  }

  private async saveSession(ctx: ConnectorContext, d: PageDriver) {
    const cookies = await d.cookies();
    const exp = cookies.map((c) => c.expires).filter((x): x is number => !!x);
    const s: Session = { cookies, expiresAt: exp.length ? new Date(Math.min(...exp) * 1000).toISOString() : null };
    if (ctx.vaultRefs.session) await ctx.vault.rotate(ctx.tenantId, { ref: ctx.vaultRefs.session }, JSON.stringify(s));
    else await ctx.saveRef('session', (await ctx.vault.put(ctx.tenantId, 'session', JSON.stringify(s))).ref);
    if (s.expiresAt) await ctx.saveRef('sessionExpiresAt', s.expiresAt);
  }

  /** Reads the pages. The browser stays open for approved actions; the service calls release() when the run ends. */
  async sync(ctx: ConnectorContext, _since: Date | null): Promise<RawRecord[]> {
    const names = Object.keys(this.script.pages);
    const fields = [names[0], ...names.slice(1).filter((f) => !ctx.hintFields.length || ctx.hintFields.includes(f))];
    const out: RawRecord[] = [];
    for (const f of fields) {
      const p = await this.open(ctx, this.script.pages[f]);
      if (this.script.isLoginPage(p)) throw new SyncSignalError('SESSION_EXPIRED', 'signed out during the run');
      out.push(...this.script.extract(f, p, ctx.now));
    }
    await this.saveSession(ctx, await this.driver(ctx));
    return out;
  }

  /** One approved action: only declared, only with the member's permission, confirmed by reading the page again. */
  async act(ctx: ConnectorContext, action: ConnectorAction): Promise<ActionResult> {
    const a = this.script.actions?.[action.type];
    if (!a) throw new Error(`${this.meta.provider} has no ${action.type} action`);
    if (!ctx.permissions.includes(a.permission)) throw new Error(`The member has not allowed ${a.permission}`);
    const url = a.formAction(action.key);
    this.assertHost(url);
    const d = await this.driver(ctx);
    const after = await d.submitForm(url, a.fields(action.key));
    this.check(after);
    if (this.script.isLoginPage(after)) throw new SyncSignalError('SESSION_EXPIRED', 'signed out during the action');
    const page = await this.open(ctx, a.confirmPage(action.key));
    const confirmed = a.confirmed(page, action.key);
    await ctx.audit('ACTION', confirmed ? 'CONFIRMED' : 'NOT_CONFIRMED', { type: action.type, key: action.key });
    return { confirmed };
  }

  async release(ctx: ConnectorContext): Promise<void> {
    const d = this.drivers.get(ctx);
    this.drivers.delete(ctx);
    await d?.close().catch(() => undefined);
  }
}
