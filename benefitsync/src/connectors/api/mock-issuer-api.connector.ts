/**
 * API tier, fixture issuer. No card issuer offers a public consumer API for benefits or offers today (aggregators are
 * paid and documented only), so this fictional one shows the mapping and drives the pipeline end to end.
 */
import { AuthState, ConnectInput, ConnectorContext } from '../../platform/connectors/sdk/connector';
import { Fetch, requestJson } from '../../platform/connectors/sdk/http';
import { OAuthConfig } from '../../platform/connectors/sdk/oauth';
import { oauthAuthenticate, oauthConnect } from '../../platform/connectors/sdk/oauth-base';
import { RawRecord } from '../../core/types';
import { BenefitConnector } from '../records';

export const MOCK_ISSUER_API = 'MOCK_ISSUER_API';

interface ApiCard {
  id: string;
  product: string;
  last4: string;
  anniversary?: string;
  credits: Array<{ name: string; usedCents: number; totalCents: number; enrolled?: boolean }>;
  offers: Array<{ id: string; merchant: string; title: string; spendCents?: number; rewardCents?: number; percentBp?: number; capCents?: number; expiresAt?: string; state: string }>;
}

export class MockIssuerApiConnector extends BenefitConnector {
  readonly oauth: OAuthConfig;
  private readonly tokens = new WeakMap<ConnectorContext, string>();

  constructor(
    private readonly base: string,
    private readonly http: Fetch = fetch,
    publicBase = base,
  ) {
    super(MOCK_ISSUER_API, 'API', [new URL(base).hostname]);
    this.oauth = { authorizeUrl: `${publicBase}/oauth/authorize`, tokenUrl: `${base}/oauth/token`, clientId: 'benefitsync-mock', scopes: ['cards.read', 'offers.read'] };
  }

  connect(ctx: ConnectorContext, input: ConnectInput) {
    return oauthConnect(this.http, this.oauth, ctx, input);
  }

  async authenticate(ctx: ConnectorContext, step: AuthState['step']): Promise<AuthState> {
    const r = await oauthAuthenticate(this.http, this.oauth, ctx, step);
    this.tokens.set(ctx, r.accessToken);
    return r.state;
  }

  async sync(ctx: ConnectorContext): Promise<RawRecord[]> {
    const url = `${this.base}/api/v1/cards`;
    this.assertHost(url);
    const cards = await requestJson<ApiCard[]>(this.http, url, { headers: { Authorization: `Bearer ${this.tokens.get(ctx) ?? ''}` } });
    const at = ctx.now;
    const out: RawRecord[] = [];
    for (const c of cards) {
      out.push({ kind: 'CARD', data: { key: c.id, product: c.product, last4: c.last4, anniversary: c.anniversary ?? null }, observedAt: at });
      for (const b of c.credits) {
        out.push({ kind: 'TRACKER', data: { cardKey: c.id, name: b.name, usedCents: b.usedCents, totalCents: b.totalCents }, observedAt: at });
        if (b.enrolled !== undefined) out.push({ kind: 'ENROLLMENT', data: { cardKey: c.id, name: b.name, enrolled: b.enrolled }, observedAt: at });
      }
      for (const o of c.offers) out.push({ kind: 'OFFER', data: { cardKey: c.id, externalKey: o.id, merchant: o.merchant, title: o.title, spendCents: o.spendCents, rewardCents: o.rewardCents, percentBp: o.percentBp, capCents: o.capCents, expiresAt: o.expiresAt ?? null, state: o.state }, observedAt: at });
    }
    return out;
  }
}
