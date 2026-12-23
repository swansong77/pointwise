import { BadRequestException, NotFoundException } from '@nestjs/common';
import { AffiliatesService, assertSafeHttpsUrl, buildPortalTarget } from '../../src/affiliates/affiliates.module';
import { ReferralsService } from '../../src/referrals/referrals.module';

describe('ReferralsService & AffiliatesService (Week 4)', () => {
  it('blocks self-referrals, attributes new users, and awards 30 PRO days to both sides once', async () => {
    const createRef = jest.fn().mockResolvedValue({});
    const updateRef = jest.fn().mockResolvedValueOnce({ count: 1 }).mockResolvedValue({ count: 0 });
    const upsertSub = jest.fn().mockResolvedValue({});
    const prisma = {
      referralCode: { findUnique: jest.fn().mockResolvedValue({ userId: 'u-referrer', code: 'pw_abc123' }) },
      referral: {
        findUnique: jest
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValue({ id: 'r-1', referrerUserId: 'u-referrer', referredUserId: 'u-new', status: 'PENDING', rewardDays: 30, qualifiedAt: null }),
        create: createRef,
        updateMany: updateRef,
      },
      subscription: {
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: upsertSub,
      },
    };

    const svc = new ReferralsService(prisma as never);
    expect(await svc.attributeSignup('u-referrer', 'pw_abc123')).toBe(false);
    expect(createRef).not.toHaveBeenCalled();

    expect(await svc.attributeSignup('u-new', 'pw_abc123')).toBe(true);
    expect(createRef).toHaveBeenCalledWith({
      data: expect.objectContaining({ referrerUserId: 'u-referrer', referredUserId: 'u-new', code: 'pw_abc123', status: 'PENDING', rewardDays: 30 }),
    });

    expect(await svc.qualifyAndReward('u-new', new Date('2026-12-09T00:00:00Z'))).toBe(true);
    expect(updateRef).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'REWARDED' }) }));
    expect(upsertSub).toHaveBeenCalledTimes(2);
    // a second confirmation that read "pending" at the same moment loses the claim and grants nothing
    expect(await svc.qualifyAndReward('u-new')).toBe(false);
    expect(upsertSub).toHaveBeenCalledTimes(2);
  });

  it('a bonus lengthens a canceled plan without starting it again, and leaves an endless one alone', async () => {
    const now = new Date('2026-12-09T00:00:00Z');
    const upsert = jest.fn().mockResolvedValue({});
    const subs: Record<string, object> = {
      a: { plan: 'PRO', status: 'CANCELED', interval: 'year', cancelAtPeriodEnd: true, currentPeriodEnd: new Date('2027-01-01T00:00:00Z') },
      b: { plan: 'PRO', status: 'ACTIVE', interval: 'month', currentPeriodEnd: null },
    };
    const prisma = {
      referral: { findUnique: jest.fn().mockResolvedValue({ id: 'r', referrerUserId: 'a', referredUserId: 'b', status: 'PENDING', rewardDays: 30 }), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      subscription: { findUnique: jest.fn(({ where }: { where: { userId: string } }) => Promise.resolve(subs[where.userId])), upsert },
    };
    await new ReferralsService(prisma as never).qualifyAndReward('b', now);
    expect(upsert).toHaveBeenCalledTimes(1);
    const { update } = upsert.mock.calls[0][0];
    expect(update).toMatchObject({ status: 'CANCELED', currentPeriodEnd: new Date('2027-01-31T00:00:00Z') });
    expect(update).not.toHaveProperty('cancelAtPeriodEnd');
  });

  it('enforces HTTPS-only affiliate URLs and builds subId-tagged portal links + Boost shares', async () => {
    expect(() => assertSafeHttpsUrl('javascript:alert(1)')).toThrow(BadRequestException);
    expect(() => assertSafeHttpsUrl('http://insecure.example/card')).toThrow(BadRequestException);
    expect(() => assertSafeHttpsUrl(null)).toThrow(NotFoundException);

    const target = buildPortalTarget('https://portal.example/go?store={slug}&sub={subId}', 'https://portal.example', {
      slug: 'hilton',
      subId: 'pwp_123',
    });
    expect(target).toBe('https://portal.example/go?store=hilton&sub=pwp_123');

    const createBoost = jest.fn().mockResolvedValue({ id: 'be-1', userShareCents: 600 });
    const updateAcct = jest.fn().mockResolvedValue({});
    const findBoost = jest.fn().mockResolvedValue(null);
    const updateBoost = jest.fn().mockResolvedValue({});
    const prisma = {
      $transaction: (fn: (tx: unknown) => unknown) => fn(prisma),
      $executeRaw: jest.fn(),
      affiliateClick: { findUnique: jest.fn().mockResolvedValue({ id: 'cl-1', kind: 'PORTAL', portalCode: 'rakuten', userId: 'u-1', subId: 'pwp_123' }) },
      cashbackSite: { findUnique: jest.fn().mockResolvedValue({ id: 'site-1', code: 'rakuten', boostShareBps: 5000 }) },
      boostEarning: { create: createBoost, findFirst: findBoost, update: updateBoost },
      userCashbackAccount: { findFirst: jest.fn().mockResolvedValue({ id: 'acct-1' }), update: updateAcct },
    };

    const aff = new AffiliatesService(prisma as never);
    await aff.recordBoostCommission({ subId: 'pwp_123', grossCommissionCents: 1200, status: 'CONFIRMED' });
    expect(createBoost).toHaveBeenCalledWith({
      data: expect.objectContaining({ grossCommissionCents: 1200, userShareCents: 600, status: 'CONFIRMED' }),
    });
    expect(updateAcct).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ balanceCents: { increment: 600 } }) }));

    // reported again: not paid twice; a pending one is settled in place
    findBoost.mockResolvedValue({ id: 'be-1', status: 'CONFIRMED' });
    await aff.recordBoostCommission({ subId: 'pwp_123', grossCommissionCents: 1200, status: 'CONFIRMED' });
    await aff.recordBoostCommission({ subId: 'pwp_123', grossCommissionCents: 1200, status: 'PAID' });
    expect(createBoost).toHaveBeenCalledTimes(1);
    expect(updateAcct).toHaveBeenCalledTimes(1);
    findBoost.mockResolvedValue({ id: 'be-1', status: 'PENDING' });
    await aff.recordBoostCommission({ subId: 'pwp_123', grossCommissionCents: 1200 });
    expect(createBoost).toHaveBeenCalledTimes(1);
    expect(updateAcct).toHaveBeenCalledTimes(2);
  });
});
