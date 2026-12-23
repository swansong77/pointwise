/**
 * The loyalty warehouse. Applies normalized observations to accounts, history and certificates, and writes the
 * matching outbox events in the same transaction (so an event exists exactly when its change does).
 * History is append-only: a BalanceSnapshot or StatusSnapshot is added when the value changes, never updated.
 */
import { Injectable } from '@nestjs/common';
import { CertificateCategory, Prisma, ProgramKind, SyncTier } from '@prisma/client';
import { createHash } from 'crypto';
import { estimateValueCents, providerInfo } from '../core/providers';
import { NormalizedObservation, Observation, Tier } from '../core/types';
import { accountSubject, LoyaltyEventType as EventType } from '../events/types';
import { OutboxService } from '../platform/events/outbox.service';
import { PrismaService } from '../platform/prisma.service';
import { encryptForTenant } from './account-number';

type Tx = Prisma.TransactionClient;

export interface ApplyContext {
  tenantId: string;
  memberId: string;
  linkId: string | null;
  tier: Tier;
  reliability: number;
  now: Date;
}

export interface ApplyResult {
  accounts: number;
  changes: number;
  events: number;
}

const key = (...p: unknown[]) => createHash('sha256').update(p.map((x) => (x instanceof Date ? x.toISOString() : String(x))).join('|')).digest('hex').slice(0, 40);

@Injectable()
export class WarehouseService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
  ) {}

  async apply(ctx: ApplyContext, all: Observation[]): Promise<ApplyResult> {
    const obs = all as NormalizedObservation[];
    const byProvider = new Map<string, NormalizedObservation[]>();
    for (const o of obs) byProvider.set(o.provider, [...(byProvider.get(o.provider) ?? []), o]);
    const res: ApplyResult = { accounts: 0, changes: 0, events: 0 };
    for (const [provider, list] of byProvider) {
      const r = await this.prisma.$transaction((tx) => this.applyProvider(tx, ctx, provider, list));
      res.accounts += 1;
      res.changes += r.changes;
      res.events += r.events;
    }
    return res;
  }

  private async applyProvider(tx: Tx, ctx: ApplyContext, provider: string, list: NormalizedObservation[]) {
    const info = providerInfo(provider);
    let changes = 0;
    let events = 0;
    const emit = async (type: EventType, accountId: string | null, dedupe: string, observations: NormalizedObservation[], detail: Record<string, unknown> = {}) => {
      const a = accountId ? await tx.loyaltyAccount.findUnique({ where: { id: accountId } }) : null;
      if (await this.outbox.enqueue(tx, { tenantId: ctx.tenantId, memberId: ctx.memberId, subject: a ? accountSubject(a) : { id: `${ctx.memberId}:${provider}`, kind: 'CASHBACK_ACCOUNT', provider, type: 'CASHBACK', last4: null, label: null }, linkId: ctx.linkId, tier: ctx.tier, reliability: ctx.reliability, type, dedupeKey: `${type}:${dedupe}`, observations, detail, now: ctx.now })) events++;
    };

    // cash back has its own table
    const cash = list.filter((o) => o.entity === 'CASHBACK');
    for (const o of cash) {
      const v = o.value as { balanceCents: number; pendingCents?: number; lifetimeCents?: number; expiresAt?: Date | null };
      const prev = await tx.cashbackAccount.findUnique({ where: { memberId_provider: { memberId: ctx.memberId, provider } } });
      await tx.cashbackAccount.upsert({
        where: { memberId_provider: { memberId: ctx.memberId, provider } },
        create: { tenantId: ctx.tenantId, memberId: ctx.memberId, provider, balanceCents: v.balanceCents, pendingCents: v.pendingCents ?? 0, lifetimeCents: v.lifetimeCents ?? 0, expiresAt: v.expiresAt ?? null, lastSyncAt: ctx.now },
        update: { balanceCents: v.balanceCents, pendingCents: v.pendingCents ?? undefined, lifetimeCents: v.lifetimeCents ?? undefined, expiresAt: v.expiresAt === undefined ? undefined : v.expiresAt, lastSyncAt: ctx.now },
      });
      if (!prev || prev.balanceCents !== v.balanceCents) {
        changes++;
        await emit('PointsUpdated', null, key(ctx.memberId, provider, 'cash', prev?.balanceCents ?? null, v.balanceCents, o.observedAt), [o], { cashback: true });
      }
    }
    const rest = list.filter((o) => o.entity !== 'CASHBACK');
    if (!rest.length) return { changes, events };

    const acct = await tx.loyaltyAccount.upsert({
      where: { memberId_provider: { memberId: ctx.memberId, provider } },
      create: { tenantId: ctx.tenantId, memberId: ctx.memberId, provider, programType: info.kind as ProgramKind, lastSyncAt: ctx.now, lastTier: ctx.tier as SyncTier },
      update: { lastSyncAt: ctx.now, lastTier: ctx.tier as SyncTier },
    });
    const num = (f: string) => rest.find((o) => o.entity === 'ACCOUNT' && o.field === f)?.value as number | undefined;
    const date = (f: string) => rest.find((o) => o.entity === 'ACCOUNT' && o.field === f)?.value as Date | undefined;
    const data: Prisma.LoyaltyAccountUpdateInput = {};

    const rawBalance = num('balance');
    const balance = rawBalance !== undefined && rawBalance >= 0 ? Math.round(rawBalance) : undefined;
    const rawPending = num('pendingBalance');
    const pending = rawPending !== undefined && rawPending >= 0 ? Math.round(rawPending) : undefined;

    const subObs = rest.filter((o) => o.entity === 'SUB_ACCOUNT' && o.field === 'cardBalance');
    const emittedSubs: Array<{ externalKey: string; subType: string; label: string; last4: string | null; balance: number; pendingBalance: number | null; status: string; observedAt: string }> = [];
    // cards read again with the same balances are not a change: no new snapshot, no event
    let subsChanged = false;
    for (const so of subObs) {
      const v = so.value as { externalKey: string; subType: string; label: string; last4: string | null; balance: number; pendingBalance?: number | null; status?: string };
      if (!Number.isFinite(v.balance) || v.balance < 0) continue;
      const cleanBal = Math.round(v.balance);
      const cleanPend = typeof v.pendingBalance === 'number' && v.pendingBalance >= 0 ? Math.round(v.pendingBalance) : null;
      const had = await tx.subAccountSnapshot.findUnique({ where: { accountId_externalKey: { accountId: acct.id, externalKey: v.externalKey } } });
      if (!had || had.balance !== cleanBal || (had.pendingBalance ?? null) !== cleanPend || had.label !== v.label || had.status !== (v.status ?? 'ACTIVE')) subsChanged = true;
      await tx.subAccountSnapshot.upsert({
        where: { accountId_externalKey: { accountId: acct.id, externalKey: v.externalKey } },
        create: {
          accountId: acct.id,
          externalKey: v.externalKey,
          subType: v.subType,
          label: v.label,
          last4: v.last4,
          balance: cleanBal,
          pendingBalance: cleanPend,
          status: v.status ?? 'ACTIVE',
          observedAt: so.observedAt,
        },
        update: {
          label: v.label,
          ...(v.last4 ? { last4: v.last4 } : {}),
          balance: cleanBal,
          pendingBalance: cleanPend,
          status: v.status ?? 'ACTIVE',
          observedAt: so.observedAt,
        },
      });
      emittedSubs.push({
        externalKey: v.externalKey,
        subType: v.subType,
        label: v.label,
        last4: v.last4,
        balance: cleanBal,
        pendingBalance: cleanPend,
        status: v.status ?? 'ACTIVE',
        observedAt: so.observedAt.toISOString(),
      });
    }
    const effectiveBalance =
      balance !== undefined
        ? balance
        : emittedSubs.length > 0
          ? emittedSubs.reduce((sum, s) => sum + s.balance, 0)
          : undefined;

    const balObs = rest.filter((o) => o.entity === 'ACCOUNT' && ['balance', 'pendingBalance', 'expiresAt'].includes(o.field));
    if (effectiveBalance !== undefined && (effectiveBalance !== acct.balance || (pending ?? null) !== (acct.pendingBalance ?? null) || subsChanged)) {
      data.balance = effectiveBalance;
      data.pendingBalance = pending ?? null;
      data.estimatedValueCents = estimateValueCents(provider, effectiveBalance);
      const observedAt = (rest.find((o) => o.field === 'balance') ?? subObs[0])!.observedAt;
      await tx.balanceSnapshot.create({ data: { accountId: acct.id, balance: effectiveBalance, pending: pending ?? null, tier: ctx.tier as SyncTier, observedAt } });
      changes++;
      await emit('PointsUpdated', acct.id, key(acct.id, acct.balance, effectiveBalance, emittedSubs.length, observedAt), [...balObs, ...subObs], {
        previous: acct.balance,
        ...(balance !== undefined ? { reportedTotal: balance } : {}),
        ...(emittedSubs.length > 0 ? { subAccounts: emittedSubs } : {}),
      });
    }
    const exp = date('expiresAt');
    if (exp && exp.getTime() !== acct.expiresAt?.getTime()) {
      data.expiresAt = exp;
      changes++;
      if (balance === undefined || balance === acct.balance) await emit('PointsUpdated', acct.id, key(acct.id, 'exp', exp), balObs, {});
    }
    const number = rest.find((o) => o.entity === 'ACCOUNT' && o.field === 'accountNumber')?.value as string | undefined;
    if (number) {
      const last4 = number.replace(/\s/g, '').slice(-4);
      if (last4 !== acct.accountLast4) {
        data.accountLast4 = last4;
        data.accountNumberEnc = await encryptForTenant(tx, ctx.tenantId, number);
      }
    }

    const level = rest.find((o) => o.entity === 'ACCOUNT' && o.field === 'statusLevel')?.value as string | undefined;
    const status = rest.find((o) => o.entity === 'STATUS')?.value as { level: string; expiresAt: Date | null; progress?: number | null; required?: number | null } | undefined;
    const effectiveLevel = level ?? status?.level;
    const statusValidThrough = status?.expiresAt ?? date('statusDeadline') ?? null;
    const statusProgress = status?.progress ?? null;
    const statusRequired = status?.required ?? null;
    if (effectiveLevel || status) {
      const lastStatus = await tx.statusSnapshot.findFirst({ where: { accountId: acct.id }, orderBy: { observedAt: 'desc' } });
      const levelChanged = !!(effectiveLevel && effectiveLevel !== acct.statusLevel);
      const progressChanged =
        !!status &&
        (!lastStatus ||
          lastStatus.level !== (effectiveLevel ?? lastStatus.level) ||
          (lastStatus.validThrough?.getTime() ?? null) !== (statusValidThrough?.getTime() ?? null) ||
          (lastStatus.progress ?? null) !== statusProgress ||
          (lastStatus.required ?? null) !== statusRequired);
      if (levelChanged || progressChanged) {
        const snapLevel = effectiveLevel ?? acct.statusLevel ?? lastStatus?.level ?? 'UNKNOWN';
        const observedAt = (rest.find((o) => o.entity === 'STATUS') ?? rest.find((o) => o.field === 'statusLevel'))?.observedAt ?? ctx.now;
        await tx.statusSnapshot.create({ data: { accountId: acct.id, level: snapLevel, validThrough: statusValidThrough, progress: statusProgress, required: statusRequired, observedAt } });
        changes++;
      }
      if (levelChanged) {
        data.statusLevel = effectiveLevel;
        const observedAt = rest.find((o) => o.field === 'statusLevel')?.observedAt ?? ctx.now;
        await emit('StatusChanged', acct.id, key(acct.id, acct.statusLevel, effectiveLevel, observedAt), rest.filter((o) => o.entity === 'STATUS' || o.field === 'statusLevel' || o.field === 'statusDeadline'), { previous: acct.statusLevel });
      }
    }

    for (const o of rest.filter((x) => x.entity === 'CERTIFICATE')) {
      const v = o.value as { category: string; name: string; expiresAt: Date | null; quantity: number; valueCents?: number | null; pointCap?: number | null; externalKey?: string };
      const externalKey = (v.externalKey ?? key(v.category, v.name, v.expiresAt ?? 'none')).slice(0, 120);
      const exists = await tx.certificate.findUnique({ where: { accountId_externalKey: { accountId: acct.id, externalKey } } });
      if (exists) {
        const nextName = v.name.slice(0, 160);
        const changed =
          exists.name !== nextName ||
          exists.quantity !== v.quantity ||
          exists.valueCents !== (v.valueCents ?? null) ||
          exists.pointCap !== (v.pointCap ?? null) ||
          (exists.expiresAt?.getTime() ?? null) !== (v.expiresAt?.getTime() ?? null);
        if (changed) {
          await tx.certificate.update({
            where: { id: exists.id },
            data: { name: nextName, quantity: v.quantity, valueCents: v.valueCents ?? null, pointCap: v.pointCap ?? null, expiresAt: v.expiresAt },
          });
          changes++;
        }
        continue;
      }
      await tx.certificate.create({ data: { tenantId: ctx.tenantId, accountId: acct.id, externalKey, category: v.category as CertificateCategory, name: v.name.slice(0, 160), quantity: v.quantity, valueCents: v.valueCents ?? null, pointCap: v.pointCap ?? null, expiresAt: v.expiresAt } });
      changes++;
      await emit('CertificateAdded', acct.id, key(acct.id, externalKey), [o], {});
    }

    if (Object.keys(data).length) await tx.loyaltyAccount.update({ where: { id: acct.id }, data });
    return { changes, events };
  }
}
