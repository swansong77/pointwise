/**
 * Site script for the local mock loyalty site (test/mock-site). It is the reference for writing a real script once
 * a provider's terms are reviewed: no real program's pages are scripted in this repository.
 */
import { RawRecord } from '../../core/types';
import { Page } from '../../platform/connectors/agent/driver';
import { SiteScript } from '../../platform/connectors/agent/agent.connector';

export const MOCK_AGENT_PROVIDER = 'MOCK_AIRLINE_WEB';

const attr = (html: string, name: string): string | null => {
  const m = new RegExp(`data-${name}="([^"]*)"`).exec(html);
  return m ? m[1] : null;
};

export function mockSiteScript(base: string): SiteScript {
  const host = new URL(base).hostname;
  return {
    provider: MOCK_AGENT_PROVIDER,
    hosts: [host],
    loginUrl: `${base}/web/login`,
    loginAction: `${base}/web/login`,
    mfaAction: `${base}/web/mfa`,
    usernameField: 'username',
    passwordField: 'password',
    mfaField: 'code',
    pages: { balance: `${base}/web/account`, certificates: `${base}/web/certificates` },
    isLoginPage: (p: Page) => /<form[^>]+action="\/web\/login"/.test(p.html),
    extract(field: string, p: Page, observedAt: Date): RawRecord[] {
      if (field === 'balance') {
        const out: RawRecord[] = [];
        const bal = attr(p.html, 'balance');
        if (bal !== null) out.push({ kind: 'BALANCE', data: { balance: Number(bal), expiresAt: attr(p.html, 'expires') || null, accountNumber: attr(p.html, 'account') ?? undefined }, observedAt });
        const level = attr(p.html, 'status');
        if (level) out.push({ kind: 'STATUS', data: { level, validThrough: attr(p.html, 'status-through') || null }, observedAt });
        return out;
      }
      const certs: RawRecord[] = [];
      const re = /<li data-cert="([^"]+)" data-category="([^"]+)" data-expires="([^"]*)" data-value="([^"]*)">([^<]+)<\/li>/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(p.html))) certs.push({ kind: 'CERTIFICATE', data: { externalKey: m[1], category: m[2], expiresAt: m[3] || null, valueCents: m[4] ? Number(m[4]) : undefined, name: m[5].trim() }, observedAt });
      return certs;
    },
  };
}
