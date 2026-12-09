// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * The worker's clock. Each tick: pick due links, plan a staggered batch (safety/dispatch), lease them and start each
 * at its planned time; deliver the outbox; expire stale approvals; once a day, run the expiry scan.
 * With LS_REDIS_URL the runs go through a BullMQ queue (attempts: 1 — the governor, not the queue, decides retries);
 * without it they run in-process.
 */
import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Queue, QueueEvents, Worker } from 'bullmq';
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

/** BullMQ priority (lower runs first): a person waiting, then a targeted refresh, then the routine schedule. */
export const PRIORITY: Record<Trigger, number> = { MANUAL: 1, OVERRIDE: 1, RESUME: 1, HINT: 5, SCHEDULED: 10 };

@Injectable()
export class SchedulerService implements OnModuleDestroy {
  private readonly log = new Logger('Scheduler');
  private timer: NodeJS.Timeout | null = null;
  private lastStart: Record<string, Date> = {};
  private lastScanDay = '';
  private redis: IORedis | null = null;
  private queue: Queue | null = null;
  private localQueue: Queue | null = null;
  private worker: Worker | null = null;
  private localWorker: Worker | null = null;
  private events: QueueEvents | null = null;
  private readonly timeouts = new Set<NodeJS.Timeout>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly sync: SyncService,
    private readonly outbox: OutboxService,
    @Inject(SYNC_DOMAIN) private readonly domain: SyncDomain,
    @Inject(CONFIG) private readonly cfg: Config,
  ) {}

  private lastStartKey(): string {
    return `${this.cfg.service}:lastStart`;
  }

  private async hydrateLastStart(): Promise<void> {
    if (!this.redis) return;
    try {
      const entries = await this.redis.hgetall(this.lastStartKey());
      for (const [provider, iso] of Object.entries(entries)) {
        const d = new Date(iso);
        if (!Number.isNaN(d.getTime())) this.lastStart[provider] = d;
      }
    } catch (e) {
      this.log.warn(`lastStart hydrate failed: ${(e as Error).message}`);
    }
  }

  private async persistLastStart(provider: string, at: Date): Promise<void> {
    if (!this.redis) return;
    await this.redis.hset(this.lastStartKey(), provider, at.toISOString()).catch((e) => {
      this.log.warn(`lastStart persist failed: ${(e as Error).message}`);
    });
  }

  start(): void {
    if (this.cfg.redisUrl) {
      this.redis = new IORedis(this.cfg.redisUrl, { maxRetriesPerRequest: null });
      const connection = new IORedis(this.cfg.redisUrl, { maxRetriesPerRequest: null });
      const localConn = new IORedis(this.cfg.redisUrl, { maxRetriesPerRequest: null });
      this.queue = new Queue('sync', { connection, prefix: this.cfg.service });
      this.localQueue = new Queue('sync-local', { connection: localConn, prefix: this.cfg.service });
      this.worker = new Worker('sync', async (job) => this.sync.run(job.data.linkId as string, job.data.trigger as Trigger), { connection, prefix: this.cfg.service, concurrency: DEFAULT_LIMITS.global });
      // Dedicated pool for LOCAL runner jobs so 15-minute local browser polls cannot starve API/headless sync workers.
      this.localWorker = new Worker('sync-local', async (job) => this.sync.run(job.data.linkId as string, job.data.trigger as Trigger), { connection: localConn, prefix: this.cfg.service, concurrency: 100 });
    }
    const loop = async () => {
      await this.hydrateLastStart();
      await this.tick();
    };
    void loop().catch((e) => this.log.error(`tick failed: ${(e as Error).message}`));
    this.timer = setInterval(() => {
      this.tick().catch((e) => this.log.error(`tick failed: ${(e as Error).message}`));
    }, this.cfg.tickMs);
  }

  /**
   * With Redis, runs a person started (the API's "sync now", resume) go into the same queue at priority 1, so the
   * worker's concurrency limits hold for them too, and the caller waits a little for the result.
   * Without Redis they run in-process, as before.
   */
  attachQueue(): void {
    if (!this.cfg.redisUrl || this.events) return;
    this.queue ??= new Queue('sync', { connection: new IORedis(this.cfg.redisUrl, { maxRetriesPerRequest: null }), prefix: this.cfg.service });
    this.events = new QueueEvents('sync', { connection: new IORedis(this.cfg.redisUrl, { maxRetriesPerRequest: null }), prefix: this.cfg.service });
    this.sync.useQueue(async (linkId, trigger) => {
      const job = await this.queue!.add('sync', { linkId, trigger }, { priority: PRIORITY[trigger], attempts: 1, jobId: `sync-${linkId}-${trigger}-${Date.now()}`, removeOnComplete: 1000, removeOnFail: 1000 });
      return { wait: (ms: number) => job.waitUntilFinished(this.events!, ms).then((r) => r as never).catch(() => null) };
    });
  }

  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    for (const t of this.timeouts) clearTimeout(t);
    await this.worker?.close();
    await this.localWorker?.close();
    await this.events?.close();
    await this.queue?.close();
    await this.localQueue?.close();
    await this.redis?.quit().catch(() => undefined);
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
      await this.persistLastStart(p.provider, p.startAt);
      const delay = Math.max(0, p.startAt.getTime() - now.getTime());
      if (this.queue) {
        const targetQueue = (await this.sync.isLocal(p.linkId)) && this.localQueue ? this.localQueue : this.queue;
        await targetQueue.add('sync', { linkId: p.linkId, trigger }, { delay, priority: PRIORITY[trigger], attempts: 1, jobId: `sync-${p.linkId}-${p.startAt.getTime()}`, removeOnComplete: 1000, removeOnFail: 1000 });
      } else {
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
