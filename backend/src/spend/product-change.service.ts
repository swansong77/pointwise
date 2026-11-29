import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { BenefitPeriod, Prisma } from "@prisma/client";
import { PrismaService } from "../common/prisma.service";
import { effectiveRules, suggestRules } from "../domain/spend";
import { benefitActiveAt, originalName, productLabel, retiredName, utcDay } from "../domain/product-change";
import { RESCAN_DAYS, SpendService } from "./spend.service";

export type ProductChangeMode = "EARLIER" | "CHANGE";

/** How often an earlier benefit renewed, entered by hand (the catalog may not have the earlier card's benefits). */
export const EARLIER_PERIODS: Array<{ period: BenefitPeriod; months: number }> = [
  { period: "MONTHLY", months: 1 },
  { period: "QUARTERLY", months: 3 },
  { period: "SEMIANNUAL", months: 6 },
  { period: "ANNUAL", months: 12 },
];

export interface EarlierBenefitInput {
  name: string;
  amountCents: number;
  period: "MONTHLY" | "QUARTERLY" | "SEMIANNUAL" | "ANNUAL";
}

/**
 * Product changes on a card account (upgrade / downgrade, same account). Two ways to record one:
 *  - EARLIER: "this account was <product> until <date>" (the account already shows its new product, like a Platinum turned Green);
 *  - CHANGE:  "this account becomes <product> on <date>" (switches the account's product now).
 * Either way the earlier product's benefits stay on the account for the dates it had that product (hidden from current lists and
 * totals), the current product's benefits start on the change date, and matching runs again over the last 400 days.
 */
@Injectable()
export class ProductChangeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly spend: SpendService,
  ) {}

  private async account(userId: string, walletCardId: string) {
    const wc = await this.prisma.walletCard.findFirst({
      where: { id: walletCardId, wallet: { userId } },
      select: { id: true, cardId: true, approvedAt: true, card: { select: { name: true } } },
    });
    if (!wc) throw new NotFoundException("Card not found");
    return wc;
  }

  async history(userId: string, walletCardId: string) {
    await this.account(userId, walletCardId);
    const changes = await this.prisma.productChange.findMany({
      where: { walletCardId },
      orderBy: { changedOn: "asc" },
      include: { fromCard: { select: { id: true, name: true } }, toCard: { select: { id: true, name: true } } },
    });
    const retired = await this.prisma.userBenefit.findMany({
      where: { walletCardId, enabled: false, activeUntil: { not: null } },
      orderBy: { name: "asc" },
      select: { id: true, name: true, activeFrom: true, activeUntil: true, usages: { where: { status: { not: "DISMISSED" } }, select: { amountCents: true } } },
    });
    // the user's other accounts of an earlier product: their benefits can be copied instead of typed in
    const sources = await this.prisma.walletCard.findMany({
      where: { wallet: { userId }, id: { not: walletCardId }, cardId: { in: changes.map((c) => c.fromCard.id) } },
      select: { id: true, cardId: true, lastFour: true, card: { select: { name: true } }, benefits: { where: { enabled: true, activeUntil: null }, select: { id: true } } },
    });
    const copySources = changes.flatMap((c) =>
      sources.filter((w) => w.cardId === c.fromCard.id && w.benefits.length).map((w) => ({ changeId: c.id, walletCardId: w.id, label: `${w.card.name} ··${w.lastFour}`, benefits: w.benefits.length })),
    );
    return {
      changes: changes.map((c) => ({ id: c.id, from: c.fromCard, to: c.toCard, changedOn: c.changedOn, recordedAs: c.recordedAs })),
      copySources,
      earlierBenefits: retired.map((b) => ({ id: b.id, name: b.name, activeFrom: b.activeFrom, activeUntil: b.activeUntil, usedCents: b.usages.reduce((a, u) => a + u.amountCents, 0) })),
    };
  }

  async record(userId: string, walletCardId: string, dto: { mode: ProductChangeMode; cardId: string; changedOn: string }, now = new Date()) {
    const wc = await this.account(userId, walletCardId);
    const other = await this.prisma.creditCard.findFirst({ where: { id: dto.cardId, OR: [{ ownerId: null }, { ownerId: userId }] }, select: { id: true, name: true } });
    if (!other) throw new NotFoundException("Card product not found");
    if (other.id === wc.cardId) throw new BadRequestException("That is the account's product already.");
    const changedOn = utcDay(new Date(dto.changedOn));
    if (Number.isNaN(changedOn.getTime())) throw new BadRequestException("A valid date is needed.");
    if (changedOn.getTime() > now.getTime()) throw new BadRequestException("The change date cannot be in the future.");
    if (wc.approvedAt && changedOn.getTime() < utcDay(wc.approvedAt).getTime()) throw new BadRequestException("The change date is before the account was opened.");
    const latest = await this.prisma.productChange.findFirst({ where: { walletCardId }, orderBy: { changedOn: "desc" } });
    if (latest && changedOn.getTime() <= latest.changedOn.getTime()) throw new BadRequestException("Record changes in order: this date is not after the last change.");

    const from = dto.mode === "EARLIER" ? other : { id: wc.cardId, name: wc.card.name };
    const to = dto.mode === "EARLIER" ? { id: wc.cardId, name: wc.card.name } : other;
    const since = latest?.changedOn ?? null;

    // EARLIER: how many benefits the catalog knows for the earlier card (none means the person adds them by hand)
    const catalogBenefits = dto.mode === "EARLIER" ? await this.prisma.benefit.count({ where: { cardId: from.id, isActive: true } }) : null;
    await this.prisma.$transaction(async (tx) => {
      const current = await tx.userBenefit.findMany({
        where: { walletCardId, enabled: true, activeUntil: null },
        include: { category: { select: { slug: true } } },
      });
      if (dto.mode === "EARLIER") {
        // the earlier product's benefits, for the dates the account had it (kept out of current lists: enabled = false)
        const templates = await tx.benefit.findMany({ where: { cardId: from.id, isActive: true }, include: { category: { select: { slug: true } } } });
        await tx.userBenefit.createMany({
          data: templates.map((t) => ({
            walletCardId,
            benefitId: t.id,
            name: retiredName(t.name, from.name, changedOn),
            kind: t.kind,
            // the rules come from the benefit's own name, not the label added to it
            autoRules: (t.autoRules ?? suggestRules({ name: t.name, howIssued: t.howIssued, categorySlug: t.category?.slug })) as Prisma.InputJsonValue,
            period: t.period,
            periodMonths: t.periodMonths,
            basis: t.basis,
            amountPerPeriodCents: t.amountPerPeriodCents,
            categoryId: t.categoryId,
            howIssued: t.howIssued,
            actionNeeded: t.actionNeeded,
            notes: t.notes,
            enabled: false,
            activeFrom: since,
            activeUntil: changedOn,
          })),
          skipDuplicates: true,
        });
        // the current product's benefits start on the change date
        await tx.userBenefit.updateMany({ where: { id: { in: current.filter((b) => !b.activeFrom).map((b) => b.id) } }, data: { activeFrom: changedOn } });
      } else {
        for (const b of current) {
          const rules = b.autoRules ?? (effectiveRules(null, { name: b.name, howIssued: b.howIssued, categorySlug: b.category?.slug }) as unknown);
          const { suggested: _s, ...plain } = rules as Record<string, unknown>;
          await tx.userBenefit.update({
            where: { id: b.id },
            data: { enabled: false, activeUntil: changedOn, name: retiredName(b.name, from.name, changedOn), autoRules: plain as Prisma.InputJsonValue },
          });
        }
        const templates = await tx.benefit.findMany({ where: { cardId: to.id, isActive: true } });
        await tx.userBenefit.createMany({
          data: templates.map((t) => ({
            walletCardId,
            benefitId: t.id,
            name: t.name,
            kind: t.kind,
            autoRules: t.autoRules ?? undefined,
            period: t.period,
            periodMonths: t.periodMonths,
            basis: t.basis,
            amountPerPeriodCents: t.amountPerPeriodCents,
            categoryId: t.categoryId,
            howIssued: t.howIssued,
            actionNeeded: t.actionNeeded,
            notes: t.notes,
            activeFrom: changedOn,
          })),
          skipDuplicates: true,
        });
        await tx.walletCard.update({ where: { id: walletCardId }, data: { cardId: to.id } });
      }
      await tx.productChange.create({ data: { walletCardId, fromCardId: from.id, toCardId: to.id, changedOn, recordedAs: dto.mode } });
      await tx.auditLog.create({ data: { actorId: userId, action: "wallet.product-change", entity: "WalletCard", entityId: walletCardId, diff: { from: from.name, to: to.name, changedOn: changedOn.toISOString().slice(0, 10), mode: dto.mode } } });
    });
    const released = await this.releaseOutOfRange(walletCardId);
    const rescan = await this.spend.rescan(userId, { walletCardId, days: RESCAN_DAYS }, now);
    return { ...(await this.history(userId, walletCardId)), rescan, released, catalogBenefits, summary: `${productLabel(from.name)} until ${changedOn.toISOString().slice(0, 10)}, ${productLabel(to.name)} since.` };
  }

  /**
   * Adds a benefit the account had under an earlier product, by hand: for cards the catalog has no benefits for, or one it left out.
   * It belongs to the dates of that change (from the change before it, or the account's start, until the change date), is kept out of
   * current lists and totals, and the last 400 days are matched again.
   */
  async addEarlierBenefit(userId: string, walletCardId: string, changeId: string, dto: EarlierBenefitInput, now = new Date()) {
    await this.account(userId, walletCardId);
    const change = await this.prisma.productChange.findFirst({ where: { id: changeId, walletCardId }, include: { fromCard: { select: { name: true } } } });
    if (!change) throw new NotFoundException("Product change not found");
    const p = EARLIER_PERIODS.find((x) => x.period === dto.period);
    const name = dto.name.trim().replace(/\s+/g, " ");
    if (!p) throw new BadRequestException("Choose how often the benefit renewed.");
    if (!name) throw new BadRequestException("A name is needed.");
    const before = await this.prisma.productChange.findFirst({ where: { walletCardId, changedOn: { lt: change.changedOn } }, orderBy: { changedOn: "desc" } });
    const stored = retiredName(name, change.fromCard.name, change.changedOn);
    if (await this.prisma.userBenefit.findUnique({ where: { walletCardId_name: { walletCardId, name: stored } }, select: { id: true } }))
      throw new ConflictException("This account already has that earlier benefit.");
    await this.prisma.userBenefit.create({
      data: {
        walletCardId,
        name: stored,
        kind: "CREDIT",
        period: p.period,
        periodMonths: p.months,
        basis: "CALENDAR",
        amountPerPeriodCents: dto.amountCents,
        // the rules come from the benefit's own name ("Annual hotel credit" → hotel), not from the label added to it
        autoRules: suggestRules({ name }) as unknown as Prisma.InputJsonValue,
        enabled: false,
        activeFrom: before?.changedOn ?? null,
        activeUntil: change.changedOn,
      },
    });
    await this.prisma.auditLog.create({ data: { actorId: userId, action: "wallet.product-change.benefit-added", entity: "WalletCard", entityId: walletCardId, diff: { name: stored, amountCents: dto.amountCents, period: dto.period } } });
    const rescan = await this.spend.rescan(userId, { walletCardId, days: RESCAN_DAYS }, now);
    return { ...(await this.history(userId, walletCardId)), rescan };
  }

  /** Copies the benefits another of the user's accounts of the earlier product has, as that product's benefits on this account. */
  async copyEarlierBenefits(userId: string, walletCardId: string, changeId: string, sourceWalletCardId: string, now = new Date()) {
    await this.account(userId, walletCardId);
    const change = await this.prisma.productChange.findFirst({ where: { id: changeId, walletCardId }, include: { fromCard: { select: { name: true } } } });
    if (!change) throw new NotFoundException("Product change not found");
    const source = await this.prisma.walletCard.findFirst({ where: { id: sourceWalletCardId, wallet: { userId } }, select: { id: true, cardId: true } });
    if (!source || source.id === walletCardId || source.cardId !== change.fromCardId) throw new BadRequestException("Choose one of your accounts of the earlier card.");
    const before = await this.prisma.productChange.findFirst({ where: { walletCardId, changedOn: { lt: change.changedOn } }, orderBy: { changedOn: "desc" } });
    const benefits = await this.prisma.userBenefit.findMany({
      where: { walletCardId: source.id, enabled: true, activeUntil: null },
      include: { category: { select: { slug: true } } },
    });
    if (!benefits.length) throw new BadRequestException("That account has no benefits to copy.");
    const created = await this.prisma.userBenefit.createMany({
      data: benefits.map((b) => {
        const rules = b.autoRules ?? (effectiveRules(null, { name: b.name, howIssued: b.howIssued, categorySlug: b.category?.slug }) as unknown);
        const { suggested: _s, ...plain } = rules as Record<string, unknown>;
        return {
          walletCardId,
          benefitId: b.benefitId,
          name: retiredName(b.name, change.fromCard.name, change.changedOn),
          kind: b.kind,
          autoRules: plain as Prisma.InputJsonValue,
          period: b.period,
          periodMonths: b.periodMonths,
          basis: b.basis,
          amountPerPeriodCents: b.amountPerPeriodCents,
          categoryId: b.categoryId,
          howIssued: b.howIssued,
          actionNeeded: b.actionNeeded,
          notes: b.notes,
          enabled: false,
          activeFrom: before?.changedOn ?? null,
          activeUntil: change.changedOn,
        };
      }),
      skipDuplicates: true,
    });
    await this.prisma.auditLog.create({ data: { actorId: userId, action: "wallet.product-change.benefits-copied", entity: "WalletCard", entityId: walletCardId, diff: { from: source.id, copied: created.count } } });
    const rescan = await this.spend.rescan(userId, { walletCardId, days: RESCAN_DAYS }, now);
    return { ...(await this.history(userId, walletCardId)), rescan, copied: created.count };
  }

  /** A benefit this account used to have, with the last day it had it (no product change needed): kept out of today's lists, matched to credits from when it existed. */
  async addEndedBenefit(userId: string, walletCardId: string, dto: EarlierBenefitInput & { endedOn: string }, now = new Date()) {
    const wc = await this.account(userId, walletCardId);
    const p = EARLIER_PERIODS.find((x) => x.period === dto.period);
    const name = dto.name.trim().replace(/\s+/g, " ");
    if (!p) throw new BadRequestException("Choose how often the benefit renewed.");
    if (!name) throw new BadRequestException("A name is needed.");
    const endedOn = utcDay(new Date(dto.endedOn));
    if (Number.isNaN(endedOn.getTime())) throw new BadRequestException("A valid date is needed.");
    if (endedOn.getTime() > now.getTime()) throw new BadRequestException("The end date cannot be in the future.");
    const stored = retiredName(name, wc.card.name, endedOn);
    if (await this.prisma.userBenefit.findUnique({ where: { walletCardId_name: { walletCardId, name: stored } }, select: { id: true } }))
      throw new ConflictException("This account already has that benefit.");
    await this.prisma.userBenefit.create({
      data: {
        walletCardId,
        name: stored,
        kind: "CREDIT",
        period: p.period,
        periodMonths: p.months,
        basis: "CALENDAR",
        amountPerPeriodCents: dto.amountCents,
        autoRules: suggestRules({ name }) as unknown as Prisma.InputJsonValue,
        enabled: false,
        activeFrom: null,
        activeUntil: endedOn,
      },
    });
    await this.prisma.auditLog.create({ data: { actorId: userId, action: "wallet.product-change.benefit-added", entity: "WalletCard", entityId: walletCardId, diff: { name: stored, amountCents: dto.amountCents, period: dto.period, ended: true } } });
    const rescan = await this.spend.rescan(userId, { walletCardId, days: RESCAN_DAYS }, now);
    return { ...(await this.history(userId, walletCardId)), rescan };
  }

  /** Removes an earlier benefit (one added by hand or from the catalog) that is not wanted; its matches go with it and credits are matched again. */
  async removeEarlierBenefit(userId: string, walletCardId: string, benefitId: string, now = new Date()) {
    await this.account(userId, walletCardId);
    const b = await this.prisma.userBenefit.findFirst({ where: { id: benefitId, walletCardId, enabled: false, activeUntil: { not: null } }, select: { id: true, name: true } });
    if (!b) throw new NotFoundException("Earlier benefit not found");
    await this.prisma.userBenefit.delete({ where: { id: b.id } });
    await this.prisma.auditLog.create({ data: { actorId: userId, action: "wallet.product-change.benefit-removed", entity: "WalletCard", entityId: walletCardId, diff: { name: b.name } } });
    const rescan = await this.spend.rescan(userId, { walletCardId, days: RESCAN_DAYS }, now);
    return { ...(await this.history(userId, walletCardId)), rescan };
  }

  /** Undoes the most recent change on this account (a wrong date or product), then matches again. */
  async undoLatest(userId: string, walletCardId: string, now = new Date()) {
    await this.account(userId, walletCardId);
    const latest = await this.prisma.productChange.findFirst({ where: { walletCardId }, orderBy: { changedOn: "desc" } });
    if (!latest) throw new NotFoundException("No product change to undo");
    const at = latest.changedOn;
    await this.prisma.$transaction(async (tx) => {
      if (latest.recordedAs === "EARLIER") {
        await tx.userBenefit.deleteMany({ where: { walletCardId, enabled: false, activeUntil: at } });
        await tx.userBenefit.updateMany({ where: { walletCardId, activeFrom: at }, data: { activeFrom: null } });
      } else {
        await tx.userBenefit.deleteMany({ where: { walletCardId, activeFrom: at, benefitId: { not: null } } });
        const retired = await tx.userBenefit.findMany({ where: { walletCardId, enabled: false, activeUntil: at } });
        for (const b of retired) await tx.userBenefit.update({ where: { id: b.id }, data: { enabled: true, activeUntil: null, name: originalName(b.name) } });
        await tx.walletCard.update({ where: { id: walletCardId }, data: { cardId: latest.fromCardId } });
      }
      await tx.productChange.delete({ where: { id: latest.id } });
      await tx.auditLog.create({ data: { actorId: userId, action: "wallet.product-change.undone", entity: "WalletCard", entityId: walletCardId } });
    });
    const released = await this.releaseOutOfRange(walletCardId);
    const rescan = await this.spend.rescan(userId, { walletCardId, days: RESCAN_DAYS }, now);
    return { ...(await this.history(userId, walletCardId)), rescan, released };
  }

  /**
   * Automatic matches whose date is no longer in their benefit's product dates (for example a Platinum-era credit matched to the
   * Green Card's benefit before the history was recorded) are released, so the re-check can give them to the right product's benefit.
   * Matches a person entered or confirmed by hand are left alone.
   */
  private async releaseOutOfRange(walletCardId: string): Promise<number> {
    const benefits = await this.prisma.userBenefit.findMany({
      where: { walletCardId },
      select: { activeFrom: true, activeUntil: true, usages: { where: { source: { in: ["AUTO_PURCHASE", "AUTO_CREDIT"] } }, select: { id: true, usedOn: true, source: true } } },
    });
    const ids = benefits.flatMap((b) => b.usages.filter((u) => !benefitActiveAt(b, u.usedOn, u.source === "AUTO_CREDIT" ? "CREDIT" : "PURCHASE")).map((u) => u.id));
    if (!ids.length) return 0;
    await this.prisma.$transaction([
      this.prisma.benefitDetection.deleteMany({ where: { usageId: { in: ids }, status: "DETECTED" } }),
      this.prisma.benefitUsage.deleteMany({ where: { id: { in: ids }, verification: { not: "REJECTED" } } }),
    ]);
    return ids.length;
  }
}
