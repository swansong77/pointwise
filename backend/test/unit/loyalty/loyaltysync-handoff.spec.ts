import { LoyaltySyncService } from '../../../src/loyaltysync/loyaltysync.service';

describe('LoyaltySyncService credential handoff (ADR-036)', () => {
  const mkService = (credResult: Promise<{ login: string; password: string } | null>) => {
    const prisma = {
      loyaltyAccount: { findFirst: jest.fn().mockResolvedValue({ profileId: 'prof-1' }) },
      profile: { findFirst: jest.fn().mockResolvedValue({ id: 'prof-1', nickname: 'Alice', relationship: 'SELF' }) },
      loyaltySyncLink: { upsert: jest.fn().mockResolvedValue({}) },
    };
    const client = {
      household: jest.fn().mockResolvedValue({ id: 'hh-1' }),
      member: jest.fn().mockResolvedValue({ id: 'mem-1' }),
      createLink: jest.fn().mockResolvedValue({
        link: { id: 'link-1', provider: 'HYATT', tier: 'AGENT', status: 'PENDING_CONSENT' },
        connectUrl: 'https://sync/connect/tok',
      }),
      setCredential: jest.fn().mockResolvedValue({ stored: true }),
    };
    const credentials = {
      use: jest.fn(() => credResult),
    };
    const svc = new LoyaltySyncService(
      prisma as never,
      client as never,
      {} as never,
      {} as never,
      {} as never,
      credentials as never,
    );
    return { svc, client, credentials };
  };

  it('hands off stored SERVER_VAULT credentials for AGENT links with pointwise-sync actor', async () => {
    const { svc, client, credentials } = mkService(Promise.resolve({ login: 'alice@example.com', password: 'secret-pw' }));
    const res = await svc.connect('user-1', { provider: 'HYATT', tier: 'AGENT', loyaltyAccountId: 'acct-1' });

    expect(credentials.use).toHaveBeenCalledWith('user-1', 'acct-1', 'pointwise-sync');
    expect(client.setCredential).toHaveBeenCalledWith('link-1', 'alice@example.com', 'secret-pw');
    expect(res).toEqual({
      connectUrl: 'https://sync/connect/tok',
      loyaltyAccountId: 'acct-1',
      credentialHandedOff: true,
    });
  });

  it('continues connecting when no stored credential exists or tier is EMAIL', async () => {
    const { svc, client, credentials } = mkService(Promise.reject(new Error('No sign-in is stored')));
    const res = await svc.connect('user-1', { provider: 'HYATT', tier: 'AGENT', loyaltyAccountId: 'acct-1' });
    expect(client.setCredential).not.toHaveBeenCalled();
    expect(res.credentialHandedOff).toBe(false);

    const { svc: emailSvc, client: emailClient, credentials: emailCreds } = mkService(Promise.resolve({ login: 'a', password: 'b' }));
    await emailSvc.connect('user-1', { provider: 'GMAIL', tier: 'EMAIL', profileId: 'prof-1' });
    expect(emailCreds.use).not.toHaveBeenCalled();
    expect(emailClient.setCredential).not.toHaveBeenCalled();
  });
});
