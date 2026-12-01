// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * The local runner hand-off. For a LOCAL provider, the governed run (sync.service) asks this service to run the
 * recipe: a RunnerJob is queued for the tenant, the member's paired runner claims it (GET /v1/runner/jobs), runs it
 * in the member's own browser and posts the result. The governed run waits for that result, so backoff, caps, health,
 * audit and events all apply exactly as for a headless run. Nothing secret is in a job: the runner gets the recipe and
 * the hint fields, never a credential.
 */
import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { PlatformConfig as Config, CONFIG } from '../config';
import { SyncSignalError } from '../core/types';
import { Recipe } from '../connectors/agent/recipe';
import { RunnerBridge, RunnerJobSpec, RunnerResult, RunnerResultSchema } from '../connectors/agent/recipe.connector';
import { ConnectorContext } from '../connectors/sdk/connector';
import { PrismaService } from '../prisma.service';

/** a runner that polled within this window counts as running */
export const RUNNER_ONLINE_MS = 2 * 60_000;
export const PAIR_CODE_MINUTES = 10;

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const pairHash = (code: string) => createHash('sha256').update(code.replace(/[^A-Z0-9]/gi, '').toUpperCase()).digest('hex');

export function newPairCode(): string {
  const b = randomBytes(10);
  const s = [...b].map((x) => ALPHABET[x % ALPHABET.length]).join('');
  return `${s.slice(0, 5)}-${s.slice(5, 10)}`;
}

@Injectable()
export class RunnerService implements RunnerBridge {
  /** how often a waiting run looks for the result (tests shorten it) */
  pollMs = 1000;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(CONFIG) private readonly cfg: Config,
  ) {}

  async online(tenantId: string, now = new Date()): Promise<boolean> {
    return (await this.prisma.runner.count({ where: { tenantId, revokedAt: null, lastSeenAt: { gte: new Date(now.getTime() - RUNNER_ONLINE_MS) } } })) > 0;
  }

  async run(ctx: ConnectorContext, recipe: Recipe, spec: RunnerJobSpec): Promise<RunnerResult> {
    if (!(await this.online(ctx.tenantId))) throw new SyncSignalError('UNAVAILABLE', 'PointWise Sync is not running on your computer (bash sync.sh runner start)');
    const deadline = new Date(Date.now() + this.cfg.runnerJobMinutes * 60_000);
    const job = await this.prisma.runnerJob.create({ data: { tenantId: ctx.tenantId, linkId: ctx.linkId, provider: recipe.provider, kind: spec.kind, spec: { hintFields: spec.hintFields, action: spec.action ? { type: spec.action.type, key: spec.action.key } : null }, deadline } });
    await ctx.audit('RUNNER_JOB', 'QUEUED', { jobId: job.id, kind: spec.kind });
    for (;;) {
      await new Promise((r) => setTimeout(r, this.pollMs));
      const j = await this.prisma.runnerJob.findUnique({ where: { id: job.id } });
      if (!j) throw new SyncSignalError('UNAVAILABLE', 'the runner job disappeared');
      if (j.status === 'DONE' || j.status === 'FAILED') {
        await ctx.audit('RUNNER_JOB', j.status, { jobId: job.id });
        const parsed = RunnerResultSchema.safeParse(j.result ?? {});
        if (!parsed.success) throw new SyncSignalError('UNAVAILABLE', 'the runner sent a result that is not valid');
        return parsed.data;
      }
      if (j.status === 'EXPIRED' || Date.now() > deadline.getTime()) {
        await this.prisma.runnerJob.updateMany({ where: { id: job.id, status: { in: ['QUEUED', 'CLAIMED'] } }, data: { status: 'EXPIRED', finishedAt: new Date() } });
        await ctx.audit('RUNNER_JOB', 'EXPIRED', { jobId: job.id, claimed: j.status === 'CLAIMED' });
        throw new SyncSignalError(j.status === 'CLAIMED' ? 'SESSION_EXPIRED' : 'UNAVAILABLE', j.status === 'CLAIMED' ? 'the member did not finish in the PointWise Sync window in time' : 'PointWise Sync did not pick up the job');
      }
    }
  }
}

/**
 * The member's consent (a link permission) for PointWise Sync to fill in their sign-in in their own browser, with the
 * credential from the vault. Without it a LOCAL link keeps no password and the member signs in themselves.
 */
export const FILL_SIGN_IN = 'FILL_SIGN_IN';

/**
 * Whether a runner's request may carry a password: over HTTPS (behind the proxy) or to this computer. Never over plain
 * HTTP across a network, where anyone on it could read it.
 */
export function safeToRelease(req: { headers: Record<string, string | string[] | undefined> }): boolean {
  const h = (k: string) => String((Array.isArray(req.headers[k]) ? req.headers[k]![0] : req.headers[k]) ?? '').toLowerCase();
  if (h('x-forwarded-proto').split(',')[0].trim() === 'https') return true;
  const host = h('host').replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}
