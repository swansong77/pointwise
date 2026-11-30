// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * Mailbox sources for the email tier. Gmail (gmail.readonly) and Microsoft Graph (Mail.Read) are read-only and list
 * only messages from the service's known sender domains; message bodies are parsed in memory and never stored.
 */
import { Fetch, requestJson } from '../sdk/http';

export interface MailMessage {
  id: string;
  fromDomain: string;
  subject: string;
  text: string;
  receivedAt: Date;
}

export interface MailSource {
  list(accessToken: string, since: Date, senderDomains: string[], max: number): Promise<MailMessage[]>;
}

const domainOf = (addr: string) => (addr.match(/@([^>\s]+)/)?.[1] ?? '').toLowerCase().replace(/[>"']/g, '');
const stripHtml = (h: string) =>
  h
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/tr>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ');

interface GmailPart {
  mimeType?: string;
  body?: { data?: string };
  parts?: GmailPart[];
}

function findPart(p: GmailPart | undefined, mime: string): string | null {
  if (!p) return null;
  if (p.mimeType === mime && p.body?.data) return Buffer.from(p.body.data, 'base64url').toString('utf8');
  for (const c of p.parts ?? []) {
    const t = findPart(c, mime);
    if (t?.trim()) return t;
  }
  return null;
}

/** The plain-text body when there is one, otherwise the HTML body as text. */
function gmailText(p: GmailPart | undefined): string {
  const plain = findPart(p, 'text/plain');
  if (plain) return plain;
  const html = findPart(p, 'text/html');
  return html ? stripHtml(html) : '';
}

export class GmailSource implements MailSource {
  static readonly HOSTS = ['gmail.googleapis.com', 'oauth2.googleapis.com'];
  constructor(private readonly http: Fetch = fetch) {}

  async list(token: string, since: Date, domains: string[], max: number): Promise<MailMessage[]> {
    const q = `from:(${domains.map((d) => `@${d}`).join(' OR ')}) after:${Math.floor(since.getTime() / 1000)}`;
    const auth = { headers: { Authorization: `Bearer ${token}` } };
    const list = await requestJson<{ messages?: Array<{ id: string }> }>(this.http, `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=${max}&q=${encodeURIComponent(q)}`, auth);
    const out: MailMessage[] = [];
    for (const m of (list.messages ?? []).slice(0, max)) {
      const full = await requestJson<{ id: string; internalDate?: string; payload?: GmailPart & { headers?: Array<{ name: string; value: string }> } }>(this.http, `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(m.id)}?format=full`, auth);
      const h = (n: string) => full.payload?.headers?.find((x) => x.name.toLowerCase() === n)?.value ?? '';
      const fromDomain = domainOf(h('from'));
      if (!domains.some((d) => fromDomain === d || fromDomain.endsWith(`.${d}`))) continue;
      out.push({ id: full.id, fromDomain, subject: h('subject'), text: gmailText(full.payload), receivedAt: new Date(Number(full.internalDate ?? Date.now())) });
    }
    return out;
  }
}

export class GraphSource implements MailSource {
  static readonly HOSTS = ['graph.microsoft.com', 'login.microsoftonline.com'];
  constructor(private readonly http: Fetch = fetch) {}

  async list(token: string, since: Date, domains: string[], max: number): Promise<MailMessage[]> {
    const url = `https://graph.microsoft.com/v1.0/me/messages?$top=${Math.min(max * 4, 200)}&$select=id,from,subject,body,receivedDateTime&$orderby=receivedDateTime desc&$filter=${encodeURIComponent(`receivedDateTime ge ${since.toISOString()}`)}`;
    const r = await requestJson<{ value?: Array<{ id: string; subject?: string; receivedDateTime?: string; from?: { emailAddress?: { address?: string } }; body?: { contentType?: string; content?: string } }> }>(this.http, url, { headers: { Authorization: `Bearer ${token}`, Prefer: 'outlook.body-content-type="text"' } });
    const out: MailMessage[] = [];
    for (const m of r.value ?? []) {
      const fromDomain = domainOf(`<${m.from?.emailAddress?.address ?? ''}>`);
      if (!domains.some((d) => fromDomain === d || fromDomain.endsWith(`.${d}`))) continue;
      const body = m.body?.content ?? '';
      out.push({ id: m.id, fromDomain, subject: m.subject ?? '', text: m.body?.contentType === 'html' ? stripHtml(body) : body, receivedAt: new Date(m.receivedDateTime ?? Date.now()) });
      if (out.length >= max) break;
    }
    return out;
  }
}
