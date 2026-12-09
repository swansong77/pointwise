import { BadRequestException, NotFoundException } from '@nestjs/common';
import { OfferExtensionController } from '../../../src/offer-automation/offer-automation.module';
import { OfferAutomationService } from '../../../src/offer-automation/offer-automation.service';

describe('OPP-CITI-TYP-001: OfferExtensionController approved / queue / results compatibility', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const accountId = '22222222-2222-4222-8222-222222222222';
  const req = { headers: { authorization: 'Bearer pw_pat_valid' } } as never;

  function makeHarness(offerAccountRow: { id: string } | null = { id: accountId }) {
    const prisma: any = {
      offerAccount: {
        findFirst: jest.fn(async () => offerAccountRow),
      },
      offerSnapshotItem: {
        findMany: jest.fn(async () => [
          {
            externalId: 'citi-merchant-1',
            cardKey: 'wc-1',
            walletCardId: 'wc-1',
            merchantText: 'Whole Foods Market',
            title: '$10 back on $50+',
            terms: 'Online or in-store',
            minSpendCents: 5000,
            valueCents: 1000,
          },
        ]),
        findFirst: jest.fn(async () => ({ id: 'item-1' })),
        update: jest.fn(async () => ({})),
      },
      walletCard: {
        findMany: jest.fn(async () => [{ id: 'wc-1', lastFour: '6607' }]),
      },
      enrollmentAttempt: {
        create: jest.fn(async () => ({})),
      },
    };
    const sync: any = {
      loadAccount: jest.fn(async () => ({ id: accountId })),
      event: jest.fn(async () => undefined),
    };
    const enrollment: any = {
      markEnrolled: jest.fn(async () => ({ result: 'ENROLLED' })),
    };
    const svc = new OfferAutomationService(prisma, {} as never, sync, enrollment, {} as never);
    jest.spyOn(svc, 'verifyToken').mockImplementation(async (tok) => (tok === 'pw_pat_valid' ? userId : null));
    const ctrl = new OfferExtensionController(svc);
    return { ctrl, prisma, sync, enrollment };
  }

  it('serves GET /approved?issuer=Citi and GET /queue?issuer=Citi without 404 or missing accountId', async () => {
    const { ctrl, prisma } = makeHarness();
    const resApproved = await ctrl.approved(req, undefined, 'Citi');
    expect(resApproved.accountId).toBe(accountId);
    expect(resApproved.toAdd).toHaveLength(1);
    expect(resApproved.requests).toHaveLength(1);
    expect(resApproved.requests[0]).toMatchObject({ externalId: 'citi-merchant-1', merchantText: 'Whole Foods Market', cardLastFour: '6607' });

    const resQueue = await ctrl.queue(req, undefined, 'Citi');
    expect(resQueue).toEqual(resApproved);
    expect(prisma.offerAccount.findFirst).toHaveBeenCalledTimes(2);
  });

  it('returns empty { accountId: null, toAdd: [], requests: [] } when user has no Citi offer account yet', async () => {
    const { ctrl } = makeHarness(null);
    const res = await ctrl.approved(req, undefined, 'Citi');
    expect(res).toEqual({ accountId: null, toAdd: [], requests: [] });
  });

  it('throws BadRequest when neither accountId nor issuer is supplied to approved/queue', async () => {
    const { ctrl } = makeHarness();
    await expect(ctrl.approved(req, undefined, undefined)).rejects.toThrow(BadRequestException);
  });

  it('accepts POST /results with issuer (no accountId) and POST /enroll-results', async () => {
    const { ctrl, enrollment } = makeHarness();
    const out = await ctrl.results(req, {
      issuer: 'Citi',
      results: [{ externalId: 'citi-merchant-1', cardKey: 'wc-1', outcome: 'SUCCESS' }],
    });
    expect(out).toEqual({ accountId, results: [{ externalId: 'citi-merchant-1', result: 'ENROLLED' }] });
    expect(enrollment.markEnrolled).toHaveBeenCalledWith(userId, 'item-1', 'EXTENSION', { mode: 'BULK_APPROVAL', result: 'SUCCESS' });
  });

  it('throws NotFoundException on POST /results when issuer has no offer account', async () => {
    const { ctrl } = makeHarness(null);
    await expect(
      ctrl.results(req, {
        issuer: 'Citi',
        results: [{ externalId: 'citi-merchant-1', cardKey: 'wc-1', outcome: 'SUCCESS' }],
      }),
    ).rejects.toThrow(NotFoundException);
  });
});
