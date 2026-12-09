/**
 * The benefit warehouse. Applies observations to cards, benefit periods, usage and offers, and writes the matching
 * events to the outbox in the same transaction. Usage is append-only (BenefitUsageEvent, deduplicated by evidence).
 */
import { Injectable } from '@nestjs/common';
import { BenefitDefinition, BenefitInstance, CardAccount, OfferProgram, OfferState, Prisma } from '@prisma/client';
import { createHash } from 'crypto';
import { BenefitObservation, Observation, Schedule, Tier } from '../core/types';
import { normalizeProductCode } from '../core/catalog';
import { matchDefinition } from '../engine/matching';
import { nextOfferState } from '../engine/offers';
import { periodFor, valueFor } from '../engine/periods';
import { OutboxService } from '../platform/events/outbox.service';
import { PrismaService } from '../platform/prisma.service';
import { SinkContext } from '../platform/sync/domain';

type Tx = Prisma.TransactionClient;
type Inst = BenefitInstance & { definition: BenefitDefinition };

export const cardSubject = (c: Pick<CardAccount, 'id' | 'issuer' | 'product' | 'last4'>, label: string | null = null) => ({ id: c.id, kind: 'CARD', provider: c.issuer, type: c.product, last4: c.last4, label });
const hash = (...p: unknown[]) => createHash('sha256').update(p.map((x) => (x instanceof Date ? x.toISOString() : String(x ?? ''))).join('|')).digest('hex').slice(0, 40);
const statusOf = (used: number, value: number) => (used <= 0 ? 'AVAILABLE' : used >= value ? 'USED' : 'PARTIAL');
const SOURCE: Record<Tier | 'USER', string> = { API: 'API', EMAIL: 'EMAIL', AGENT: 'AGENT', USER: 'USER' };

export interface ApplyResult {
  changes: number;
  events: number;
}

@Injectable()
export class BenefitWarehouse {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
  ) {}

  /** Makes sure each benefit of the card has an instance for the period containing `at`; returns them. */
  async ensureInstances(tx: Tx, card: CardAccount, at: Date): Promise<{ instances: Inst[]; created: Inst[] }> {
    const defs = await tx.benefitDefinition.findMany({ where: { product: card.product } });
    const instances: Inst[] = [];
    const created: Inst[] = [];
    for (const def of defs) {
      const p = periodFor(def.schedule as Schedule, at, card.anniversary);
      let inst = await tx.benefitInstance.findUnique({ where: { cardId_definitionId_periodStart: { cardId: card.id, definitionId: def.id, periodStart: p.start } }, include: { definition: true } });
      if (!inst) {
        // enrollment usually carries over from the previous period
        const prev = await tx.benefitInstance.findFirst({ where: { cardId: card.id, definitionId: def.id, periodStart: { lt: p.start } }, orderBy: { periodStart: 'desc' } });
        inst = await tx.benefitInstance.create({
          data: { tenantId: card.tenantId, cardId: card.id, definitionId: def.id, periodStart: p.start, periodEnd: p.end, valueCents: valueFor(def.valueCents, def.overrides as Record<string, number> | null, p), enrollment: def.enrollmentRequired ? (prev?.enrollment === 'ENROLLED' ? 'ENROLLED' : 'REQUIRED') : 'NOT_REQUIRED' },
          include: { definition: true },
        });
        created.push(inst);
      }
      instances.push(inst);
    }
    return { instances, created };
  }

  private async cardFor(tx: Tx, ctx: SinkContext, provider: string, cardKey: string | null | undefined, last4?: string | null): Promise<CardAccount | null> {
    if (cardKey && cardKey !== 'primary') {
      const exact = await tx.cardAccount.findUnique({ where: { memberId_externalKey: { memberId: ctx.memberId, externalKey: cardKey } } });
      if (exact) return exact;
    }
    const cards = await tx.cardAccount.findMany({ where: { memberId: ctx.memberId } });
    const l4 = last4 ?? (/^\d{4,5}$/.test(cardKey ?? '') ? cardKey : null);
    if (l4) {
      const issuerHits = cards.filter((c) => c.issuer === provider && c.last4 && (c.last4.endsWith(l4) || l4.endsWith(c.last4)));
      if (issuerHits.length === 1) return issuerHits[0];
      const anyHits = cards.filter((c) => c.last4 && (c.last4.endsWith(l4) || l4.endsWith(c.last4)));
      if (anyHits.length === 1) return anyHits[0];
    }
    if (!cardKey || cardKey === 'primary') {
      const sameIssuer = cards.filter((c) => c.issuer === provider);
      return sameIssuer.length === 1 ? sameIssuer[0] : null;
    }
    return null;
  }

  async apply(ctx: SinkContext, all: Observation[]): Promise<ApplyResult> {
    const obs = all as BenefitObservation[];
    const res: ApplyResult = { changes: 0, events: 0 };
    // cards first, so the rest can refer to them
    const order = { CARD: 0, ENROLLMENT: 1, TRACKER: 2, CREDIT: 3, OFFER: 4 } as const;
    for (const o of [...obs].sort((a, b) => order[a.entity] - order[b.entity])) {
      const r = await this.prisma.$transaction((tx) => this.applyOne(tx, ctx, o));
      res.changes += r.changes;
      res.events += r.events;
    }
    return res;
  }

  private async applyOne(tx: Tx, ctx: SinkContext, o: BenefitObservation): Promise<ApplyResult> {
    let changes = 0;
    let events = 0;
    const emit = async (type: string, card: CardAccount, dedupe: string, detail: Record<string, unknown>) => {
      if (await this.outbox.enqueue(tx, { tenantId: ctx.tenantId, memberId: ctx.memberId, subject: cardSubject(card), linkId: ctx.linkId, tier: ctx.tier, reliability: ctx.reliability, type, dedupeKey: `${type}:${dedupe}`, observations: [o], detail, now: ctx.now })) events++;
    };

    if (o.entity === 'CARD') {
      const v = o.value;
      const product = normalizeProductCode(o.provider, v.product);
      const existing = await tx.cardAccount.findUnique({ where: { memberId_externalKey: { memberId: ctx.memberId, externalKey: v.key } } });
      const card = await tx.cardAccount.upsert({
        where: { memberId_externalKey: { memberId: ctx.memberId, externalKey: v.key } },
        create: { tenantId: ctx.tenantId, memberId: ctx.memberId, issuer: o.provider, product, externalKey: v.key, last4: v.last4 ?? null, anniversary: v.anniversary ?? null, linkId: ctx.linkId },
        update: { product, last4: v.last4 ?? undefined, anniversary: v.anniversary ?? undefined, linkId: ctx.linkId ?? undefined },
      });
      if (!existing) changes++;
      await this.ensureInstances(tx, card, ctx.now);
      return { changes, events };
    }

    const v = o.value as { cardKey: string | null; last4?: string | null };
    const card = await this.cardFor(tx, ctx, o.provider, v.cardKey, v.last4);
    if (!card) return { changes, events };

    if (o.entity === 'OFFER') {
      const x = o.value;
      const prev = await tx.merchantOffer.findUnique({ where: { cardId_externalKey: { cardId: card.id, externalKey: x.externalKey } } });
      const state = nextOfferState((prev?.state as OfferState) ?? null, x.state, x.expiresAt, ctx.now) as OfferState;
      const offer = await tx.merchantOffer.upsert({
        where: { cardId_externalKey: { cardId: card.id, externalKey: x.externalKey } },
        create: { tenantId: ctx.tenantId, cardId: card.id, program: x.program as OfferProgram, externalKey: x.externalKey, merchant: x.merchant, title: x.title, spendCents: x.spendCents ?? null, rewardCents: x.rewardCents ?? null, percentBp: x.percentBp ?? null, capCents: x.capCents ?? null, expiresAt: x.expiresAt ?? null, state, lastSeenAt: ctx.now },
        update: { merchant: x.merchant, title: x.title, spendCents: x.spendCents ?? undefined, rewardCents: x.rewardCents ?? undefined, percentBp: x.percentBp ?? undefined, capCents: x.capCents ?? undefined, expiresAt: x.expiresAt ?? undefined, state, lastSeenAt: ctx.now },
      });
      if (!prev || prev.state !== state) {
        changes++;
        const type = state === 'ADDED' ? 'OfferAdded' : state === 'USED' ? 'OfferUsed' : state === 'AVAILABLE' ? 'OfferAvailable' : null;
        if (type) await emit(type, card, `${offer.id}:${state}`, offerDetail(offer));
        // an add the member approved is now confirmed by a read
        if (state === 'ADDED') await tx.offerEnrollmentRequest.updateMany({ where: { offerId: offer.id, status: 'PENDING' }, data: { status: 'DONE', result: 'seen added on a read', doneAt: ctx.now } });
      }
      return { changes, events };
    }

    const { instances } = await this.ensureInstances(tx, card, o.entity === 'CREDIT' ? o.value.postedAt : ctx.now);
    const defs = instances.map((i) => i.definition);
    if (o.entity === 'ENROLLMENT') {
      const def = matchDefinition(o.value.name, defs);
      const inst = def && instances.find((i) => i.definitionId === def.id);
      if (!inst || !inst.definition.enrollmentRequired) return { changes, events };
      const want = o.value.enrolled ? 'ENROLLED' : 'REQUIRED';
      if (inst.enrollment !== want) {
        await tx.benefitInstance.update({ where: { id: inst.id }, data: { enrollment: want } });
        changes++;
        await emit('BenefitEnrollmentChanged', card, `${inst.id}:${want}`, { ...instanceDetail(inst), enrollment: want });
      }
      return { changes, events };
    }

    if (o.entity === 'TRACKER') {
      const def = matchDefinition(o.value.name, defs);
      const inst = def && instances.find((i) => i.definitionId === def.id);
      if (!inst) return { changes, events };
      const used = o.value.usedCents;
      const value = o.value.totalCents ?? inst.valueCents;
      if (used <= inst.usedCents && value === inst.valueCents) return { changes, events };
      const delta = Math.max(0, used - inst.usedCents);
      const evidence = hash('tracker', inst.id, used, value);
      if (delta > 0) await tx.benefitUsageEvent.upsert({ where: { instanceId_evidenceHash: { instanceId: inst.id, evidenceHash: evidence } }, create: { instanceId: inst.id, amountCents: delta, source: SOURCE[ctx.tier], reliability: ctx.reliability, observedAt: o.observedAt, evidenceHash: evidence, note: 'issuer tracker' }, update: {} });
      const updated = await tx.benefitInstance.update({ where: { id: inst.id }, data: { usedCents: Math.max(used, inst.usedCents), valueCents: value, status: statusOf(Math.max(used, inst.usedCents), value) }, include: { definition: true } });
      changes++;
      if (delta > 0) await emit('BenefitUsed', card, `${inst.id}:${used}`, { ...instanceDetail(updated), amountCents: delta, source: SOURCE[ctx.tier] });
      return { changes, events };
    }

    // CREDIT: one statement credit
    const c = o.value as { merchant: string; amountCents: number; postedAt: Date };
    const def = matchDefinition(c.merchant, defs, c.amountCents);
    const inst = def && instances.find((i) => i.definitionId === def.id);
    if (!inst) return { changes, events };
    const evidence = hash('credit', card.id, c.merchant.toLowerCase(), c.amountCents, c.postedAt.toISOString().slice(0, 10));
    const exists = await tx.benefitUsageEvent.findUnique({ where: { instanceId_evidenceHash: { instanceId: inst.id, evidenceHash: evidence } } });
    if (exists) return { changes, events };
    await tx.benefitUsageEvent.create({ data: { instanceId: inst.id, amountCents: c.amountCents, source: SOURCE[ctx.tier], reliability: ctx.reliability, observedAt: o.observedAt, evidenceHash: evidence, note: `statement credit: ${c.merchant}`.slice(0, 200) } });
    // Avoid double-counting when a cumulative issuer tracker already captured this period's utilization.
    const trackerEvents = await tx.benefitUsageEvent.findMany({ where: { instanceId: inst.id }, select: { amountCents: true, note: true } });
    const hasTracker = trackerEvents.some((e) => e.note === 'issuer tracker');
    const nonTrackerSum = trackerEvents.filter((e) => e.note !== 'issuer tracker').reduce((s, e) => s + e.amountCents, 0);
    const used = hasTracker ? Math.max(inst.usedCents, nonTrackerSum) : inst.usedCents + c.amountCents;
    const updated = await tx.benefitInstance.update({ where: { id: inst.id }, data: { usedCents: used, status: statusOf(used, inst.valueCents) }, include: { definition: true } });
    changes++;
    await emit('BenefitUsed', card, `${inst.id}:credit:${evidence}`, { ...instanceDetail(updated), amountCents: c.amountCents, source: SOURCE[ctx.tier] });
    return { changes, events };
  }

  /** Tier 4: the member confirms they used a benefit (reliability 60). */
  async confirmUsage(tenantId: string, instanceId: string, amountCents: number, by: string, now: Date) {
    return this.prisma.$transaction(async (tx) => {
      const inst = await tx.benefitInstance.findFirst({ where: { id: instanceId, tenantId }, include: { definition: true, card: true } });
      if (!inst) return null;
      const evidence = hash('user', instanceId, amountCents, by, now.toISOString());
      await tx.benefitUsageEvent.create({ data: { instanceId, amountCents, source: 'USER', reliability: 60, observedAt: now, evidenceHash: evidence, note: 'confirmed by the member' } });
      const used = inst.usedCents + amountCents;
      const updated = await tx.benefitInstance.update({ where: { id: instanceId }, data: { usedCents: used, status: statusOf(used, inst.valueCents) }, include: { definition: true } });
      const o: BenefitObservation = { provider: inst.card.issuer, entity: 'CREDIT', field: 'credit', value: { cardKey: inst.card.externalKey, merchant: inst.definition.name, amountCents, postedAt: now }, rule: 'user:confirm', ruleConfidence: 100, observedAt: now };
      await this.outbox.enqueue(tx, { tenantId, memberId: inst.card.memberId, subject: cardSubject(inst.card), linkId: null, tier: null, reliability: 60, type: 'BenefitUsed', dedupeKey: `BenefitUsed:${instanceId}:user:${evidence}`, observations: [o], detail: { ...instanceDetail(updated), amountCents, source: 'USER' }, now });
      return updated;
    });
  }
}

export const instanceDetail = (i: Inst) => ({ instanceId: i.id, definitionCode: i.definition.code, name: i.definition.name, category: i.definition.category, periodStart: i.periodStart.toISOString(), periodEnd: i.periodEnd.toISOString(), valueCents: i.valueCents, usedCents: i.usedCents, remainingCents: Math.max(0, i.valueCents - i.usedCents), enrollment: i.enrollment });

export const offerDetail = (o: { id: string; externalKey: string; program: string; merchant: string; title: string; spendCents: number | null; rewardCents: number | null; percentBp: number | null; capCents: number | null; expiresAt: Date | null; state: string }) => ({ offerId: o.id, externalKey: o.externalKey, program: o.program, merchant: o.merchant, title: o.title, spendCents: o.spendCents, rewardCents: o.rewardCents, percentBp: o.percentBp, capCents: o.capCents, expiresAt: o.expiresAt?.toISOString() ?? null, state: o.state });
