/**
 * Agent tier site scripts.
 *
 * - mockIssuerScript: the fictional fixture issuer (mock-site). It is the reference for a real script: it reads cards,
 *   credit trackers and offers, and declares one action, ADD_OFFER, that posts the offer's own "add" form and is
 *   confirmed by reading the offers page again.
 * - ISSUER_SCRIPT_NOTES: the real issuers, moved from PointWise's former server-side offer automation. They are
 *   documentation only: no selectors are verified and none is registered. Each needs the terms review in
 *   docs/benefitsync-connector-sdk.md and an operator's `termsReviewed` before a script may be written and enabled.
 */
import { Page } from '../../platform/connectors/agent/driver';
import { SiteScript } from '../../platform/connectors/agent/agent.connector';
import { RawRecord } from '../../core/types';

export const MOCK_ISSUER_WEB = 'MOCK_ISSUER_WEB';
export const ADD_OFFER = 'ADD_OFFER';
export const ADD_OFFERS_PERMISSION = 'ADD_OFFERS';

const attrs = (tag: string): Record<string, string> => Object.fromEntries([...tag.matchAll(/data-([a-z0-9-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
const num = (s: string | undefined) => (s === undefined || s === '' ? undefined : Number(s));

export function mockIssuerScript(base: string): SiteScript {
  return {
    provider: MOCK_ISSUER_WEB,
    hosts: [new URL(base).hostname],
    loginUrl: `${base}/web/login`,
    loginAction: `${base}/web/login`,
    mfaAction: `${base}/web/mfa`,
    usernameField: 'username',
    passwordField: 'password',
    mfaField: 'code',
    pages: { credits: `${base}/web/benefits`, offers: `${base}/web/offers` },
    isLoginPage: (p: Page) => /<form[^>]+action="\/web\/login"/.test(p.html),
    extract(field: string, p: Page, observedAt: Date): RawRecord[] {
      const out: RawRecord[] = [];
      if (field === 'credits') {
        for (const m of p.html.matchAll(/<section [^>]*data-card="[^"]*"[^>]*>/g)) {
          const a = attrs(m[0]);
          out.push({ kind: 'CARD', data: { key: a.card, product: a.product, last4: a.last4, anniversary: a.anniversary || null }, observedAt });
        }
        for (const m of p.html.matchAll(/<li [^>]*data-credit="[^"]*"[^>]*>/g)) {
          const a = attrs(m[0]);
          out.push({ kind: 'TRACKER', data: { cardKey: a.cardref, name: a.credit, usedCents: num(a.used), totalCents: num(a.total) }, observedAt });
          if (a.enrolled !== undefined) out.push({ kind: 'ENROLLMENT', data: { cardKey: a.cardref, name: a.credit, enrolled: a.enrolled === 'true' }, observedAt });
        }
      } else {
        for (const m of p.html.matchAll(/<li [^>]*data-offer="[^"]*"[^>]*>/g)) {
          const a = attrs(m[0]);
          out.push({ kind: 'OFFER', data: { cardKey: a.cardref, externalKey: a.offer, merchant: a.merchant, title: a.title, spendCents: num(a.spend), rewardCents: num(a.reward), percentBp: num(a.percent), capCents: num(a.cap), expiresAt: a.expires || null, state: a.state }, observedAt });
        }
      }
      return out;
    },
    actions: {
      [ADD_OFFER]: {
        permission: ADD_OFFERS_PERMISSION,
        formAction: () => `${base}/web/offers/add`,
        fields: (key: string) => ({ offer: key }),
        confirmPage: () => `${base}/web/offers`,
        confirmed: (p: Page, key: string) => new RegExp(`data-offer="${key.replace(/[^\w-]/g, '')}"[^>]*data-state="ADDED"`).test(p.html),
      },
    },
  };
}

/** Real issuers: what is known, for a future terms review. Not code that runs. */
export const ISSUER_SCRIPT_NOTES = [
  { provider: 'AMEX', offers: 'Amex Offers', mfa: ['SMS', 'APP'], termsNote: 'American Express website terms were not readable when checked; confirm they allow automated access before enabling.' },
  { provider: 'CHASE', offers: 'Chase Offers', mfa: ['SMS', 'APP', 'PASSKEY'], termsNote: 'Chase\'s terms of use list "agents, including AI agents or agentic AI, robots, spiders, scripts" as unauthorized use and require agent traffic to be labelled. A script would likely breach them.' },
  { provider: 'CITI', offers: 'Citi Merchant Offers', mfa: ['SMS', 'APP'], termsNote: 'Citi\'s terms were not checked.' },
  { provider: 'BOA', offers: 'BankAmeriDeals', mfa: ['SMS', 'APP'], termsNote: 'Bank of America\'s terms were not checked.' },
  { provider: 'CAPITAL_ONE', offers: 'Capital One Offers', mfa: ['SMS', 'APP'], termsNote: 'Capital One\'s website terms had no bot clause when last read; offers-specific terms were not checked.' },
  { provider: 'WELLS_FARGO', offers: 'Wells Fargo Deals', mfa: ['SMS', 'APP'], termsNote: 'Wells Fargo\'s terms were not checked.' },
] as const;
