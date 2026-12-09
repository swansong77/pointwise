import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { CompanionService, normalizeHost } from '../../src/companion/companion.module';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const extDir = join(__dirname, '../../../extension-companion');
const srcDir = join(extDir, 'src');
const extPresent = existsSync(join(srcDir, 'checkout-advisor.ts'));
const advisor: any = extPresent ? require(join(srcDir, 'checkout-advisor')) : {};
const merchantsMod: any = extPresent && existsSync(join(srcDir, 'merchants.generated.ts')) ? require(join(srcDir, 'merchants.generated')) : { MERCHANTS: [] };
const maybeExt = extPresent ? describe : describe.skip;

describe('CompanionService (PointWise Companion API)', () => {
  it('normalizes merchant hostnames safely and recommends Best Card + Active Offer + Best Portal + Total Stack Value', async () => {
    expect(normalizeHost('https://www.Amazon.com/gp/buy')).toBe('amazon.com');
    expect(normalizeHost('shop.target.com:443')).toBe('shop.target.com');

    const prisma = {
      merchant: { findFirst: jest.fn().mockResolvedValue({ id: 'm-1', slug: 'amazon', name: 'Amazon', hosts: ['amazon.com'] }) },
    };
    const recommendations = {
      forMerchant: jest.fn().mockResolvedValue({
        ranked: [{ walletCardId: 'wc-1', cardId: 'c-1', name: 'Prime Visa', color: '#000', multiplier: 5, centsPerPoint: 1, centsPerDollar: 5, matchLevel: 'MERCHANT', reason: '5% back at Amazon', pinned: true, effectiveMultiplier: 5, cap: null, blended: false, verified: true }],
        offers: [{ id: 'uo-1', activationStatus: 'ACTIVATED', offer: { title: '$15 back on $100', valueCents: 1500, endsAt: null }, walletCard: { card: { name: 'Prime Visa' } } }],
      }),
    };
    const cashback = {
      recommendFor: jest.fn().mockResolvedValue({
        pick: { site: 'rakuten', name: 'Rakuten', label: '2% cash back', expectedCents: 200 },
        boostBySite: { rakuten: { path: '/api/v1/go/portal/rakuten/amazon', boostShareBps: 5000 } },
      }),
    };

    const svc = new CompanionService(prisma as never, recommendations as never, cashback as never);
    const res = await svc.recommendForHost('u-1', 'https://www.amazon.com/checkout', 10_000);

    expect(res).toMatchObject({
      matched: true,
      bestCard: { cardName: 'Prime Visa', estimatedEarnCents: 500, isPinned: true },
      bestPortal: { site: 'rakuten', expectedCents: 200, portalClickPath: '/api/v1/go/portal/rakuten/amazon', boostShareBps: 5000 },
      expectedStackCents: 2200,
      plannerPath: '/offers/plan?merchant=amazon',
    });
  });

  it('returns { matched: false } for non-merchant domains without error', async () => {
    const prisma = { merchant: { findFirst: jest.fn().mockResolvedValue(null) } };
    const svc = new CompanionService(prisma as never, {} as never, {} as never);
    expect(await svc.recommendForHost('u-1', 'example.org')).toEqual({ matched: false, merchant: null });
  });
});

maybeExt('extension-companion pure Checkout Advisor & multi-browser manifests', () => {
  it('matches merchant hosts locally and formats overlay specs safely', () => {
    const sampleMerchants = merchantsMod.MERCHANTS.length
      ? merchantsMod.MERCHANTS
      : [{ slug: 'amazon', name: 'Amazon', category: 'shopping', hosts: ['amazon.com', 'smile.amazon.com'] }];
    const amazon = advisor.findMerchantForHost('https://www.amazon.com/dp/B001', sampleMerchants);
    expect(amazon?.slug).toBe('amazon');
    expect(advisor.findMerchantForHost('https://intranet.local/secret', sampleMerchants)).toBeNull();

    const spec = advisor.buildOverlaySpec(
      {
        matched: true,
        merchant: { slug: 'amazon', name: 'Amazon', hosts: ['amazon.com'] },
        bestCard: { walletCardId: 'w1', cardName: 'Prime Visa', centsPerDollar: 5, rateLabel: '5%', reason: '5% at Amazon', isPinned: true, estimatedEarnCents: 500 },
        activeOffers: [],
        bestPortal: { site: 'rakuten', name: 'Rakuten', label: '2%', expectedCents: 200, portalClickPath: '/api/v1/go/portal/rakuten/amazon', boostShareBps: 5000 },
        expectedStackCents: 700,
        plannerPath: '/offers/plan?merchant=amazon',
      },
      'https://pw.example.com',
    );
    expect(spec.stackValue).toBe('$7.00');
    expect(spec.plannerUrl).toBe('https://pw.example.com/offers/plan?merchant=amazon');
  });

  it('ships valid Chrome/Edge/Safari and Firefox manifests without <all_urls> mandatory permissions', () => {
    const chromeManifest = JSON.parse(readFileSync(join(extDir, 'manifest.json'), 'utf8'));
    const firefoxManifest = JSON.parse(readFileSync(join(extDir, 'manifest.firefox.json'), 'utf8'));
    expect(chromeManifest.permissions).not.toContain('<all_urls>');
    expect(chromeManifest.optional_host_permissions).toContain('https://*/*');
    expect(firefoxManifest.browser_specific_settings?.gecko?.id).toBe('companion@pointwise.app');
    expect(firefoxManifest.sidebar_action?.default_panel).toBe('panel.html');
  });
});
