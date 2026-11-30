// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma.service';

/** Keys never written to the audit log, whatever a caller passes. */
const SECRET_KEYS = /pass(word)?|secret|token|cookie|code|credential|authorization/i;

export function scrub(detail: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!detail) return undefined;
  return Object.fromEntries(Object.entries(detail).map(([k, v]) => [k, SECRET_KEYS.test(k) ? '[redacted]' : v]));
}

export interface AuditEntry {
  tenantId?: string | null;
  actor: string;
  action: string;
  provider?: string | null;
  linkId?: string | null;
  outcome: string;
  durationMs?: number;
  detail?: Record<string, unknown>;
}

/** Append-only audit trail. Insert is the only operation this service exposes. */
@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async log(e: AuditEntry): Promise<void> {
    await this.prisma.auditLog.create({
      data: { tenantId: e.tenantId ?? null, actor: e.actor.slice(0, 80), action: e.action.slice(0, 32), provider: e.provider ?? null, linkId: e.linkId ?? null, outcome: e.outcome.slice(0, 32), durationMs: e.durationMs, detail: (scrub(e.detail) ?? undefined) as Prisma.InputJsonValue | undefined },
    });
  }
}
