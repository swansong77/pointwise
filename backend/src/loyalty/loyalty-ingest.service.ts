import { DROP_REASONS, implausibleDrop } from '../domain/sanity';
import { BadRequestException, Injectable, Module, NotFoundException } from '@nestjs/common';
import { BalanceVerificationStatus, LoyaltyDataSource, LoyaltyEventKind, ObservationOutcome, Prisma } from '@prisma/client';
import { createHash } from 'crypto';
import { PrismaService } from '../common/prisma.service';
import { decideUpdate, FieldState, Incoming, refreshConfidence, SOURCE_RELIABILITY, SourceType } from '../domain/loyalty-provenance';
import { ParsedObservation } from '../domain/loyalty-email';
import { parseConditions } from '../domain/loyalty-conditions';
import { ALIASES, catalogByCode, codesOf } from '../domain/program-catalog';
import { canonicalProgramCode, cardExternalKey, looksLikeCardProduct, matchWalletCard, normalizeLast4, programSubAccountStrategy, reconcileAccountBalance, resolveCardEcosystem, sanitizePoints, slugCardName, validateCardIdentityCandidate, WalletCardCandidate } from '../domain/balance-reconciliation';

const ACCOUNT_FIELDS = ['balance', 'pendingBalance', 'lifetimePoints', 'statusLevel', 'statusDeadline', 'expiresAt', 'lastActivityAt'] as const;
type AccountField = (typeof ACCOUNT_FIELDS)[number];
const DATE_FIELDS = new Set<string>(['statusDeadline', 'expiresAt', 'lastActivityAt']);
const LOYALTY_SOURCE_OF: Record<SourceType, 'MANUAL' | 'IMPORT' | 'EMAIL'> = { OFFICIAL_API: 'IMPORT', AGGREGATOR: 'IMPORT', EMAIL: 'EMAIL', STATEMENT: 'IMPORT', EXTENSION: 'IMPORT', AI_DETECTED: 'IMPORT', MANUAL: 'MANUAL' };
/** LoyaltySyncRun.method for each source (≤ 16 chars) */
const methodOf = (t: SourceType): string => (t === 'OFFICIAL_API' ? 'API' : t === 'AI_DETECTED' ? 'EXTENSION' : t);
const ACTIVITY_KINDS = new Set(['EARN', 'BONUS', 'PURCHASE', 'REDEEM', 'EXPIRE', 'TRANSFER_IN', 'TRANSFER_OUT', 'ADJUST']);

const NON_NEGATIVE_FIELDS = new Set<string>(['balance', 'pendingBalance', 'lifetimePoints']);

export interface SubAccountObservationInput {
  cardName: string;
  last4?: string | null;
  balance: number;
  pendingBalance?: number | null;
  status?: 'ACTIVE' | 'STALE' | 'UNAVAILABLE' | 'ARCHIVED';
  subType?: 'CARD' | 'SUB_POOL' | 'SHARED_MEMBER' | 'PROMO_BUCKET';
  observedAt?: Date;
  providerAccountId?: string | null;
  accountHolderName?: string | null;
}

export interface IngestContext {
  userId: string;
  /** registry program code or bank currency code */
  programCode: string;
  sourceType: SourceType;
  /** parser rule set, extractor or import that produced the observations */
  method: string;
  /** hash of the message / statement / snapshot (no content is stored) */
  evidenceHash: string;
  /** digits the message mentions, to choose between several accounts of one program */
  memberDigits?: string | null;
  /** only this household member's accounts may be matched (a member's own mailbox or alert address) */
  profileId?: string | null;
  now: Date;
  /** overrides the source's default reliability */
  reliability?: number;
  /** the member explicitly overrides what is stored (manual edits) */
  force?: boolean;
  /** update this exact account instead of resolving one from the program (manual edits, custom programs) */
  accountId?: string;
  /** structured per-card balances detected alongside or inside this capture */
  cards?: SubAccountObservationInput[];
  /** portal-displayed aggregate program balance when captured separately from card tiles */
  reportedTotal?: number | null;
  /** groups multiple manual switcher steps into one reconciliation check */
  captureSessionId?: string | null;
}

export interface FieldChange {
  field: string;
  from: unknown;
  to: unknown;
  outcome: ObservationOutcome;
  reason: string;
}

export interface IngestResult {
  accountId: string | null;
  program: string;
  /** why nothing could be applied */
  unmatched: string | null;
  observations: number;
  applied: number;
  confirmed: number;
  kept: number;
  conflicts: number;
  pending: number;
  duplicates: number;
  changes: FieldChange[];
  verification?: {
    status: BalanceVerificationStatus;
    calculatedBalance: number | null;
    reportedBalance: number | null;
    delta: number | null;
    cardsUpdated: number;
  };
}

export const evidenceHashOf = (...parts: Array<string | number | Date | null | undefined>): string =>
  createHash('sha256')
    .update(parts.map((p) => (p instanceof Date ? p.toISOString() : String(p ?? ''))).join('|'))
    .digest('hex');

type Prov = Record<string, { sourceType: SourceType; reliability: number; observedAt: string; verification: 'UNVERIFIED' | 'CROSS_CONFIRMED' }>;
const toJson = (v: unknown): Prisma.InputJsonValue => (v instanceof Date ? v.toISOString() : v === undefined ? null : (v as Prisma.InputJsonValue)) ?? Prisma.JsonNull as never;

/** The single funnel every loyalty observation passes through (email, statement, extension, manual, future APIs). */
const isPurchase = (name: string): boolean => {
  const c = validateCardIdentityCandidate(name);
  return !c.ok && c.reason === 'MERCHANT_OR_TRANSACTION';
};
/** What a saved row becomes when it was a purchase, not a card: kept for the record, out of the list and the sum. */
const NOT_A_CARD = { active: false, status: 'ARCHIVED' as const, lastError: 'This was a purchase in the activity list, not a card.' };

@Injectable()
export class LoyaltyIngestService {
  constructor(private readonly prisma: PrismaService) {}

  private async accountFor(userId: string, programCode: string, digits?: string | null, profileId?: string | null) {
    const code = programCode.toUpperCase();
    // the program's every code: HH_HONORS and HILTON_POINTS, F9_FRONTIER and FRONTIER_MILES (program-catalog.ts)
    const p = catalogByCode(code);
    const codes = p ? codesOf(p) : [code];
    const accounts = await this.prisma.loyaltyAccount.findMany({ where: { userId, ...(profileId && { profileId }), OR: [{ program: { code: { in: codes } } }, { currency: { code: { in: codes } } }] }, include: { program: { select: { name: true, kind: true } }, currency: { select: { name: true } } } });
    if (!accounts.length) return { account: null, why: `No ${code} account to update. Add it in PointWise (Loyalty → Add account), then try again.` };
    if (digits) {
      const hit = accounts.filter((a) => a.accountLast4 && (a.accountLast4.toUpperCase().endsWith(digits.toUpperCase()) || digits.toUpperCase().endsWith(a.accountLast4.toUpperCase())));
      if (hit.length === 1) return { account: hit[0], why: null };
    }
    if (accounts.length === 1) return { account: accounts[0], why: null };
    return { account: null, why: `More than one ${code} account and the message does not say which (member digits ${digits ?? 'not found'}).` };
  }

  /** Points this reading's own activity, or the account's last 30 days of activity, say went out (redeemed, expired, transferred). */
  private async pointsOut(accountId: string, observations: ParsedObservation[], now: Date): Promise<number> {
    const inBatch = observations
      .filter((o) => o.entity === 'ACCOUNT' && o.field === 'activity' && DROP_REASONS.has((o.value as { kind: string }).kind))
      .reduce((sum, o) => sum + Math.abs(Number((o.value as { points: number }).points) || 0), 0);
    const recent = await this.prisma.loyaltyEvent.aggregate({ where: { accountId, kind: { in: ['REDEEM', 'EXPIRE', 'TRANSFER_OUT'] }, occurredAt: { gte: new Date(now.getTime() - 30 * 86_400_000) } }, _sum: { points: true } });
    return inBatch + Math.abs(recent._sum.points ?? 0);
  }

  private async byId(userId: string, id: string) {
    const account = await this.prisma.loyaltyAccount.findFirst({ where: { id, userId }, include: { program: { select: { name: true, kind: true } }, currency: { select: { name: true } } } });
    return { account, why: account ? null : 'Account not found.' };
  }

  private currentState(a: { provenance: unknown; updatedAt: Date; createdAt?: Date; balanceObservedAt?: Date | null } & Record<string, unknown>, field: AccountField): FieldState | null {
    const raw = a[field];
    const empty = raw == null || raw === 0 || raw === '';
    const prov = ((a.provenance ?? {}) as Prov)[field];
    if (prov) return { value: raw, sourceType: prov.sourceType, reliability: prov.reliability, observedAt: new Date(prov.observedAt) };
    // without provenance, when the value was last known: not updatedAt, which any unrelated edit moves forward and
    // would make every older e-mail look stale
    const known = (field === 'balance' ? a.balanceObservedAt : null) ?? a.createdAt ?? a.updatedAt;
    return empty ? null : { value: raw, sourceType: 'MANUAL', reliability: SOURCE_RELIABILITY.MANUAL, observedAt: known };
  }

  /** Applies a batch of observations for one program. Idempotent per evidence hash. */
  async apply(ctx: IngestContext, parsed: ParsedObservation[]): Promise<IngestResult> {
    // a status entity carries the level and deadline, so the plain account fields would only repeat them;
    // an observation cannot come from the future (a statement's period end may be ahead of today)
    const hasStatus = parsed.some((o) => o.entity === 'STATUS');
    const observations = parsed
      .filter((o) => !(hasStatus && o.entity === 'ACCOUNT' && (o.field === 'statusLevel' || o.field === 'statusDeadline')))
      .map((o) => (o.observedAt > ctx.now ? { ...o, observedAt: ctx.now } : o));
    const result: IngestResult = { accountId: null, program: ctx.programCode, unmatched: null, observations: observations.length + (ctx.cards?.length ?? 0), applied: 0, confirmed: 0, kept: 0, conflicts: 0, pending: 0, duplicates: 0, changes: [] };
    if (!observations.length && !ctx.cards?.length) return result;
    const { account, why } = ctx.accountId
      ? await this.byId(ctx.userId, ctx.accountId)
      : await this.accountFor(ctx.userId, ctx.programCode, ctx.memberDigits, ctx.profileId);
    if (!account) {
      result.unmatched = why;
      await this.prisma.loyaltySyncRun.create({ data: { userId: ctx.userId, method: methodOf(ctx.sourceType), trigger: 'EVENT', status: 'PARTIAL', finishedAt: new Date(), observations: observations.length, error: why } });
      return result;
    }
    result.accountId = account.id;
    const run = await this.prisma.loyaltySyncRun.create({ data: { userId: ctx.userId, accountId: account.id, method: methodOf(ctx.sourceType), trigger: ctx.force ? 'MANUAL' : 'EVENT', status: 'OK' } });
    const reliability = ctx.reliability ?? SOURCE_RELIABILITY[ctx.sourceType];
    let acct = account;
    const prov: Prov = { ...((account.provenance ?? {}) as Prov) };
    const data: Prisma.LoyaltyAccountUpdateInput = {};
    let touched = false;
    let seq = 0;

    const log = async (o: ParsedObservation, entity: string, entityId: string | null, field: string, outcome: ObservationOutcome, reason: string, stored: unknown, discriminator = '', subAccountId?: string) => {
      const dedupeKey = `${ctx.evidenceHash}:${entity}:${account.id}:${field}${discriminator}`.slice(0, 200);
      try {
        await this.prisma.loyaltyObservation.create({ data: { userId: ctx.userId, accountId: account.id, subAccountId, entity, entityId, field, value: toJson(o.value), sourceType: ctx.sourceType as LoyaltyDataSource, reliability, observedAt: o.observedAt, method: `${ctx.method}:${o.rule}`.slice(0, 80), evidenceHash: ctx.evidenceHash, dedupeKey, outcome, reason, storedValue: stored === undefined ? undefined : toJson(stored), resolvedAt: outcome === 'ACCEPTED' || outcome === 'CONFIRMED' || outcome === 'REJECTED' ? ctx.now : null } });
        return true;
      } catch (e) {
        if ((e as { code?: string }).code === 'P2002') {
          result.duplicates++;
          return false;
        }
        throw e;
      }
    };
    const count = (o: ObservationOutcome) => {
      if (o === 'ACCEPTED') result.applied++;
      else if (o === 'CONFIRMED') result.confirmed++;
      else if (o === 'KEPT') result.kept++;
      else if (o === 'CONFLICT') result.conflicts++;
      else if (o === 'PENDING') result.pending++;
    };

    // the member turned program e-mails off for this account: keep what the e-mail said as history, change nothing
    if (ctx.sourceType === 'EMAIL' && account.emailUpdates === false) {
      for (const o of observations) {
        if (await log(o, o.entity, null, o.field, 'KEPT', 'E-mail updates are off for this account.', undefined)) count('KEPT');
      }
      await this.prisma.loyaltySyncRun.update({ where: { id: run.id }, data: { finishedAt: new Date(), observations: result.observations, changes: 0, status: 'OK', detail: { kept: result.kept, duplicates: result.duplicates, emailUpdatesOff: true } as Prisma.InputJsonValue } });
      return result;
    }

    const existingSubCount = await this.prisma.subAccountBalance.count({ where: { loyaltyAccountId: account.id, active: true, subType: 'CARD' } });
    const strategy = programSubAccountStrategy(ctx.programCode);
    const hasSubAccountFlow = Boolean(ctx.cards?.length || (existingSubCount > 0 && strategy === 'ADDITIVE_CARDS'));
    const parentObsBalance = observations.find((o) => o.entity === 'ACCOUNT' && o.field === 'balance' && typeof o.value === 'number')?.value as number | undefined;

    for (const o of observations) {
      if (o.entity === 'ACCOUNT' && (ACCOUNT_FIELDS as readonly string[]).includes(o.field)) {
        const field = o.field as AccountField;
        if (NON_NEGATIVE_FIELDS.has(field) && sanitizePoints(o.value) === null) {
          const fresh = await log(o, 'ACCOUNT', account.id, field, 'REJECTED', 'Negative or invalid point balance rejected.', (acct as Record<string, unknown>)[field], `:neg:${seq++}`);
          if (fresh) result.changes.push({ field, from: (acct as Record<string, unknown>)[field], to: o.value, outcome: 'REJECTED', reason: 'Negative or invalid point balance rejected.' });
          continue;
        }
        // When sub-account card balances govern an additive program (e.g. CHASE_UR), a standalone parent text reading
        // records reportedBalance and reconciles below instead of overwriting the summed balance directly.
        if (field === 'balance' && hasSubAccountFlow) continue;
        const incoming: Incoming = { value: o.value, sourceType: ctx.sourceType, reliability, observedAt: o.observedAt };
        const cur = this.currentState(acct as never, field);
        let decision = ctx.force ? { ...decideUpdate(field, null, incoming, ctx.now), action: 'ACCEPT' as const, reason: 'Member override.', verification: 'UNVERIFIED' as const } : decideUpdate(field, cur, incoming, ctx.now);
        if (!ctx.force && field === 'balance' && decision.action === 'ACCEPT' && typeof o.value === 'number') {
          const held = implausibleDrop({ before: cur ? Number(cur.value) : null, after: o.value, reliability, explainedPoints: await this.pointsOut(account.id, observations, ctx.now) });
          if (held) decision = { ...decision, action: 'CONFLICT', reason: held };
        }
        const outcome: ObservationOutcome = decision.action === 'ACCEPT' ? 'ACCEPTED' : decision.action === 'CONFIRM' ? 'CONFIRMED' : decision.action === 'KEEP' ? 'KEPT' : decision.action === 'CONFLICT' ? 'CONFLICT' : 'PENDING';
        const fresh = await log(o, 'ACCOUNT', account.id, field, outcome, decision.reason, cur?.value);
        if (!fresh) continue;
        count(outcome);
        if (outcome === 'ACCEPTED' || outcome === 'CONFIRMED') {
          const next = decision.next!;
          prov[field] = { sourceType: next.sourceType, reliability: next.reliability, observedAt: next.observedAt.toISOString(), verification: decision.verification };
          touched = true;
          if (outcome === 'ACCEPTED') {
            if (ctx.force) {
              await this.prisma.loyaltyObservation.updateMany?.({
                where: { userId: ctx.userId, accountId: account.id, entity: 'ACCOUNT', field, outcome: { in: ['CONFLICT', 'PENDING'] }, resolvedAt: null },
                data: { outcome: 'REJECTED', resolvedAt: ctx.now },
              });
            }
            const before = (acct as Record<string, unknown>)[field];
            (data as Record<string, unknown>)[field] = o.value;
            (acct as Record<string, unknown>)[field] = o.value;
            result.changes.push({ field, from: before, to: o.value, outcome, reason: decision.reason });
            if (field === 'balance' && typeof o.value === 'number' && o.value !== before) {
              const delta = o.value - (Number(before) || 0);
              await this.prisma.loyaltyEvent.create({ data: { userId: ctx.userId, accountId: account.id, kind: 'ADJUST', points: delta, balanceAfter: o.value, occurredAt: o.observedAt, note: `Balance from ${ctx.sourceType.toLowerCase()} (${ctx.method})` } });
              data.balanceSource = ctx.sourceType as LoyaltyDataSource;
              data.balanceObservedAt = o.observedAt;
            }
          }
        } else if (outcome === 'CONFLICT' || outcome === 'PENDING') {
          result.changes.push({ field, from: cur?.value, to: o.value, outcome, reason: decision.reason });
        }
      } else if (o.entity === 'ACCOUNT' && o.field === 'activity') {
        const v = o.value as { kind: string; points: number; occurredAt: Date; balanceAfter?: number; note?: string };
        if (!ACTIVITY_KINDS.has(v.kind)) continue;
        const fresh = await log(o, 'ACCOUNT', account.id, 'activity', 'ACCEPTED', `Recorded ${v.kind.toLowerCase()} of ${Math.abs(v.points).toLocaleString('en-US')}.`, undefined, `:${seq++}`);
        if (!fresh) continue;
        count('ACCEPTED');
        const signed = ['REDEEM', 'EXPIRE', 'TRANSFER_OUT'].includes(v.kind) ? -Math.abs(v.points) : v.points;
        await this.prisma.loyaltyEvent.create({ data: { userId: ctx.userId, accountId: account.id, kind: v.kind as LoyaltyEventKind, points: signed, balanceAfter: v.balanceAfter ?? Number((acct as { balance: number }).balance), occurredAt: v.occurredAt ?? o.observedAt, note: v.note ?? `From ${ctx.sourceType.toLowerCase()} (${ctx.method})` } });
        // activity resets the expiration clock for most programs, so the last activity date follows the newest one
        const when = v.occurredAt ?? o.observedAt;
        if (['EARN', 'BONUS', 'PURCHASE', 'TRANSFER_IN', 'TRANSFER_OUT', 'REDEEM'].includes(v.kind) && (!acct.lastActivityAt || when > acct.lastActivityAt)) {
          data.lastActivityAt = when;
          (acct as { lastActivityAt: Date | null }).lastActivityAt = when;
          prov.lastActivityAt = { sourceType: ctx.sourceType, reliability, observedAt: when.toISOString(), verification: 'UNVERIFIED' };
          touched = true;
        }
      } else if (o.entity === 'ACCOUNT' && o.field === 'expiringPoints') {
        const fresh = await log(o, 'ACCOUNT', account.id, 'expiringPoints', 'ACCEPTED', `${Number(o.value).toLocaleString('en-US')} points are due to expire (recorded as a notice).`, undefined);
        if (fresh) count('ACCEPTED');
      } else if (o.entity === 'CERTIFICATE') {
        await this.applyCertificate(ctx, acct, o, reliability, log, count, result);
      } else if (o.entity === 'STATUS') {
        await this.applyStatus(ctx, acct, o, reliability, log, count, result, data, prov);
        touched = true;
      }
    }

    if (hasSubAccountFlow) {
      const cardSum = (ctx.cards ?? []).reduce((sum, c) => sum + Math.max(0, c.balance), 0);
      const cardMatchesParent = Boolean(
        parentObsBalance !== undefined &&
        ctx.cards &&
        ctx.cards.length > 1 &&
        ctx.cards.some((c) => c.balance === parentObsBalance) &&
        cardSum !== parentObsBalance,
      );
      const reportedInput = ctx.reportedTotal !== undefined
        ? ctx.reportedTotal
        : parentObsBalance !== undefined && !cardMatchesParent
          ? sanitizePoints(parentObsBalance)
          : undefined;
      await this.applySubAccounts(ctx, acct, reliability, reportedInput, log, count, result, data, prov);
      touched = true;
    }

    const changed = result.applied + result.confirmed > 0;
    if (touched || changed) {
      const balProv = prov.balance;
      data.provenance = prov as unknown as Prisma.InputJsonValue;
      data.refreshedAt = ctx.now;
      data.source = LOYALTY_SOURCE_OF[ctx.sourceType];
      if (changed) data.lastSuccessfulRefreshAt = ctx.now;
      if (balProv) data.refreshConfidence = refreshConfidence(balProv.reliability, new Date(balProv.observedAt), ctx.now);
      await this.prisma.loyaltyAccount.update({ where: { id: account.id }, data });
    }
    await this.prisma.loyaltySyncRun.update({ where: { id: run.id }, data: { finishedAt: new Date(), observations: result.observations, changes: result.applied, status: result.duplicates === result.observations ? 'OK' : result.conflicts + result.pending > 0 ? 'PARTIAL' : 'OK', detail: { applied: result.applied, confirmed: result.confirmed, kept: result.kept, conflicts: result.conflicts, pending: result.pending, duplicates: result.duplicates } as Prisma.InputJsonValue } });
    return result;
  }

  private async applyCertificate(
    ctx: IngestContext,
    account: { id: string; profileId: string; programId: string | null },
    o: ParsedObservation,
    reliability: number,
    log: (o: ParsedObservation, entity: string, entityId: string | null, field: string, outcome: ObservationOutcome, reason: string, stored: unknown, discriminator?: string) => Promise<boolean>,
    count: (o: ObservationOutcome) => void,
    result: IngestResult,
  ) {
    const v = o.value as { category: 'FREE_NIGHT' | 'COMPANION' | 'UPGRADE'; name: string; expiresAt: Date | null; pointCap: number | null; quantity: number; number?: string | null; conditionsText?: string };
    const key = evidenceHashOf(ctx.programCode, v.category, v.expiresAt ? v.expiresAt.toISOString().slice(0, 10) : '', v.number ?? '').slice(0, 40);
    const existing = await this.prisma.loyaltyCertificate.findFirst({ where: { userId: ctx.userId, profileId: account.profileId, externalKey: key } });
    const conditions = v.conditionsText ? parseConditions(v.conditionsText) : null;
    const incoming: Incoming = { value: { category: v.category, expiresAt: v.expiresAt, pointCap: v.pointCap, quantity: v.quantity }, sourceType: ctx.sourceType, reliability, observedAt: o.observedAt };
    if (!existing) {
      const row = await this.prisma.loyaltyCertificate.create({
        data: { userId: ctx.userId, profileId: account.profileId, programId: account.programId, accountId: account.id, category: v.category, name: v.name, number: v.number ?? null, issuedAt: o.observedAt, expiresAt: v.expiresAt, quantity: v.quantity, pointCap: v.pointCap, restrictions: v.conditionsText ?? null, conditions: conditions ? (conditions.conditions as unknown as Prisma.InputJsonValue) : undefined, externalKey: key, source: ctx.sourceType as LoyaltyDataSource, reliability, observedAt: o.observedAt, verification: 'UNVERIFIED' },
      });
      const fresh = await log(o, 'CERTIFICATE', row.id, 'certificate', 'ACCEPTED', 'New certificate recorded.', undefined);
      if (fresh) {
        count('ACCEPTED');
        result.changes.push({ field: 'certificate', from: null, to: v.name, outcome: 'ACCEPTED', reason: 'New certificate recorded.' });
      }
      return;
    }
    const cur: FieldState = { value: { category: existing.category, expiresAt: existing.expiresAt, pointCap: existing.pointCap, quantity: existing.quantity }, sourceType: existing.source as SourceType, reliability: existing.reliability, observedAt: existing.observedAt ?? existing.createdAt };
    const decision = decideUpdate('certificate', cur, incoming, ctx.now);
    const outcome: ObservationOutcome = decision.action === 'ACCEPT' ? 'ACCEPTED' : decision.action === 'CONFIRM' ? 'CONFIRMED' : decision.action === 'KEEP' ? 'KEPT' : decision.action === 'CONFLICT' ? 'CONFLICT' : 'PENDING';
    const fresh = await log(o, 'CERTIFICATE', existing.id, 'certificate', outcome, decision.reason, cur.value);
    if (!fresh) return;
    count(outcome);
    if (outcome === 'ACCEPTED') await this.prisma.loyaltyCertificate.update({ where: { id: existing.id }, data: { expiresAt: v.expiresAt, pointCap: v.pointCap, quantity: v.quantity, source: ctx.sourceType as LoyaltyDataSource, reliability, observedAt: o.observedAt, verification: decision.verification } });
    else if (outcome === 'CONFIRMED') await this.prisma.loyaltyCertificate.update({ where: { id: existing.id }, data: { observedAt: o.observedAt, reliability: decision.next!.reliability, source: decision.next!.sourceType as LoyaltyDataSource, verification: decision.verification } });
  }

  private async applyStatus(
    ctx: IngestContext,
    account: { id: string; profileId: string; programId: string | null; program: { name: string; kind: string } | null; currency: { name: string } | null },
    o: ParsedObservation,
    reliability: number,
    log: (o: ParsedObservation, entity: string, entityId: string | null, field: string, outcome: ObservationOutcome, reason: string, stored: unknown, discriminator?: string) => Promise<boolean>,
    count: (o: ObservationOutcome) => void,
    result: IngestResult,
    data: Prisma.LoyaltyAccountUpdateInput,
    prov: Prov,
  ) {
    const v = o.value as { level: string; expiresAt: Date | null };
    const programName = account.program?.name ?? account.currency?.name ?? ctx.programCode;
    const latest = await this.prisma.eliteStatus.findFirst({ where: { userId: ctx.userId, profileId: account.profileId, programName }, orderBy: [{ expiresAt: 'desc' }, { createdAt: 'desc' }] });
    const cur: FieldState | null = latest ? { value: latest.level, sourceType: latest.source as SourceType, reliability: latest.reliability, observedAt: latest.observedAt ?? latest.createdAt } : null;
    const decision = ctx.force ? { ...decideUpdate('statusLevel', null, { value: v.level, sourceType: ctx.sourceType, reliability, observedAt: o.observedAt }, ctx.now), action: 'ACCEPT' as const, reason: 'Member override.', verification: 'UNVERIFIED' as const } : decideUpdate('statusLevel', cur, { value: v.level, sourceType: ctx.sourceType, reliability, observedAt: o.observedAt }, ctx.now);
    const outcome: ObservationOutcome = decision.action === 'ACCEPT' ? 'ACCEPTED' : decision.action === 'CONFIRM' ? 'CONFIRMED' : decision.action === 'KEEP' ? 'KEPT' : decision.action === 'CONFLICT' ? 'CONFLICT' : 'PENDING';
    const fresh = await log(o, 'STATUS', latest?.id ?? null, 'statusLevel', outcome, decision.reason, cur?.value);
    if (!fresh) return;
    count(outcome);
    if (outcome === 'ACCEPTED') {
      const kind = account.program?.kind === 'HOTEL' ? 'HOTEL' : account.program?.kind === 'AIRLINE' ? 'AIRLINE' : 'CARD';
      // a different level is a new qualification period; the earlier row stays as history
      if (!latest || latest.level.toLowerCase() !== v.level.toLowerCase()) {
        await this.prisma.eliteStatus.create({ data: { userId: ctx.userId, profileId: account.profileId, programId: account.programId, accountId: account.id, programName, kind, level: v.level, periodStart: o.observedAt, expiresAt: v.expiresAt, source: ctx.sourceType as LoyaltyDataSource, reliability, observedAt: o.observedAt, verification: decision.verification } });
        result.changes.push({ field: 'statusLevel', from: latest?.level ?? null, to: v.level, outcome, reason: decision.reason });
      } else await this.prisma.eliteStatus.update({ where: { id: latest.id }, data: { expiresAt: v.expiresAt ?? latest.expiresAt, source: ctx.sourceType as LoyaltyDataSource, reliability, observedAt: o.observedAt } });
      data.statusLevel = v.level;
      if (v.expiresAt) data.statusDeadline = v.expiresAt;
      prov.statusLevel = { sourceType: ctx.sourceType, reliability, observedAt: o.observedAt.toISOString(), verification: decision.verification };
    } else if (outcome === 'CONFIRMED' && latest) {
      await this.prisma.eliteStatus.update({ where: { id: latest.id }, data: { observedAt: o.observedAt, reliability: decision.next!.reliability, source: decision.next!.sourceType as LoyaltyDataSource, verification: decision.verification, ...(v.expiresAt ? { expiresAt: v.expiresAt } : {}) } });
      prov.statusLevel = { sourceType: decision.next!.sourceType, reliability: decision.next!.reliability, observedAt: o.observedAt.toISOString(), verification: decision.verification };
    } else if (outcome === 'CONFLICT' || outcome === 'PENDING') result.changes.push({ field: 'statusLevel', from: latest?.level, to: v.level, outcome, reason: decision.reason });
  }

  // ───────────── the member settles a conflict ─────────────

  async observations(userId: string, q: { outcome?: ObservationOutcome; accountId?: string; limit?: number } = {}) {
    return this.prisma.loyaltyObservation.findMany({ where: { userId, ...(q.outcome && { outcome: q.outcome }), ...(q.accountId && { accountId: q.accountId }) }, orderBy: { createdAt: 'desc' }, take: Math.min(q.limit ?? 100, 500), include: { account: { select: { nickname: true, program: { select: { name: true } }, currency: { select: { name: true } } } } } });
  }

  /** ACCEPT applies the stored observation value; REJECT dismisses it. Only conflicts and pending observations can be resolved. */
  async resolve(userId: string, id: string, decision: 'ACCEPT' | 'REJECT', now = new Date()) {
    const o = await this.prisma.loyaltyObservation.findFirst({ where: { id, userId } });
    if (!o) throw new NotFoundException('Observation not found');
    if (o.outcome !== 'CONFLICT' && o.outcome !== 'PENDING') return o;
    if (decision === 'REJECT') return this.prisma.loyaltyObservation.update({ where: { id }, data: { outcome: 'REJECTED', resolvedAt: now } });
    if (o.entity === 'ACCOUNT' && o.accountId && (ACCOUNT_FIELDS as readonly string[]).includes(o.field)) {
      const a = await this.prisma.loyaltyAccount.findFirst({ where: { id: o.accountId, userId } });
      if (a) {
        const value = DATE_FIELDS.has(o.field) && typeof o.value === 'string' ? new Date(o.value) : o.value;
        if (NON_NEGATIVE_FIELDS.has(o.field) && sanitizePoints(value) === null) {
          throw new BadRequestException('Loyalty point balance cannot be negative');
        }
        const prov = { ...((a.provenance ?? {}) as Prov), [o.field]: { sourceType: o.sourceType as SourceType, reliability: o.reliability, observedAt: o.observedAt.toISOString(), verification: 'CROSS_CONFIRMED' as const } };
        const extra: Prisma.LoyaltyAccountUpdateInput = {};
        if (o.field === 'balance' && typeof value === 'number') {
          await this.prisma.loyaltyEvent.create({ data: { userId, accountId: a.id, kind: 'ADJUST', points: value - a.balance, balanceAfter: value, occurredAt: o.observedAt, note: 'Balance confirmed by the member' } });
          extra.balanceSource = o.sourceType;
          extra.balanceObservedAt = o.observedAt;
        }
        await this.prisma.loyaltyAccount.update({ where: { id: a.id }, data: { [o.field]: value, provenance: prov as unknown as Prisma.InputJsonValue, refreshedAt: now, lastSuccessfulRefreshAt: now, ...extra } });
      }
    }
    return this.prisma.loyaltyObservation.update({ where: { id }, data: { outcome: 'ACCEPTED', resolvedAt: now } });
  }

  /**
   * Partitions captured card balances by their canonical rewards ecosystem (e.g. CITI_TYP vs AA_AADVANTAGE on a Citi portal)
   * using explicit card-level reward labels first, then matched wallet card currencies, then fallbackProgramCode.
   */
  async partitionCardsByEcosystem(
    userId: string,
    fallbackProgramCode: string,
    cards: Array<SubAccountObservationInput & { inferredProgramCode?: string | null; rewardUnit?: string | null; rewardProgramLabel?: string | null }>,
    profileId?: string | null,
  ) {
    const primary = canonicalProgramCode(fallbackProgramCode, ALIASES) || fallbackProgramCode.toUpperCase();
    const rawWalletCards = this.prisma.walletCard?.findMany
      ? await this.prisma.walletCard.findMany({
          where: { wallet: { userId }, status: { not: 'CLOSED' } },
          select: { id: true, profileId: true, lastFour: true, nickname: true, sourceRef: true, cardholder: true, profile: { select: { nickname: true, firstName: true, lastName: true } }, card: { select: { name: true, currency: { select: { code: true } } } } },
        })
      : [];
    const walletCandidates: Array<WalletCardCandidate & { currencyCode: string | null }> = rawWalletCards.map((w) => ({
      id: w.id,
      profileId: w.profileId,
      lastFour: w.lastFour,
      nickname: w.nickname,
      cardholder: w.cardholder,
      cardName: w.card.name,
      sourceRef: w.sourceRef ?? null,
      holderName: w.profile?.nickname ?? ([w.profile?.firstName, w.profile?.lastName].filter(Boolean).join(' ') || null),
      currencyCode: w.card.currency?.code ?? null,
    }));
    const groups = new Map<string, SubAccountObservationInput[]>();
    for (const c of cards) {
      const matched = matchWalletCard(walletCandidates, c.cardName, c.last4, profileId, c.providerAccountId) as (WalletCardCandidate & { currencyCode: string | null }) | null;
      const targetCode = resolveCardEcosystem({
        inferredProgramCode: c.inferredProgramCode,
        walletCurrencyCode: matched?.currencyCode,
        rewardUnit: c.rewardUnit,
        fallbackProgramCode: primary,
        aliases: ALIASES,
      });
      const list = groups.get(targetCode) ?? [];
      list.push(c);
      groups.set(targetCode, list);
    }
    return { primaryCode: primary, groups };
  }

  /**
   * Upserts card/bucket-level SubAccountBalance records, reconciles active children against any portal-reported
   * aggregate total, and updates the parent LoyaltyAccount without overwriting totals with negative or single-card reads.
   */
  private async applySubAccounts(
    ctx: IngestContext,
    account: { id: string; userId: string; profileId: string; balance: number; reportedBalance: number | null; programId: string | null; currencyId: string | null },
    reliability: number,
    reportedInput: number | null | undefined,
    log: (o: ParsedObservation, entity: string, entityId: string | null, field: string, outcome: ObservationOutcome, reason: string, stored: unknown, discriminator?: string, subAccountId?: string) => Promise<boolean>,
    count: (o: ObservationOutcome) => void,
    result: IngestResult,
    data: Prisma.LoyaltyAccountUpdateInput,
    prov: Prov,
  ) {
    const strategy = programSubAccountStrategy(ctx.programCode);
    const catalog = catalogByCode(ctx.programCode.toUpperCase());
    const codes = catalog ? codesOf(catalog) : [ctx.programCode.toUpperCase()];
    const rawWalletCards = this.prisma.walletCard?.findMany
      ? await this.prisma.walletCard.findMany({
          where: {
            wallet: { userId: ctx.userId },
          },
          select: { id: true, status: true, profileId: true, lastFour: true, nickname: true, sourceRef: true, cardholder: true, profile: { select: { nickname: true, firstName: true, lastName: true } }, card: { select: { name: true, currency: { select: { code: true } } } } },
        })
      : [];
    const profiles = this.prisma.profile?.findMany
      ? await this.prisma.profile.findMany({ where: { userId: ctx.userId }, select: { nickname: true, firstName: true, lastName: true } })
      : [];
    const holderNames = profiles.flatMap((p) => [p.nickname, p.firstName, p.lastName, [p.firstName, p.lastName].filter(Boolean).join(' ')].filter((x): x is string => Boolean(x)));
    const codeSet = new Set(codes);
    const eligibleWalletCards = rawWalletCards.filter((w) => !w.card.currency?.code || codeSet.has(w.card.currency.code));
    // a closed card may still be on the issuer's page: it is recognised by its digits, but never expected
    const closedIds = new Set(rawWalletCards.filter((w) => w.status === 'CLOSED').map((w) => w.id));
    const earningWalletCards = eligibleWalletCards.filter((w) => !closedIds.has(w.id) && w.card.currency?.code && codeSet.has(w.card.currency.code));
    const walletCandidates: WalletCardCandidate[] = eligibleWalletCards.map((w) => ({
      id: w.id,
      profileId: w.profileId,
      lastFour: w.lastFour,
      nickname: w.nickname,
      cardholder: w.cardholder,
      cardName: w.card.name,
      sourceRef: w.sourceRef ?? null,
      holderName: w.profile?.nickname ?? ([w.profile?.firstName, w.profile?.lastName].filter(Boolean).join(' ') || null),
    }));

    const openCandidates = walletCandidates.filter((w) => !closedIds.has(w.id));
    const closedCandidates = walletCandidates.filter((w) => closedIds.has(w.id) && w.profileId === account.profileId);
    const walletNames = new Set(walletCandidates.flatMap((w) => [w.cardName, w.nickname]).filter((x): x is string => !!x).map(slugCardName));

    const priorSubRows = await this.prisma.subAccountBalance.findMany({ where: { loyaltyAccountId: account.id } });
    const priorByKey = new Map(priorSubRows.map((s) => [s.externalKey, s]));
    const recentOut = (ctx.cards?.length ?? 0) > 0 && !ctx.force ? await this.pointsOut(account.id, [], ctx.now) : 0;

    let cardsUpdated = 0;
    for (const c of ctx.cards ?? []) {
      const cleanBalance = sanitizePoints(c.balance);
      const extKey = cardExternalKey(c.cardName, c.last4);
      const obs: ParsedObservation = { entity: 'ACCOUNT', field: 'balance', value: c.balance, rule: `subaccount.${extKey}`, ruleConfidence: 90, observedAt: c.observedAt ?? ctx.now };
      if (cleanBalance === null) {
        await log(obs, 'CARD', null, 'balance', 'REJECTED', `Rejected negative/invalid balance for ${c.cardName}.`, undefined, `:${extKey}`);
        continue;
      }
      const identityCheck = validateCardIdentityCandidate(c.cardName, { holderNames: [...holderNames, c.accountHolderName] });
      if (!identityCheck.ok) {
        await log(obs, 'CARD', null, 'balance', 'REJECTED', `Rejected suspect card identity "${c.cardName}" (${identityCheck.reason}).`, undefined, `:${extKey}`);
        continue;
      }
      // a shop no list knows ("KEY FOOD ••1234 40 pts") has no card word in it either; its digits are those of the card that paid
      if (!looksLikeCardProduct(c.cardName) && !walletNames.has(slugCardName(c.cardName))) {
        await log(obs, 'CARD', null, 'balance', 'REJECTED', `"${c.cardName}" is not a card PointWise knows; it may be a purchase.`, undefined, `:${extKey}`);
        continue;
      }
      const priorSub = priorByKey.get(extKey);
      if (priorSub && !ctx.force) {
        const dropMsg = implausibleDrop({
          before: priorSub.balance,
          after: cleanBalance,
          reliability,
          explainedPoints: recentOut,
        });
        if (dropMsg) {
          const fresh = await log(obs, 'CARD', priorSub.id, 'balance', 'CONFLICT', `Possible bad capture on ${priorSub.cardName}${priorSub.last4 ? ` ••${priorSub.last4}` : ''}: ${dropMsg}`, priorSub.balance, `:${extKey}`, priorSub.id);
          if (fresh) {
            count('CONFLICT');
            result.changes.push({ field: `card:${priorSub.last4 ?? priorSub.cardName}`, from: priorSub.balance, to: cleanBalance, outcome: 'CONFLICT', reason: dropMsg });
          }
          continue;
        }
      }
      const closedMatch = () => {
        const d = normalizeLast4(c.last4);
        const hits = d ? closedCandidates.filter((w) => normalizeLast4(w.lastFour) === d) : [];
        return hits.length === 1 ? hits[0] : null;
      };
      const matchedCard = matchWalletCard(openCandidates, c.cardName, c.last4, account.profileId, c.providerAccountId) ?? closedMatch();
      const pending = c.pendingBalance != null ? sanitizePoints(c.pendingBalance) : null;
      const productTitle = (matchedCard?.cardName ?? c.cardName).slice(0, 120);
      const nickTitle = matchedCard?.nickname?.trim() ? matchedCard.nickname.trim().slice(0, 80) : null;
      const holderTitle = (matchedCard?.holderName ?? c.accountHolderName)?.trim()?.slice(0, 80) || null;
      const providerId = (c.providerAccountId ?? matchedCard?.sourceRef)?.trim()?.slice(0, 120) || null;
      const displayCardName = (nickTitle ?? productTitle).slice(0, 120);
      const upserted = await this.prisma.subAccountBalance.upsert({
        where: { loyaltyAccountId_externalKey: { loyaltyAccountId: account.id, externalKey: extKey } },
        create: {
          userId: ctx.userId,
          loyaltyAccountId: account.id,
          walletCardId: matchedCard?.id ?? null,
          providerAccountId: providerId,
          subType: c.subType ?? 'CARD',
          externalKey: extKey,
          cardName: displayCardName,
          cardProductName: productTitle,
          cardNickname: nickTitle,
          accountHolderName: holderTitle,
          last4: normalizeLast4(c.last4) ?? normalizeLast4(matchedCard?.lastFour) ?? null,
          balance: cleanBalance,
          pendingBalance: pending,
          status: c.status ?? 'ACTIVE',
          captureSource: ctx.sourceType as LoyaltyDataSource,
          capturedAt: c.observedAt ?? ctx.now,
          lastAttemptAt: ctx.now,
          lastError: null,
          verificationStatus: 'UNVERIFIED',
          confidence: reliability,
          evidenceHash: ctx.evidenceHash,
          active: true,
        },
        update: {
          ...(matchedCard ? { walletCardId: matchedCard.id } : {}),
          ...(providerId ? { providerAccountId: providerId } : {}),
          cardName: displayCardName,
          cardProductName: productTitle,
          ...(nickTitle !== null ? { cardNickname: nickTitle } : {}),
          ...(holderTitle !== null ? { accountHolderName: holderTitle } : {}),
          ...(normalizeLast4(c.last4) ? { last4: normalizeLast4(c.last4) } : {}),
          balance: cleanBalance,
          ...(pending !== null ? { pendingBalance: pending } : {}),
          status: c.status ?? 'ACTIVE',
          captureSource: ctx.sourceType as LoyaltyDataSource,
          capturedAt: c.observedAt ?? ctx.now,
          lastAttemptAt: ctx.now,
          lastError: null,
          confidence: reliability,
          evidenceHash: ctx.evidenceHash,
          active: true,
        },
      });
      if (await log(obs, 'CARD', upserted.id, 'balance', 'ACCEPTED', `Updated ${upserted.cardName}${upserted.last4 ? ` ••${upserted.last4}` : ''} (${cleanBalance.toLocaleString('en-US')}).`, undefined, `:${extKey}`, upserted.id)) {
        count('ACCEPTED');
      }
      cardsUpdated++;
    }

    // purchases an earlier version saved as cards leave the list and the sum
    const purchases = priorSubRows.filter((s) => s.active && s.subType === 'CARD' && !s.walletCardId && isPurchase(s.cardName)).map((s) => s.id);
    if (purchases.length) await this.prisma.subAccountBalance.updateMany({ where: { id: { in: purchases } }, data: NOT_A_CARD });

    const allSubRows = await this.prisma.subAccountBalance.findMany({ where: { loyaltyAccountId: account.id } });
    const memberWalletCards = earningWalletCards.filter((w) => w.profileId === account.profileId || (w.profileId == null && earningWalletCards.length === 1));
    const activeSubCardCount = allSubRows.filter((s) => s.active && s.subType === 'CARD' && s.status !== 'ARCHIVED').length;
    const safeReported = reportedInput !== undefined ? sanitizePoints(reportedInput) : account.reportedBalance;
    const rec = reconcileAccountBalance({
      strategy: strategy === 'NONE' && allSubRows.some((s) => s.subType === 'CARD') ? 'ADDITIVE_CARDS' : strategy,
      currentBalance: account.balance,
      reportedBalance: safeReported,
      subAccounts: allSubRows,
      expectedCardCount: Math.max(memberWalletCards.length, activeSubCardCount),
      now: ctx.now,
    });

    const childStatus: BalanceVerificationStatus = rec.verificationStatus === 'MATCHED' ? 'MATCHED' : rec.verificationStatus === 'MISMATCH' ? 'MISMATCH' : 'UNVERIFIED';
    if (allSubRows.length && rec.verificationStatus !== 'PARTIAL') {
      await this.prisma.subAccountBalance.updateMany({
        where: { loyaltyAccountId: account.id, active: true, subType: 'CARD', capturedAt: { not: null } },
        data: { verificationStatus: childStatus },
      });
    } else if (allSubRows.length && cardsUpdated > 0) {
      await this.prisma.subAccountBalance.updateMany({
        where: { loyaltyAccountId: account.id, active: true, subType: 'CARD', capturedAt: { not: null } },
        data: { verificationStatus: 'UNVERIFIED' },
      });
    }

    data.calculatedBalance = rec.calculatedBalance;
    data.reportedBalance = rec.reportedBalance;
    data.reconciliationDelta = rec.reconciliationDelta;
    data.verificationStatus = rec.verificationStatus;
    data.verifiedAt = ctx.now;
    data.sumChildren = strategy === 'ADDITIVE_CARDS';

    if (rec.effectiveBalance !== account.balance) {
      const before = account.balance;
      data.balance = rec.effectiveBalance;
      data.balanceSource = ctx.sourceType as LoyaltyDataSource;
      data.balanceObservedAt = ctx.now;
      prov.balance = { sourceType: ctx.sourceType, reliability, observedAt: ctx.now.toISOString(), verification: rec.verificationStatus === 'MATCHED' ? 'CROSS_CONFIRMED' : 'UNVERIFIED' };
      result.changes.push({ field: 'balance', from: before, to: rec.effectiveBalance, outcome: 'ACCEPTED', reason: `Reconciled (${rec.verificationStatus})` });
      await this.prisma.loyaltyEvent.create({
        data: {
          userId: ctx.userId,
          accountId: account.id,
          kind: 'ADJUST',
          points: rec.effectiveBalance - before,
          balanceAfter: rec.effectiveBalance,
          occurredAt: ctx.now,
          note: `Multi-card reconciliation (${rec.verificationStatus}${rec.reconciliationDelta ? `, diff ${rec.reconciliationDelta}` : ''})`,
        },
      });
    }
    result.verification = {
      status: rec.verificationStatus,
      calculatedBalance: rec.calculatedBalance,
      reportedBalance: rec.reportedBalance,
      delta: rec.reconciliationDelta,
      cardsUpdated,
    };
  }

  /** Lets the member pick Calculated Card Sum vs Reported Portal Balance when MISMATCH is detected. */
  async reconcileAccountChoice(userId: string, accountId: string, mode: 'CALCULATED' | 'REPORTED', now = new Date()) {
    const account = await this.prisma.loyaltyAccount.findFirst({ where: { id: accountId, userId } });
    if (!account) throw new NotFoundException('Account not found');
    const chosen = mode === 'CALCULATED' ? account.calculatedBalance : account.reportedBalance;
    if (chosen == null || chosen < 0) throw new BadRequestException(`No valid ${mode.toLowerCase()} balance available to apply`);
    const delta = chosen - account.balance;
    if (delta !== 0) {
      await this.prisma.loyaltyEvent.create({
        data: { userId, accountId: account.id, kind: 'ADJUST', points: delta, balanceAfter: chosen, occurredAt: now, note: `Reconciled using ${mode.toLowerCase()} total` },
      });
    }
    return this.prisma.loyaltyAccount.update({
      where: { id: account.id },
      data: {
        balance: chosen,
        verificationStatus: 'MATCHED',
        verifiedAt: now,
        reconciliationDelta: 0,
        refreshedAt: now,
      },
      select: { id: true, balance: true, calculatedBalance: true, reportedBalance: true, reconciliationDelta: true, verificationStatus: true, verifiedAt: true },
    });
  }

  /**
   * Backfills/repairs historical SubAccountBalance records where raw merchant names or holder names
   * overwrote card product titles, resolving Priority 1 providerAccountId, Priority 2 last4, and Priority 3 name.
   */
  async repairSubAccountIdentities(userId: string) {
    const [subs, rawWalletCards, profiles] = await Promise.all([
      this.prisma.subAccountBalance.findMany({
        where: { userId, subType: 'CARD', active: true },
        include: {
          loyaltyAccount: { select: { profileId: true } },
          walletCard: { include: { card: { select: { name: true } }, profile: { select: { nickname: true, firstName: true, lastName: true } } } },
        },
      }),
      this.prisma.walletCard.findMany({
        where: { wallet: { userId }, status: { not: 'CLOSED' } },
        select: { id: true, profileId: true, lastFour: true, nickname: true, sourceRef: true, cardholder: true, profile: { select: { nickname: true, firstName: true, lastName: true } }, card: { select: { name: true } } },
      }),
      this.prisma.profile.findMany({ where: { userId }, select: { nickname: true, firstName: true, lastName: true } }),
    ]);

    const walletCandidates: WalletCardCandidate[] = rawWalletCards.map((w) => ({
      id: w.id,
      profileId: w.profileId,
      lastFour: w.lastFour,
      nickname: w.nickname,
      cardholder: w.cardholder,
      cardName: w.card.name,
      sourceRef: w.sourceRef ?? null,
      holderName: w.profile?.nickname ?? ([w.profile?.firstName, w.profile?.lastName].filter(Boolean).join(' ') || null),
    }));
    const holderNames = profiles.flatMap((p) => [p.nickname, p.firstName, p.lastName, [p.firstName, p.lastName].filter(Boolean).join(' ')].filter((x): x is string => Boolean(x)));

    let repaired = 0;
    let flagged = 0;
    for (const s of subs) {
      const matched = s.walletCard
        ? walletCandidates.find((w) => w.id === s.walletCardId) ?? {
            id: s.walletCard.id,
            profileId: s.walletCard.profileId,
            lastFour: s.walletCard.lastFour,
            nickname: s.walletCard.nickname,
            cardholder: s.walletCard.cardholder,
            cardName: s.walletCard.card.name,
            sourceRef: s.walletCard.sourceRef ?? null,
            holderName: s.walletCard.profile?.nickname ?? ([s.walletCard.profile?.firstName, s.walletCard.profile?.lastName].filter(Boolean).join(' ') || null),
          }
        : matchWalletCard(walletCandidates, s.cardName, s.last4, s.loyaltyAccount.profileId, s.providerAccountId);

      if (matched) {
        const productTitle = matched.cardName.slice(0, 120);
        const nickTitle = matched.nickname?.trim()?.slice(0, 80) || null;
        const displayTitle = (nickTitle ?? productTitle).slice(0, 120);
        const holderTitle = matched.holderName?.trim()?.slice(0, 80) || s.accountHolderName;
        const needsUpdate =
          s.walletCardId !== matched.id ||
          s.cardProductName !== productTitle ||
          s.cardNickname !== nickTitle ||
          s.cardName !== displayTitle ||
          s.accountHolderName !== holderTitle;
        if (needsUpdate) {
          await this.prisma.subAccountBalance.update({
            where: { id: s.id },
            data: {
              walletCardId: matched.id,
              cardProductName: productTitle,
              cardNickname: nickTitle,
              accountHolderName: holderTitle,
              cardName: displayTitle,
              last4: normalizeLast4(matched.lastFour) ?? s.last4,
              lastError: null,
            },
          });
          repaired++;
        }
      } else {
        const check = validateCardIdentityCandidate(s.cardName, { holderNames: [...holderNames, s.accountHolderName] });
        if (!check.ok && (s.status !== 'STALE' || isPurchase(s.cardName))) {
          await this.prisma.subAccountBalance.update({
            where: { id: s.id },
            data: isPurchase(s.cardName) ? NOT_A_CARD : { status: 'STALE', lastError: 'Suspect card identity: link card in Wallet or recapture.' },
          });
          if (isPurchase(s.cardName)) Object.assign(s, NOT_A_CARD);
          flagged++;
        }
      }
    }
    // Also repair any parent additive account totals whose active card sum was overwritten by a single card read
    if (this.prisma.loyaltyAccount?.update) {
      const byAccount = new Map<string, typeof subs>();
      for (const s of subs) {
        if (!s.active || s.subType !== 'CARD' || s.status === 'ARCHIVED') continue;
        byAccount.set(s.loyaltyAccountId, [...(byAccount.get(s.loyaltyAccountId) ?? []), s]);
      }
      for (const [acctId, list] of byAccount.entries()) {
        const cardSum = list.reduce((sum, x) => sum + Math.max(0, x.balance), 0);
        if (cardSum <= 0) continue;
        const parent = this.prisma.loyaltyAccount.findFirst ? await this.prisma.loyaltyAccount.findFirst({ where: { id: acctId }, select: { balance: true, reportedBalance: true } }) : null;
        if (parent && parent.balance !== cardSum) {
          const reported = parent.reportedBalance ?? null;
          await this.prisma.loyaltyAccount.update({
            where: { id: acctId },
            data: { balance: cardSum, calculatedBalance: cardSum, reconciliationDelta: reported === null ? null : cardSum - reported, verificationStatus: reported === null || reported === cardSum ? 'MATCHED' : 'MISMATCH' },
          });
        }
      }
    }
    return { total: subs.length, repaired, flagged };
  }
}

@Module({ providers: [LoyaltyIngestService], exports: [LoyaltyIngestService] })
export class LoyaltyIngestModule {}
