/**
 * Generic API-tier connector: OAuth 2 (PKCE, read-only scopes) plus JSON endpoints that a subclass maps to the
 * standard records. No real loyalty program offers a public member API today, so the only concrete subclass shipped
 * is MockProgramApiConnector (tests and demos). A real one subclasses this after its terms are reviewed.
 */
import { ProgramKind, RawRecord } from '../../core/types';
import { AuthState, ConnectInput, ConnectorContext } from '../../platform/connectors/sdk/connector';
import { Fetch, requestJson } from '../../platform/connectors/sdk/http';
import { OAuthConfig } from '../../platform/connectors/sdk/oauth';
import { oauthAuthenticate, oauthConnect } from '../../platform/connectors/sdk/oauth-base';
import { LoyaltyConnector } from '../standard';

export abstract class OAuthApiConnector extends LoyaltyConnector {
  /** per run: connectors are shared, so the token belongs to the run's context */
  private readonly tokens = new WeakMap<ConnectorContext, string>();

  constructor(
    provider: string,
    kinds: ProgramKind[],
    readonly oauth: OAuthConfig,
    protected readonly apiBase: string,
    protected readonly http: Fetch = fetch,
  ) {
    super(provider, 'API', kinds, [new URL(apiBase).hostname, new URL(oauth.tokenUrl).hostname]);
  }

  connect(ctx: ConnectorContext, input: ConnectInput) {
    this.assertHost(this.oauth.tokenUrl);
    return oauthConnect(this.http, this.oauth, ctx, input);
  }

  async authenticate(ctx: ConnectorContext, step: AuthState['step']): Promise<AuthState> {
    const r = await oauthAuthenticate(this.http, this.oauth, ctx, step);
    this.tokens.set(ctx, r.accessToken);
    return r.state;
  }

  protected get<T>(ctx: ConnectorContext, path: string): Promise<T> {
    const url = `${this.apiBase.replace(/\/$/, '')}${path}`;
    this.assertHost(url);
    const token = this.tokens.get(ctx);
    if (!token) throw new Error('authenticate() first');
    return requestJson<T>(this.http, url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
  }

  abstract sync(ctx: ConnectorContext, since: Date | null): Promise<RawRecord[]>;
}
