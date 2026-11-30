import { isCode, recordLivePrompt, relayCode } from '../../src/common/sync-prompts';

/** Live verification-code prompts: what counts as a code, and what is kept (never the code). */
describe('sync prompts', () => {
  it('accepts 4 to 12 letters or digits, spaces ignored; nothing else', () => {
    for (const ok of ['1234', '123 456', 'AB12CD', '123456789012']) expect(isCode(ok)).toBe(true);
    for (const bad of ['123', 'x!', '1234567890123', '', null, 12345, '12 3']) expect(isCode(bad)).toBe(false);
  });

  it('records a prompt only for a live wait with a valid deadline', async () => {
    const upsert = jest.fn().mockResolvedValue({});
    const prisma = { syncPrompt: { upsert } } as never;
    const link = { id: 'l1', provider: 'HH_HONORS' };
    expect(await recordLivePrompt(prisma, 'loyaltysync', 'u1', link, { approvalId: 'a1', live: false, liveUntil: new Date().toISOString() })).toBe(false);
    expect(await recordLivePrompt(prisma, 'loyaltysync', 'u1', link, { approvalId: 'a1', live: true, liveUntil: 'soon' })).toBe(false);
    expect(await recordLivePrompt(prisma, 'loyaltysync', 'u1', link, { live: true, liveUntil: new Date().toISOString() })).toBe(false);
    expect(upsert).not.toHaveBeenCalled();
    expect(await recordLivePrompt(prisma, 'loyaltysync', 'u1', link, { approvalId: 'a1', live: true, liveUntil: new Date(Date.now() + 60_000).toISOString(), prompt: 'p' })).toBe(true);
    expect(upsert.mock.calls[0][0].create).toMatchObject({ userId: 'u1', service: 'loyaltysync', linkId: 'l1', remoteApprovalId: 'a1', prompt: 'p' });
  });

  it('passes the code on with spaces removed, and keeps only the status', async () => {
    const update = jest.fn().mockResolvedValue({});
    const prisma = { syncPrompt: { findFirst: jest.fn().mockResolvedValue({ id: 'p1', status: 'OPEN', expiresAt: new Date(Date.now() + 60_000), remoteApprovalId: 'a1' }), update } } as never;
    const send = jest.fn().mockResolvedValue({ accepted: true });
    await expect(relayCode(prisma, 'benefitsync', 'u1', 'p1', '12x', send)).rejects.toThrow(/4 to 12/);
    expect(await relayCode(prisma, 'benefitsync', 'u1', 'p1', '123 456', send)).toEqual({ sent: true });
    expect(send).toHaveBeenCalledWith('a1', '123456');
    expect(update).toHaveBeenCalledWith({ where: { id: 'p1' }, data: { status: 'SENT' } });
    expect(JSON.stringify(update.mock.calls)).not.toContain('123456');
  });
});
