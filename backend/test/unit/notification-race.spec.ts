import { NotificationsService } from '../../src/notifications/notifications.service';

/** Two scheduled jobs can write the same notice at the same moment; the loser must not fail the briefing it belongs to. */
describe('a notification written twice at once', () => {
  const service = (upsert: jest.Mock, findUnique: jest.Mock) => {
    const prisma = { notification: { upsert, findUnique }, notificationPreference: { findUnique: jest.fn().mockResolvedValue(null) } };
    const s = Object.create(NotificationsService.prototype) as { prisma: unknown; store(...a: unknown[]): Promise<unknown> };
    s.prisma = prisma;
    return s;
  };

  it('returns the one the other job wrote', async () => {
    const s = service(jest.fn().mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' })), jest.fn().mockResolvedValue({ id: 'n-1' }));
    await expect(s.store('u', 'SYSTEM', 't', 'b', '/x', 'daily:1')).resolves.toEqual({ id: 'n-1' });
  });

  it('still reports any other failure', async () => {
    const s = service(jest.fn().mockRejectedValue(new Error('database is down')), jest.fn());
    await expect(s.store('u', 'SYSTEM', 't', 'b', '/x', 'daily:1')).rejects.toThrow('database is down');
  });
});
