// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * Transactional outbox and delivery. enqueue() runs inside the warehouse transaction; deliver() posts pending events
 * to the tenant's webhook, signed (events/signing.ts), at least once, with an event id for the receiver to dedupe.
 * Events also stay readable through GET /v1/events, so a tenant without a webhook can pull them.
 */
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PlatformConfig as Config, CONFIG } from '../config';
import { Observation, Tier } from '../core/types';
import { PrismaService } from '../prisma.service';
import { masterKey, open } from '../vault/envelope';
import { EVENT_ID_HEADER, nextDeliveryAt, SERVICE_HEADER, sign, SIGNATURE_HEADER } from './signing';
import { EVENT_SCHEMA, EventEnvelope, EventSubject } from './contract';

export interface EnqueueInput {
  tenantId: string;
  memberId: string;
  subject: EventSubject | null;
  linkId: string | null;
  tier: Tier | null;
  reliability: number | null;
  type: string;
  dedupeKey: string;
  observations: Observation[];
  detail: Record<string, unknown>;
  now: Date;
}

@Injectable()
export class OutboxService {
  private readonly log = new Logger('Outbox');

  constructor(
    private readonly prisma: PrismaService,
    @Inject(CONFIG) private readonly cfg: Config,
  ) {}

  /** false when an event with this dedupe key already exists (a replayed run) */
  async enqueue(tx: Prisma.TransactionClient, e: EnqueueInput): Promise<boolean> {
    const dedupeKey = e.dedupeKey.slice(0, 160);
    if (await tx.outboxEvent.findUnique({ where: { tenantId_dedupeKey: { tenantId: e.tenantId, dedupeKey } } })) return false;
    const member = await tx.member.findUniqueOrThrow({ where: { id: e.memberId }, include: { household: { select: { id: true, externalRef: true } } } });
    const created = await tx.outboxEvent.create({ data: { tenantId: e.tenantId, type: e.type, dedupeKey, payload: {}, nextAttemptAt: e.now } });
    const envelope: EventEnvelope = {
      schema: EVENT_SCHEMA,
      service: this.cfg.service,
      id: created.id,
      type: e.type,
      occurredAt: e.now.toISOString(),
      household: { id: member.household.id, externalRef: member.household.externalRef },
      member: { id: member.id, externalRef: member.externalRef, displayName: member.displayName },
      subject: e.subject,
      link: e.linkId && e.tier ? { id: e.linkId, tier: e.tier } : null,
      reliability: e.reliability,
      observations: e.observations.map((o) => ({ ...o, value: o.value as never, observedAt: o.observedAt.toISOString() })),
      detail: e.detail,
    };
    await tx.outboxEvent.update({ where: { id: created.id }, data: { payload: envelope as unknown as Prisma.InputJsonValue } });
    return true;
  }

  private webhookAllowed(url: string): boolean {
    try {
      const u = new URL(url);
      return u.protocol === 'https:' || (u.protocol === 'http:' && this.cfg.webhookHttpHosts.includes(u.hostname));
    } catch {
      return false;
    }
  }

  /** Delivers due events, oldest first. Returns how many were delivered. */
  async deliver(now = new Date(), limit = 50, http: typeof fetch = fetch): Promise<number> {
    const due = await this.prisma.outboxEvent.findMany({ where: { deliveredAt: null, nextAttemptAt: { lte: now } }, orderBy: { createdAt: 'asc' }, take: limit });
    const tenants = new Map<string, { url: string | null; secret: string | null }>();
    let delivered = 0;
    for (const ev of due) {
      if (!tenants.has(ev.tenantId)) {
        const t = await this.prisma.tenant.findUnique({ where: { id: ev.tenantId }, select: { webhookUrl: true, webhookSecretEnc: true } });
        tenants.set(ev.tenantId, { url: t?.webhookUrl ?? null, secret: t?.webhookSecretEnc ? open(masterKey(this.cfg.masterKey), t.webhookSecretEnc, `wh:${ev.tenantId}`).toString('utf8') : null });
      }
      const t = tenants.get(ev.tenantId)!;
      if (!t.url || !t.secret || !this.webhookAllowed(t.url)) {
        // no webhook: the event waits in the pull API; check again in an hour
        await this.prisma.outboxEvent.update({ where: { id: ev.id }, data: { nextAttemptAt: new Date(now.getTime() + 3_600_000), lastError: 'no webhook configured' } });
        continue;
      }
      const body = JSON.stringify(ev.payload);
      let error: string | null = null;
      try {
        const r = await http(t.url, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json', [SIGNATURE_HEADER]: sign(t.secret, body, now), [EVENT_ID_HEADER]: ev.id, [SERVICE_HEADER]: this.cfg.service }, body, signal: AbortSignal.timeout(10_000) });
        if (r.status < 200 || r.status >= 300) error = `HTTP ${r.status}`;
      } catch (e) {
        error = (e as Error).name === 'TimeoutError' ? 'timeout' : 'network error';
      }
      const attempts = ev.attempts + 1;
      if (!error) {
        delivered++;
        await this.prisma.outboxEvent.update({ where: { id: ev.id }, data: { deliveredAt: now, attempts, lastError: null } });
      } else {
        const next = nextDeliveryAt(attempts, now);
        await this.prisma.outboxEvent.update({ where: { id: ev.id }, data: { attempts, lastError: error, nextAttemptAt: next ?? new Date(now.getTime() + 365 * 86_400_000) } });
        this.log.warn(`event ${ev.id} (${ev.type}) not delivered: ${error}`);
      }
    }
    return delivered;
  }
}
