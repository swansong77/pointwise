/**
 * The mock loyalty site as a recipe (connectors/agent/recipe.ts). It is what a taught recipe for a real program looks
 * like, and it runs on both engines: headless in this service, or in the member's own browser through the local
 * runner (which reaches the mock site on its published address).
 */
import { Recipe, RECIPE_SCHEMA } from '../../platform/connectors/agent/recipe';
import { MOCK_AGENT_PROVIDER } from './mock-site.script';

export function mockSiteRecipe(base: string, publicBase?: string): Recipe {
  const hosts = [...new Set([new URL(base).hostname, ...(publicBase ? [new URL(publicBase).hostname] : [])])];
  const at = (attr: string, parse: 'text' | 'number' | 'date' = 'text', optional = false) => ({ selector: ':scope', attr, parse, optional });
  return {
    schema: RECIPE_SCHEMA,
    provider: MOCK_AGENT_PROVIDER,
    service: 'loyaltysync',
    name: 'Mock Airline (demo)',
    hosts,
    defaultEngine: 'HEADLESS',
    verified: true,
    source: 'starter',
    termsNote: 'A fictional fixture site that runs in this stack. Nothing real is contacted.',
    prohibited: false,
    login: {
      url: `${base}/web/login`,
      username: 'input[name="username"]',
      password: 'input[name="password"]',
      submit: 'form[action="/web/login"] button[type="submit"]',
      mfa: { code: 'form[data-mfa] input[name="code"]', submit: 'form[data-mfa] button' },
      signedIn: { selector: '[data-signed-in]' },
    },
    pages: [
      { name: 'balance', url: `${base}/web/account`, record: 'BALANCE', optional: false, fields: { balance: { selector: '[data-balance]', attr: 'data-balance', parse: 'number', optional: false }, expiresAt: { selector: '[data-balance]', attr: 'data-expires', parse: 'date', optional: true }, accountNumber: { selector: '[data-account]', attr: 'data-account', parse: 'text', optional: true } } },
      { name: 'balance', url: `${base}/web/account`, record: 'STATUS', optional: true, fields: { level: { selector: '[data-status]', attr: 'data-status', parse: 'text', optional: false }, validThrough: { selector: '[data-status]', attr: 'data-status-through', parse: 'date', optional: true } } },
      {
        name: 'certificates',
        url: `${base}/web/certificates`,
        record: 'CERTIFICATE',
        optional: true,
        list: { item: 'li[data-cert]', fields: { externalKey: at('data-cert'), category: at('data-category'), expiresAt: at('data-expires', 'date', true), valueCents: at('data-value', 'number', true), name: { selector: ':scope', parse: 'text', optional: false } } },
      },
    ],
  };
}

/** The same recipe on the address the member's computer uses (the published port instead of the internal name). */
export function onPublicAddress(r: Recipe, base: string, publicBase: string): Recipe {
  if (!publicBase || publicBase === base) return r;
  const swap = (u: string) => (u.startsWith(base) ? publicBase + u.slice(base.length) : u);
  return { ...r, login: { ...r.login, url: swap(r.login.url) }, pages: r.pages.map((p) => ({ ...p, url: swap(p.url) })) };
}
