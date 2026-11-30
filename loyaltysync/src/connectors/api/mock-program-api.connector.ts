/**
 * A fixture provider with an OAuth API, served by test/mock-site. It shows how a real API connector maps responses
 * to records, and lets the whole pipeline run end to end without touching any real program.
 */
import { RawRecord } from '../../core/types';
import { ConnectorContext } from '../../platform/connectors/sdk/connector';
import { Fetch } from '../../platform/connectors/sdk/http';
import { OAuthApiConnector } from './oauth-api.connector';

interface MockAccount {
  balance: number;
  pending?: number;
  expiresAt?: string | null;
  accountNumber?: string;
  status?: { level: string; validThrough?: string | null; progress?: number; required?: number } | null;
  certificates?: Array<{ id: string; category: string; name: string; expiresAt?: string | null; quantity?: number; valueCents?: number }>;
}

export const MOCK_API_PROVIDER = 'MOCK_HOTEL_API';

export class MockProgramApiConnector extends OAuthApiConnector {
  constructor(base: string, http: Fetch = fetch, publicBase = base) {
    super(MOCK_API_PROVIDER, ['HOTEL'], { authorizeUrl: `${publicBase}/oauth/authorize`, tokenUrl: `${base}/oauth/token`, clientId: 'loyaltysync-mock', scopes: ['balance.read', 'status.read'] }, `${base}/api`, http);
  }

  async sync(ctx: ConnectorContext, _since: Date | null): Promise<RawRecord[]> {
    const a = await this.get<MockAccount>(ctx, '/v1/me/account');
    const at = ctx.now;
    const out: RawRecord[] = [{ kind: 'BALANCE', data: { balance: a.balance, pending: a.pending ?? null, expiresAt: a.expiresAt ?? null, accountNumber: a.accountNumber }, observedAt: at }];
    const want = (f: string) => !ctx.hintFields.length || ctx.hintFields.includes(f);
    if (a.status && want('status')) out.push({ kind: 'STATUS', data: { level: a.status.level, validThrough: a.status.validThrough ?? null, progress: a.status.progress, required: a.status.required }, observedAt: at });
    if (want('certificates')) for (const c of a.certificates ?? []) out.push({ kind: 'CERTIFICATE', data: { ...c, externalKey: c.id }, observedAt: at });
    return out;
  }
}
