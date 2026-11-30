/**
 * Live verification-code prompts from LoyaltySync and BenefitSync. When a sync service's headless browser reaches an
 * MFA step during a run the member started, it keeps the browser open for a few minutes and sends ApprovalRequested
 * with `live: true`. PointWise shows the prompt and passes the member's code straight through to the service.
 * The code is never stored, logged or returned by PointWise; only the prompt (no secret) is kept until it expires.
 */
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { PrismaService } from './prisma.service';

export type SyncServiceName = 'loyaltysync' | 'benefitsync';

export interface LiveDetail {
  approvalId?: string;
  kind?: string;
  prompt?: string;
  live?: boolean;
  liveUntil?: string;
}

/** A live ApprovalRequested event → an open prompt for the member (idempotent per approval). */
export async function recordLivePrompt(prisma: PrismaService, service: SyncServiceName, userId: string, link: { id: string; provider: string }, d: LiveDetail): Promise<boolean> {
  const until = d.liveUntil ? new Date(d.liveUntil) : null;
  if (!d.live || !d.approvalId || !until || Number.isNaN(until.getTime())) return false;
  const prompt = (d.prompt ?? 'Enter the verification code the program sent you.').slice(0, 300);
  const approvalId = String(d.approvalId).slice(0, 64);
  await prisma.syncPrompt.upsert({
    where: { service_remoteApprovalId: { service, remoteApprovalId: approvalId } },
    create: { userId, service, linkId: link.id, remoteApprovalId: approvalId, provider: link.provider.slice(0, 40), prompt, expiresAt: until },
    update: { userId, linkId: link.id, provider: link.provider.slice(0, 40), prompt, expiresAt: until, status: 'OPEN' },
  });
  return true;
}

/** The member's prompts that are still waiting (older ones are closed on the way). */
export async function openPrompts(prisma: PrismaService, userId: string, service: SyncServiceName, now = new Date()) {
  await prisma.syncPrompt.updateMany({ where: { userId, service, status: 'OPEN', expiresAt: { lt: now } }, data: { status: 'EXPIRED' } });
  const rows = await prisma.syncPrompt.findMany({ where: { userId, service, status: 'OPEN' }, orderBy: { createdAt: 'desc' }, take: 10 });
  return rows.map((p) => ({ id: p.id, service: p.service, linkId: p.linkId, provider: p.provider, prompt: p.prompt, expiresAt: p.expiresAt }));
}

export const isCode = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9]{4,12}$/.test(s.replace(/\s/g, ''));

/** Passes one code to the waiting service. Nothing about the code is kept. */
export async function relayCode(prisma: PrismaService, service: SyncServiceName, userId: string, promptId: string, code: unknown, send: (approvalId: string, code: string) => Promise<unknown>, now = new Date()) {
  if (!isCode(code)) throw new BadRequestException('Enter the 4 to 12 letters or digits the program sent');
  const p = await prisma.syncPrompt.findFirst({ where: { id: promptId, userId, service } });
  if (!p) throw new NotFoundException('Prompt not found');
  if (p.status !== 'OPEN' || p.expiresAt < now) {
    if (p.status === 'OPEN') await prisma.syncPrompt.update({ where: { id: p.id }, data: { status: 'EXPIRED' } });
    throw new ConflictException('That sign-in stopped waiting. Use "Sync now" to try again.');
  }
  try {
    await send(p.remoteApprovalId, code.replace(/\s/g, ''));
  } catch (e) {
    const msg = (e as Error).message ?? '';
    if (/no longer waiting|409/i.test(msg)) {
      await prisma.syncPrompt.update({ where: { id: p.id }, data: { status: 'EXPIRED' } });
      throw new ConflictException('That sign-in stopped waiting. Use "Sync now" to try again.');
    }
    throw e;
  }
  await prisma.syncPrompt.update({ where: { id: p.id }, data: { status: 'SENT' } });
  return { sent: true };
}
