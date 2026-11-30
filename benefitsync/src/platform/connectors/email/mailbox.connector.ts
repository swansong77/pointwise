// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * Email tier: reads a service's notices from the member's own mailbox (read-only OAuth). One link per mailbox; each
 * service supplies the sender domains it cares about and a deterministic parser. Message bodies are parsed in memory
 * and never stored; a model never sees a message.
 */
import { createHash } from 'crypto';
import { Observation, RawRecord } from '../../core/types';
import { BaseConnector } from '../sdk/base';
import { AuthState, ConnectInput, ConnectorContext, ValidationResult } from '../sdk/connector';
import { Fetch } from '../sdk/http';
import { OAuthConfig } from '../sdk/oauth';
import { oauthAuthenticate, oauthConnect } from '../sdk/oauth-base';
import { GmailSource, GraphSource, MailSource } from './sources';

export interface MailParser {
  senderDomains(): string[];
  /** EMAIL_TEXT records → observations (unrelated mail produces nothing) */
  normalize(raw: RawRecord[]): Observation[];
}

const FIRST_SYNC_DAYS = 90;
const MAX_MESSAGES = 50;

export class MailboxConnector extends BaseConnector {
  private readonly tokens = new WeakMap<ConnectorContext, string>();

  constructor(
    provider: 'GMAIL' | 'OUTLOOK',
    readonly oauth: OAuthConfig,
    private readonly source: MailSource,
    hosts: string[],
    private readonly parser: MailParser,
    kinds: string[],
    private readonly http: Fetch = fetch,
  ) {
    super(provider, 'EMAIL', kinds, hosts);
  }

  connect(ctx: ConnectorContext, input: ConnectInput) {
    return oauthConnect(this.http, this.oauth, ctx, input);
  }

  async authenticate(ctx: ConnectorContext, step: AuthState['step']): Promise<AuthState> {
    const r = await oauthAuthenticate(this.http, this.oauth, ctx, step);
    this.tokens.set(ctx, r.accessToken);
    return r.state;
  }

  async sync(ctx: ConnectorContext, since: Date | null): Promise<RawRecord[]> {
    const token = this.tokens.get(ctx);
    if (!token) throw new Error('authenticate() first');
    const from = since ?? new Date(ctx.now.getTime() - FIRST_SYNC_DAYS * 86_400_000);
    const msgs = await this.source.list(token, from, this.parser.senderDomains(), MAX_MESSAGES);
    return msgs.map((m) => emailRecord(m.fromDomain, m.subject, m.text, m.receivedAt, m.id));
  }

  validate(raw: RawRecord[]): ValidationResult {
    return validateEmail(raw);
  }

  normalize(raw: RawRecord[]): Observation[] {
    return this.parser.normalize(raw);
  }
}

/** A message as a record. The text is kept only for the length of the run. */
export const emailRecord = (fromDomain: string, subject: string, text: string, receivedAt: Date, id?: string): RawRecord => ({
  kind: 'EMAIL_TEXT',
  data: { fromDomain, subject, text, messageId: id ?? createHash('sha256').update(`${fromDomain}\n${subject}\n${text}`).digest('hex').slice(0, 32) },
  observedAt: receivedAt,
});

export function validateEmail(raw: RawRecord[]): ValidationResult {
  const ok: RawRecord[] = [];
  const rejected: ValidationResult['rejected'] = [];
  for (const r of raw) {
    if (r.kind !== 'EMAIL_TEXT' || typeof r.data.text !== 'string' || typeof r.data.fromDomain !== 'string') rejected.push({ record: r, reason: 'not an email record' });
    else if ((r.data.text as string).length > 200_000) rejected.push({ record: r, reason: 'message too large' });
    else ok.push(r);
  }
  return { ok, rejected };
}

export const GMAIL_SCOPES = ['https://www.googleapis.com/auth/gmail.readonly'];
export const GRAPH_SCOPES = ['offline_access', 'Mail.Read'];

export function gmailConnector(clientId: string, clientSecret: string, parser: MailParser, kinds: string[], http: Fetch = fetch): MailboxConnector {
  return new MailboxConnector('GMAIL', { authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth', tokenUrl: 'https://oauth2.googleapis.com/token', clientId, clientSecret, scopes: GMAIL_SCOPES, extraAuthorizeParams: { access_type: 'offline', prompt: 'consent' } }, new GmailSource(http), GmailSource.HOSTS, parser, kinds, http);
}

export function outlookConnector(clientId: string, clientSecret: string, parser: MailParser, kinds: string[], http: Fetch = fetch): MailboxConnector {
  return new MailboxConnector('OUTLOOK', { authorizeUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize', tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token', clientId, clientSecret, scopes: GRAPH_SCOPES }, new GraphSource(http), GraphSource.HOSTS, parser, kinds, http);
}
