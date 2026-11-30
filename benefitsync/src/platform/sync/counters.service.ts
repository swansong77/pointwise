// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/** Per-link threshold counters (day + ISO week buckets) and per-provider daily health counters. */
import { Injectable } from '@nestjs/common';
import { SyncTier } from '@prisma/client';
import { PrismaService } from '../prisma.service';
import { DailyCounters } from '../safety/health';
import { Counters, dayBucket, weekBucket } from '../safety/thresholds';

type LinkField = 'syncs' | 'loginFailures' | 'captchas' | 'mfas';
export type HealthField = 'syncs' | 'successes' | 'logins' | 'loginFailures' | 'captchas' | 'mfas' | 'throttles' | 'sessionExpiries';

const utcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

@Injectable()
export class CountersService {
  constructor(private readonly prisma: PrismaService) {}

  async bumpLink(linkId: string, now: Date, field: LinkField): Promise<void> {
    for (const bucket of [dayBucket(now), weekBucket(now)])
      await this.prisma.linkCounter.upsert({ where: { linkId_bucket: { linkId, bucket } }, create: { linkId, bucket, [field]: 1 }, update: { [field]: { increment: 1 } } });
  }

  async linkCounters(linkId: string, now: Date): Promise<{ day: Counters; week: Counters }> {
    const rows = await this.prisma.linkCounter.findMany({ where: { linkId, bucket: { in: [dayBucket(now), weekBucket(now)] } } });
    const pick = (b: string): Counters => {
      const r = rows.find((x) => x.bucket === b);
      return { syncs: r?.syncs ?? 0, loginFailures: r?.loginFailures ?? 0, captchas: r?.captchas ?? 0, mfas: r?.mfas ?? 0 };
    };
    return { day: pick(dayBucket(now)), week: pick(weekBucket(now)) };
  }

  /** sign-ins today come from the provider-health table filtered to this link via the audit log would be heavier; count them here */
  async loginsToday(linkId: string, now: Date): Promise<number> {
    return this.prisma.auditLog.count({ where: { linkId, action: 'LOGIN_ATTEMPT', at: { gte: utcDay(now) } } });
  }

  async bumpHealth(provider: string, tier: SyncTier, now: Date, field: HealthField): Promise<void> {
    const day = utcDay(now);
    await this.prisma.providerHealthDaily.upsert({ where: { provider_tier_day: { provider, tier, day } }, create: { provider, tier, day, [field]: 1 }, update: { [field]: { increment: 1 } } });
  }

  async health(provider: string, tier: SyncTier, now: Date, days = 14): Promise<DailyCounters[]> {
    const rows = await this.prisma.providerHealthDaily.findMany({ where: { provider, tier, day: { gte: new Date(utcDay(now).getTime() - days * 86_400_000) } } });
    return rows.map((r) => ({ day: r.day, syncs: r.syncs, successes: r.successes, logins: r.logins, loginFailures: r.loginFailures, captchas: r.captchas, mfas: r.mfas, throttles: r.throttles, sessionExpiries: r.sessionExpiries }));
  }
}
