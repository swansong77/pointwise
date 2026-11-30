/**
 * The fictional mock issuer as a recipe (connectors/agent/recipe.ts): cards, credit trackers, enrollments and offers,
 * plus the ADD_OFFER action (the offer's own "Add to card" button). Runs headless here or in the member's own browser.
 */
import { Recipe, RECIPE_SCHEMA } from '../../platform/connectors/agent/recipe';
import { MOCK_ISSUER_WEB } from './issuer-scripts';

export function mockIssuerRecipe(base: string, publicBase?: string): Recipe {
  const hosts = [...new Set([new URL(base).hostname, ...(publicBase ? [new URL(publicBase).hostname] : [])])];
  const at = (attr: string, parse: 'text' | 'number' | 'date' | 'boolean' = 'text', optional = false) => ({ selector: ':scope', attr, parse, optional });
  return {
    schema: RECIPE_SCHEMA,
    provider: MOCK_ISSUER_WEB,
    service: 'benefitsync',
    name: 'Mock Bank (demo)',
    hosts,
    defaultEngine: 'HEADLESS',
    verified: true,
    source: 'starter',
    termsNote: 'A fictional fixture issuer that runs in this stack. Nothing real is contacted.',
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
      { name: 'credits', url: `${base}/web/benefits`, record: 'CARD', optional: false, list: { item: 'section[data-card]', fields: { key: at('data-card'), product: at('data-product'), last4: at('data-last4', 'text', true), anniversary: at('data-anniversary', 'date', true) } } },
      { name: 'credits', url: `${base}/web/benefits`, record: 'TRACKER', optional: true, list: { item: 'li[data-credit]', fields: { cardKey: at('data-cardref'), name: at('data-credit'), usedCents: at('data-used', 'number'), totalCents: at('data-total', 'number', true) } } },
      { name: 'credits', url: `${base}/web/benefits`, record: 'ENROLLMENT', optional: true, list: { item: 'li[data-enrolled]', fields: { cardKey: at('data-cardref'), name: at('data-credit'), enrolled: at('data-enrolled', 'boolean') } } },
      {
        name: 'offers',
        url: `${base}/web/offers`,
        record: 'OFFER',
        optional: true,
        list: {
          item: 'li[data-offer]',
          fields: { cardKey: at('data-cardref'), externalKey: at('data-offer'), merchant: at('data-merchant'), title: at('data-title', 'text', true), spendCents: at('data-spend', 'number', true), rewardCents: at('data-reward', 'number', true), percentBp: at('data-percent', 'number', true), capCents: at('data-cap', 'number', true), expiresAt: at('data-expires', 'date', true), state: at('data-state') },
        },
      },
    ],
    actions: { ADD_OFFER: { page: 'offers', button: 'button[type="submit"]' } },
  };
}

export function onPublicAddress(r: Recipe, base: string, publicBase: string): Recipe {
  if (!publicBase || publicBase === base) return r;
  const swap = (u: string) => (u.startsWith(base) ? publicBase + u.slice(base.length) : u);
  return { ...r, login: { ...r.login, url: swap(r.login.url) }, pages: r.pages.map((p) => ({ ...p, url: swap(p.url) })) };
}
