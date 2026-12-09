import { OfferSyncService } from '../../src/offer-automation/offer-sync.service';
import { ConnectorRegistry } from '../../src/offer-automation/connector';
import { createPrismaMock } from './prisma-mock';

describe('OfferSyncService BullMQ offload', () => {
  it('enqueues offer-sync-batch onto BullMQ when wait is false and queue is available', async () => {
    const prisma = createPrismaMock();
    prisma.offerAccount.findMany.mockResolvedValue([
      { id: 'acc-1', connectorKind: 'BENEFITSYNC', automationOptIn: true, holderLabel: 'Me', issuer: { id: 'iss-1', name: 'Amex', offersUrl: null }, cards: [] },
    ]);
    prisma.offerSyncRun.create.mockResolvedValue({ id: 'run-1' });
    prisma.offerEvent.create.mockResolvedValue({});
    const queue = { add: jest.fn().mockResolvedValue({ id: 'job-1' }) };
    const svc = new OfferSyncService(
      prisma as never,
      { notify: jest.fn() } as never,
      new ConnectorRegistry(),
      {} as never,
      { configured: () => true } as never,
      queue as never,
    );

    const res = await svc.start('user-1', { trigger: 'MANUAL', wait: false, override: true });
    expect(res.runs).toEqual(['run-1']);
    expect(queue.add).toHaveBeenCalledWith(
      'offer-sync-batch',
      { runIds: ['run-1'], override: true },
      expect.objectContaining({ removeOnComplete: 100, removeOnFail: 500 }),
    );
  });

  it('processes inline when wait is true even if BullMQ queue is present', async () => {
    const prisma = createPrismaMock();
    prisma.offerAccount.findMany.mockResolvedValue([]);
    prisma.offerEvent.create.mockResolvedValue({});
    const queue = { add: jest.fn() };
    const svc = new OfferSyncService(
      prisma as never,
      { notify: jest.fn() } as never,
      new ConnectorRegistry(),
      {} as never,
      { configured: () => true } as never,
      queue as never,
    );

    const res = await svc.start('user-1', { wait: true });
    expect(res.runs).toEqual([]);
    expect(queue.add).not.toHaveBeenCalled();
  });
});
