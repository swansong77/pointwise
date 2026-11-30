// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * The worker's clock. Each tick: pick due links, plan a staggered batch (safety/dispatch), lease them and start each
 * at its planned time; deliver the outbox; expire stale approvals; once a day, run the expiry scan.
 * With LS_REDIS_URL the runs go through a BullMQ queue (attempts: 1 — the governor, not the queue, decides retries);
 * without it they run in-process.
 */
import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import IORedis from 'ioredis';
import { randomInt } from 'crypto';
import { PlatformConfig as Config, CONFIG } from '../config';
import { OutboxService } from '../events/outbox.service';
import { PrismaService } from '../prisma.service';
import { DEFAULT_LIMITS, planDispatch } from '../safety/dispatch';
import { Trigger } from '../safety/governor';
import { SyncService } from './sync.service';
import { SYNC_DOMAIN, SyncDomain } from './domain';

const LEASE_MS = 2 * 3_600_000;
const BATCH = 200;
const rng = () => randomInt(0, 1_000_000) / 1_000_000;

@Injectable()
export class SchedulerService implements OnModuleDestroy {
  private readonly log = new Logger('Scheduler');
  private timer: NodeJS.Timeout | null = null;
  private lastStart: Record<string, Date> = {};
  private lastScanDay = '';
  private queue: Queue | null = null;
  private worker: Worker | null = null;
  private readonly timeouts = new Set<NodeJS.Timeout>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly sync: SyncService,
    private readonly outbox: OutboxService,
    @Inject(SYNC_DOMAIN) private readonly domain: SyncDomain,
    @Inject(CONFIG) private readonly cfg: Config,
  ) {}

  start(): void {
    if (this.cfg.redisUrl) {
      const connection = new IORedis(this.cfg.redisUrl, { maxRetriesPerRequest: null });
      this.queue = new Queue('sync', { connection, prefix: this.cfg.service });
      this.worker = new Worker('sync', async (job) => this.sync.run(job.data.linkId as string, job.data.trigger as Trigger), { connection, prefix: this.cfg.service, concurrency: DEFAULT_LIMITS.global });
    }
    const loop = () => {
      this.tick().catch((e) => this.log.error(`tick failed: ${(e as Error).message}`));
    };
    loop();
    this.timer = setInterval(loop, this.cfg.tickMs);
  }

  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    for (const t of this.timeouts) clearTimeout(t);
    await this.worker?.close();
    await this.queue?.close();
  }

  async tick(now = new Date()): Promise<number> {
    const due = await this.prisma.linkSyncState.findMany({
      where: { nextRunAt: { lte: now }, link: { status: 'ACTIVE' } },
      include: { link: { select: { id: true, provider: true, memberId: true } } },
      orderBy: { nextRunAt: 'asc' },
      take: BATCH,
    });
    const plan = planDispatch(due.map((d) => ({ linkId: d.linkId, provider: d.link.provider, memberId: d.link.memberId, priority: d.activityScore })), now, rng, DEFAULT_LIMITS, this.lastStart);
    for (const p of plan) {
      const st = due.find((d) => d.linkId === p.linkId)!;
      const trigger: Trigger = st.hintFields.length ? 'HINT' : 'SCHEDULED';
      // lease: the link is not due again until the run has had time to finish and reschedule it
      await this.prisma.linkSyncState.update({ where: { linkId: p.linkId }, data: { nextRunAt: new Date(p.startAt.getTime() + LEASE_MS) } });
      this.lastStart[p.provider] = p.startAt;
      const delay = Math.max(0, p.startAt.getTime() - now.getTime());
      if (this.queue) await this.queue.add('sync', { linkId: p.linkId, trigger }, { delay, attempts: 1, jobId: `sync-${p.linkId}-${p.startAt.getTime()}`, removeOnComplete: 1000, removeOnFail: 1000 });
      else {
        const t = setTimeout(() => {
          this.timeouts.delete(t);
          this.sync.run(p.linkId, trigger).catch((e) => this.log.error(`run ${p.linkId}: ${(e as Error).message}`));
        }, delay);
        this.timeouts.add(t);
      }
    }
    await this.outbox.deliver(now);
    await this.prisma.humanApproval.updateMany({ where: { status: 'OPEN', expiresAt: { lt: now } }, data: { status: 'EXPIRED', resolvedAt: now } });
    // local-runner jobs nobody finished (a runner that stopped mid-job)
    await this.prisma.runnerJob.updateMany({ where: { status: { in: ['QUEUED', 'CLAIMED'] }, deadline: { lt: now } }, data: { status: 'EXPIRED', finishedAt: now } });
    const day = now.toISOString().slice(0, 10);
    if (day !== this.lastScanDay) {
      this.lastScanDay = day;
      await this.domain.dailyScan?.(now);
    }
    return plan.length;
  }
}
