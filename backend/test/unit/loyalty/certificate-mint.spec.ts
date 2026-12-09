import { CertificateMintService, inferCertificateCategory, inferProgramCode } from '../../../src/loyalty/certificate-mint.service';

describe('CertificateMintService', () => {
  it('infers certificate category and loyalty program code from benefit and card names', () => {
    expect(inferCertificateCategory('Category 1-4 Free Night Award')).toBe('FREE_NIGHT');
    expect(inferCertificateCategory('Delta Companion Certificate')).toBe('COMPANION');
    expect(inferCertificateCategory('Regional Upgrade Certificate')).toBe('UPGRADE');
    expect(inferCertificateCategory('United TravelBank Credit')).toBe('TRAVEL_CREDIT');
    expect(inferProgramCode('Annual Free Night Award World of Hyatt Credit Card')).toBe('HYATT');
    expect(inferProgramCode('85k Free Night Award Marriott Bonvoy Brilliant')).toBe('MARRIOTT');
  });

  it('idempotently mints a LoyaltyCertificate for an active CERTIFICATE UserBenefit without duplicating existing periods', async () => {
    const now = new Date('2026-12-09T12:00:00Z');
    const benefit = {
      id: 'ub-1',
      walletCardId: 'wc-1',
      name: 'Annual Free Night Award (Cat 1-4)',
      kind: 'CERTIFICATE',
      period: 'ANNUAL',
      periodMonths: 12,
      basis: 'CALENDAR',
      amountPerPeriodCents: 25000,
      enabled: true,
      activeUntil: null,
      walletCard: {
        id: 'wc-1',
        profileId: 'prof-1',
        approvedAt: new Date('2024-03-15T00:00:00Z'),
        wallet: { userId: 'user-1' },
        card: { name: 'World of Hyatt Credit Card', issuer: { name: 'Chase' } },
      },
    };
    const findManyCert = jest
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ userBenefitId: 'ub-1', periodKey: '2026-01-01' }]);
    const upsert = jest.fn().mockResolvedValue({ id: 'cert-1' });
    const prisma = {
      userBenefit: { findFirst: jest.fn().mockResolvedValue(benefit) },
      loyaltyProgram: { findMany: jest.fn().mockResolvedValue([{ id: 'prog-hyatt', code: 'HYATT', name: 'World of Hyatt' }]) },
      loyaltyAccount: { findFirst: jest.fn().mockResolvedValue({ id: 'acct-hyatt' }) },
      loyaltyCertificate: { findMany: findManyCert, upsert },
    };

    const svc = new CertificateMintService(prisma as never);
    const first = await svc.mintForBenefit('ub-1', now);
    const second = await svc.mintForBenefit('ub-1', now);

    expect(first).toBe(1);
    expect(second).toBe(0);
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userBenefitId_periodKey: { userBenefitId: 'ub-1', periodKey: '2026-01-01' } },
        create: expect.objectContaining({
          userId: 'user-1',
          profileId: 'prof-1',
          programId: 'prog-hyatt',
          accountId: 'acct-hyatt',
          category: 'FREE_NIGHT',
          userBenefitId: 'ub-1',
          periodKey: '2026-01-01',
          walletCardId: 'wc-1',
          potentialValueCents: 25000,
        }),
        update: {},
      }),
    );
  });
});
