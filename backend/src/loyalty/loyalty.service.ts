import { currencyKind } from '../domain/currency-kind';
import { canonicalProgramCode, normalizeLast4, validateCardIdentityCandidate } from '../domain/balance-reconciliation';
import { ALIASES } from '../domain/program-catalog';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { LoyaltyEventKind, LoyaltyKind, Prisma } from '@prisma/client';
import { PrismaService } from '../common/prisma.service';
import { evidenceHashOf, IngestResult, LoyaltyIngestService } from './loyalty-ingest.service';
import { ParsedObservation } from '../domain/loyalty-email';
import { freshness, Priority } from '../domain/loyalty-refresh';
import { refreshConfidence, SourceType } from '../domain/loyalty-provenance';
import { decryptSecret, encryptSecret } from '../common/crypto';
import { effectiveCentsPerPoint } from '../domain/aw-catalog';
import { buildAccountsDashboard, SubAccountInput } from '../domain/accounts-dashboard';
import { effectivePolicy, PolicyType } from '../domain/sync-schedule';

/** AwardWallet's published value for the account's program or currency, if any. */
/** The workbook's Expiry Months / Expiry Rule for an account's own rule (the program's rule is not written back). */
const accountRuleOut = (p: { type: string; months: number | null; origin?: string }) => {
  if (p.origin !== 'ACCOUNT') return {};
  const text = p.type === 'NEVER' ? 'Never expires' : p.type === 'ACTIVITY' ? `Expires after ${p.months} months without activity` : p.type === 'FIXED' ? `Expires ${p.months} months after earning` : p.type === 'WHILE_CARD_OPEN' ? 'Kept while the card is open' : null;
  return { expiryMonths: p.type === 'ACTIVITY' ? p.months : null, expiryRule: text };
};

const src_aw = (a: { program: { awValueCents: Prisma.Decimal | null } | null; currency: { awValueCents: Prisma.Decimal | null } | null }) => {
  const v = a.program?.awValueCents ?? a.currency?.awValueCents ?? null;
  return v == null ? null : Number(v);
};
import { alertText, ExpiryPrediction, lotsFromEvents, predictExpiration, preservationAdvice } from '../domain/loyalty-expiration';
import { growthSummary, monthlyHistory, trackingTotals } from '../domain/loyalty-tracking';
import { certificateMetrics, type CertWorthRow } from '../domain/certificate-metrics';
import { Cert, certificateEstimateCents, certificateOpportunities, certState, certValueCents, certWorth, isLive, checkFreeNight, Elite, eliteView, Member, membershipView, renewalCreditSuggestion, Stay } from '../domain/loyalty-assets';
import { buildForecast, ForecastItem, valueAssets, ValuedAccount, ValuedCert, ValuedMembership, ValuedStatus } from '../domain/loyalty-valuation';
import { bonusAdvice, bonusStats, BonusStats } from '../domain/transfer-bonus';
import { AwardOption, estimateAwardPoints, matchCertificates, rankAwardOptions, Region, TripInput } from '../domain/award-trip';
import { Balance, bonusActive, Currency, Partner, planAward, Program, transferOptions } from '../domain/travel';
import { CASH_PROGRAMS, RELATIONSHIP_LABELS } from '../domain/loyalty-import';
import { buildProgramCredits, creditTerms, creditTermsOf } from '../domain/loyalty-credits';

export { creditTermsOf } from '../domain/loyalty-credits';
import { programTypeLabel, TrackerData } from './loyalty-workbook';
import { buildExpiryDashboard } from '../domain/loyalty-expiry-dashboard';
import { buildLoyaltySummary } from '../domain/loyalty-summary';
import { planRedemption } from '../domain/redemption-plan';
import { AccountEventDto, AwardTripDto, CashbackBalanceDto, RedemptionPlanDto, BonusRecordDto, CertificateDto, CreateAccountDto, MembershipDto, ProgramCreditDto, StatusDto, UpdateAccountDto, UpdateCertificateDto, UpdateMembershipDto, UpdateProgramCreditDto, UpdateStatusDto } from './loyalty.dto';

const DAY = 86_400_000;
const UNIT = (kind: string | null | undefined, code?: string | null) => (kind === 'AIRLINE' ? 'miles' : code && CASH_PROGRAMS.has(code) ? 'cents' : 'points');
const date = (s?: string | null) => (s ? new Date(s) : null);
const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

/** A card credit with value left, from the benefit tracker (cents). */
export interface CreditInfo {
  benefit: string;
  card: string;
  member: string | null;
  remainingCents: number;
  expiresAt: Date | null;
}

const ACTIVITY: LoyaltyEventKind[] = ['EARN', 'BONUS', 'PURCHASE', 'TRANSFER_IN', 'TRANSFER_OUT', 'REDEEM'];
const INFLOW: LoyaltyEventKind[] = ['EARN', 'BONUS', 'PURCHASE', 'TRANSFER_IN'];
const OUTFLOW: LoyaltyEventKind[] = ['REDEEM', 'EXPIRE', 'TRANSFER_OUT'];

const accountInclude = {
  profile: { select: { id: true, nickname: true } },
  program: true,
  // transfer partners: a currency that transfers is a bank's (currency-kind.ts)
  currency: { include: { _count: { select: { transferPartners: true } } } },
  events: { select: { kind: true, points: true, balanceAfter: true, occurredAt: true }, orderBy: { occurredAt: 'asc' as const } },
  // whether a sign-in is stored (masked only; never the sign-in)
  credential: { select: { loginMasked: true, updatedAt: true } },
  subAccountBalances: { where: { active: true }, orderBy: [{ cardName: 'asc' as const }, { last4: 'asc' as const }] },
} satisfies Prisma.LoyaltyAccountInclude;
type AccountRow = Prisma.LoyaltyAccountGetPayload<{ include: typeof accountInclude }>;

/** Loyalty assets: accounts and balances, certificates, status, memberships, valuation, forecast, transfers, award trips. */
@Injectable()
export class LoyaltyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ingest: LoyaltyIngestService,
  ) {}

  // ───────────── helpers ─────────────

  private async profile(userId: string, id: string) {
    const p = await this.prisma.profile.findFirst({ where: { id, userId }, select: { id: true, nickname: true } });
    if (!p) throw new NotFoundException('Household member not found');
    return p;
  }

  private async memberNames(userId: string) {
    return new Map((await this.prisma.profile.findMany({ where: { userId }, select: { id: true, nickname: true } })).map((p) => [p.id, p.nickname]));
  }

  private async programByCode(code?: string | null) {
    if (!code) return null;
    const p = await this.prisma.loyaltyProgram.findUnique({ where: { code: code.toUpperCase() } });
    if (!p) throw new BadRequestException(`Unknown program "${code}"`);
    return p;
  }

  // ───────────── registry ─────────────

  async registry() {
    const [programs, currencies] = await Promise.all([this.prisma.loyaltyProgram.findMany({ where: { isActive: true }, orderBy: [{ kind: 'asc' }, { name: 'asc' }] }), this.prisma.rewardCurrency.findMany({ where: { isCash: false }, orderBy: { name: 'asc' } })]);
    const pol = (x: { policyType: string; policyMonths: number | null; resetConditions: string[]; policyVerified: boolean; policyNote: string | null }) => ({ type: x.policyType, months: x.policyMonths, resetConditions: x.resetConditions, verified: x.policyVerified, note: x.policyNote });
    return {
      programs: programs.map((p) => ({ code: p.code, name: p.name, kind: p.kind, centsPerPoint: Number(p.centsPerPoint), transferable: p.transferable, policy: pol(p) })),
      currencies: currencies.map((c) => ({ code: c.code, name: c.name, centsPerPoint: Number(c.centsPerPoint), policy: pol(c) })),
    };
  }

  // ───────────── accounts ─────────────

  private view(a: AccountRow, now: Date) {
    const src = a.program ?? a.currency;
    // the account's own value, then AwardWallet's published value, then the program's default (aw-catalog.ts)
    const valued = effectiveCentsPerPoint({ account: a.customCentsPerPoint == null ? null : Number(a.customCentsPerPoint), awardWallet: src_aw(a), program: Number(a.program?.centsPerPoint ?? a.currency?.centsPerPoint ?? 1) });
    const cpp = valued.cents;
    // a co-brand currency (Frontier Miles, Delta SkyMiles) is that airline's or hotel's account, not bank points
    const ck = a.currency ? currencyKind({ code: a.currency.code, name: a.currency.name, transferPartners: a.currency._count.transferPartners }) : null;
    const kind = a.program?.kind ?? a.customKind ?? (ck === 'AIRLINE' || ck === 'HOTEL' ? ck : 'OTHER');
    const name = a.program?.name ?? a.currency?.name ?? a.customName ?? 'Loyalty program';
    const lots = lotsFromEvents(a.events, a.balance);
    // the expiration rules engine: Don't expire, then this account's own rule, then the program's
    const rule = effectivePolicy({ doNotExpire: a.doNotExpire, type: a.expiryPolicyType as PolicyType | null, months: a.expiryPolicyMonths }, { type: (src?.policyType ?? 'UNKNOWN') as PolicyType, months: src?.policyMonths ?? null, verified: src?.policyVerified ?? false, source: src?.policySource ?? null });
    const prediction = predictExpiration({
      balance: a.balance,
      // "Don't expire" in the edit form: the member says these points do not expire
      policyType: rule.type as never,
      policyMonths: rule.months,
      policyVerified: rule.verified,
      policySource: rule.source,
      resetConditions: src?.resetConditions ?? [],
      lastActivityAt: a.lastActivityAt,
      expiresAtOverride: a.doNotExpire ? null : a.expiresAt,
      lots,
      centsPerPoint: cpp,
      now,
    });
    const oneYearAgo = new Date(now.getTime() - 365 * DAY);
    const recent = a.events.filter((e) => e.occurredAt >= oneYearAgo);
    const prov = (a.provenance ?? {}) as Record<string, { sourceType: SourceType; reliability: number; observedAt: string; verification: string }>;
    const observed = Object.values(prov).map((p) => new Date(p.observedAt).getTime());
    const lastObservedAt = observed.length ? new Date(Math.max(...observed)) : a.balance > 0 ? a.refreshedAt : null;
    const bal = prov.balance;
    const priority = a.refreshPriority as Priority;
    return {
      provenance: prov,
      balanceSource: (bal?.sourceType ?? a.balanceSource ?? (a.balance > 0 ? 'MANUAL' : null)) as SourceType | null,
      balanceReliability: bal?.reliability ?? (a.balance > 0 ? 25 : null),
      balanceObservedAt: bal ? new Date(bal.observedAt) : a.balanceObservedAt,
      balanceVerification: bal?.verification ?? 'UNVERIFIED',
      refreshConfidence: bal ? refreshConfidence(bal.reliability, new Date(bal.observedAt), now) : a.balance > 0 ? refreshConfidence(25, a.refreshedAt, now) : 0,
      lastObservedAt,
      lastSuccessfulRefreshAt: a.lastSuccessfulRefreshAt,
      nextRefreshAt: a.nextRefreshAt,
      refreshPriority: priority,
      freshness: freshness(lastObservedAt, priority, now),
      id: a.id,
      /** in use and not archived: counted in totals, values and alerts */
      active: a.active && !a.archived,
      archived: a.archived,
      doNotExpire: a.doNotExpire,
      backgroundUpdating: a.backgroundUpdating,
      dontUpdate: a.dontUpdate,
      autoLogin: a.autoLogin,
      // the live source; EMAIL (before e-mails became a toggle) reads as none
      credentialMode: a.credentialMode === 'EMAIL' ? 'MANUAL' : a.credentialMode,
      emailUpdates: a.emailUpdates,
      credentialStored: !!a.credential,
      loginMasked: a.credential?.loginMasked ?? null,
      balanceWatch: a.watchStartedAt ? { startedAt: a.watchStartedAt, source: a.watchSource, expectedPoints: a.watchExpectedPoints, requestedAt: a.watchRequestedAt } : null,
      goalPoints: a.goalPoints,
      valueSource: valued.source,
      catalogCode: a.program?.awCode ?? a.currency?.awCode ?? null,
      /** how the catalog says this program can be updated: server, extension, browser */
      syncModes: a.program?.syncModes ?? [],
      programDomain: (a.program?.domains ?? a.currency?.domains ?? [])[0] ?? null,
      profileId: a.profileId,
      member: a.profile.nickname,
      programCode: a.program?.code ?? a.currency?.code ?? null,
      programName: name,
      kind,
      /** a bank's transferable points (grouped as Bank programs) */
      isBankCurrency: ck === 'BANK',
      /** linked to any registry currency (transfer routes are looked up by its code) */
      isCurrency: !!a.currency,
      unit: UNIT(kind, a.program?.code),
      centsPerPoint: cpp,
      nickname: a.nickname,
      accountLast4: a.accountLast4,
      memberSince: a.memberSince,
      balance: Math.max(0, a.balance),
      rawBalance: a.balance,
      calculatedBalance: a.calculatedBalance,
      reportedBalance: a.reportedBalance,
      reconciliationDelta: a.reconciliationDelta,
      verificationStatus: a.verificationStatus,
      verifiedAt: a.verifiedAt,
      pendingBalance: Math.max(0, a.pendingBalance),
      lifetimePoints: Math.max(0, a.lifetimePoints),
      statusLevel: a.statusLevel,
      statusDeadline: a.statusDeadline,
      expiresAt: a.expiresAt,
      lastActivityAt: a.lastActivityAt,
      source: a.source,
      refreshedAt: a.refreshedAt,
      transferable: a.transferable ?? a.program?.transferable ?? !!a.currency,
      notes: a.notes,
      valueCents: a.balance < 0 ? 0 : Math.round(a.balance * cpp),
      subAccountBalances: a.subAccountBalances.map((s) => ({
        id: s.id,
        subType: s.subType,
        cardName: s.cardName,
        cardProductName: s.cardProductName,
        cardNickname: s.cardNickname,
        accountHolderName: s.accountHolderName,
        providerAccountId: s.providerAccountId,
        last4: s.last4,
        balance: Math.max(0, s.balance),
        pendingBalance: s.pendingBalance,
        status: s.status,
        captureSource: s.captureSource,
        capturedAt: s.capturedAt,
        lastAttemptAt: s.lastAttemptAt,
        lastError: s.lastError,
        verificationStatus: s.verificationStatus,
        walletCardId: s.walletCardId,
      })),
      policy: { type: rule.type, months: rule.months, resetConditions: src?.resetConditions ?? [], verified: rule.verified, source: rule.source, origin: rule.origin },
      /** the program's own rule, shown beside an account's override */
      programPolicy: { type: src?.policyType ?? 'UNKNOWN', months: src?.policyMonths ?? null, verified: src?.policyVerified ?? false, source: src?.policySource ?? null },
      prediction,
      expiredPoints: recent.filter((e) => e.kind === 'EXPIRE').reduce((s, e) => s + Math.abs(e.points), 0),
      redeemedPoints: recent.filter((e) => e.kind === 'REDEEM').reduce((s, e) => s + Math.abs(e.points), 0),
    };
  }

  private async rows(userId: string): Promise<AccountRow[]> {
    return this.prisma.loyaltyAccount.findMany({ where: { userId }, include: accountInclude, orderBy: [{ balance: 'desc' }] });
  }

  async accounts(userId: string, now = new Date()) {
    return (await this.rows(userId)).map((a) => this.view(a, now));
  }

  async createAccount(userId: string, dto: CreateAccountDto) {
    await this.profile(userId, dto.profileId);
    const given = [dto.programCode, dto.currencyCode, dto.customName].filter(Boolean).length;
    if (given !== 1) throw new BadRequestException('Give exactly one of programCode, currencyCode or customName');
    const program = await this.programByCode(dto.programCode);
    let currencyId: string | null = null;
    if (dto.currencyCode) {
      const c = await this.prisma.rewardCurrency.findUnique({ where: { code: dto.currencyCode.toUpperCase() } });
      if (!c || c.isCash) throw new BadRequestException(`Unknown points currency "${dto.currencyCode}"`);
      currencyId = c.id;
    }
    const balance = dto.balance ?? 0;
    const row = await this.prisma.loyaltyAccount.create({
      data: {
        userId,
        profileId: dto.profileId,
        programId: program?.id ?? null,
        currencyId,
        customName: dto.customName ?? null,
        customKind: dto.customName ? dto.customKind ?? 'OTHER' : null,
        // a valuation the member gives overrides the program's own, for this account only
        customCentsPerPoint: dto.customCentsPerPoint ?? (dto.customName ? 1 : null),
        active: dto.active ?? true,
        nickname: dto.nickname ?? null,
        accountNumberEnc: dto.accountNumber ? encryptSecret(dto.accountNumber) : null,
        accountLast4: dto.accountNumber ? dto.accountNumber.slice(-4) : null,
        memberSince: date(dto.memberSince),
        balance,
        pendingBalance: dto.pendingBalance ?? 0,
        lifetimePoints: dto.lifetimePoints ?? balance,
        statusLevel: dto.statusLevel ?? null,
        statusDeadline: date(dto.statusDeadline),
        expiresAt: date(dto.expiresAt),
        lastActivityAt: date(dto.lastActivityAt),
        source: dto.source ?? 'MANUAL',
        transferable: dto.transferable ?? null,
        notes: dto.notes ?? null,
        provenance: Object.fromEntries(
          (['balance', 'pendingBalance', 'lifetimePoints', 'statusLevel', 'statusDeadline', 'expiresAt', 'lastActivityAt'] as const)
            .filter((f) => (dto as unknown as Record<string, unknown>)[f] != null && (dto as unknown as Record<string, unknown>)[f] !== 0)
            .map((f) => [f, { sourceType: 'MANUAL', reliability: 25, observedAt: new Date().toISOString(), verification: 'UNVERIFIED' }]),
        ) as Prisma.InputJsonValue,
        balanceSource: balance > 0 ? 'MANUAL' : null,
        balanceObservedAt: balance > 0 ? new Date() : null,
        refreshConfidence: balance > 0 ? 25 : 0,
        lastSuccessfulRefreshAt: new Date(),
        events: balance > 0 ? { create: [{ userId, kind: 'SNAPSHOT', points: 0, balanceAfter: balance, note: 'Opening balance' }] } : undefined,
      },
      include: accountInclude,
    });
    return this.view(row, new Date());
  }

  private async ownedAccount(userId: string, id: string): Promise<AccountRow> {
    const a = await this.prisma.loyaltyAccount.findFirst({ where: { id, userId }, include: accountInclude });
    if (!a) throw new NotFoundException('Account not found');
    return a;
  }

  /**
   * Manual edits go through the same funnel as every other source (source MANUAL, reliability 25), so they are
   * audited and a lower-confidence value never silently replaces a higher one. `force` records an explicit override.
   */
  async updateAccount(userId: string, id: string, dto: UpdateAccountDto) {
    const a = await this.ownedAccount(userId, id);
    const data: Prisma.LoyaltyAccountUpdateInput = {};
    if (dto.nickname !== undefined) data.nickname = dto.nickname;
    if (dto.accountNumber !== undefined) {
      data.accountNumberEnc = encryptSecret(dto.accountNumber);
      data.accountLast4 = dto.accountNumber.slice(-4);
    }
    if (dto.transferable !== undefined) data.transferable = dto.transferable;
    if (dto.notes !== undefined) data.notes = dto.notes;
    if (dto.customCentsPerPoint !== undefined) data.customCentsPerPoint = dto.customCentsPerPoint;
    if (dto.active !== undefined) data.active = dto.active;
    Object.assign(data, await this.settingsData(userId, a, dto));
    if (Object.keys(data).length) await this.prisma.loyaltyAccount.update({ where: { id }, data });
    const now = new Date();
    const obs: ParsedObservation[] = [];
    const push = (field: string, value: unknown, changed: boolean) => {
      if (changed) obs.push({ entity: 'ACCOUNT', field, value, rule: 'manual', ruleConfidence: 100, observedAt: now });
    };
    push('balance', dto.balance, dto.balance !== undefined && dto.balance !== a.balance);
    push('pendingBalance', dto.pendingBalance, dto.pendingBalance !== undefined && dto.pendingBalance !== a.pendingBalance);
    push('lifetimePoints', dto.lifetimePoints, dto.lifetimePoints !== undefined && dto.lifetimePoints !== a.lifetimePoints);
    push('statusLevel', dto.statusLevel, dto.statusLevel !== undefined && dto.statusLevel !== a.statusLevel);
    push('statusDeadline', date(dto.statusDeadline), dto.statusDeadline !== undefined);
    push('expiresAt', dto.expiresAt === null ? null : date(dto.expiresAt), dto.expiresAt !== undefined);
    push('lastActivityAt', date(dto.lastActivityAt), dto.lastActivityAt !== undefined);
    let outcome: IngestResult | null = null;
    if (obs.length) outcome = await this.ingest.apply({ userId, programCode: 'MANUAL', sourceType: 'MANUAL', method: 'manual-edit', evidenceHash: evidenceHashOf('manual', id, obs.map((o) => `${o.field}=${String(o.value)}`).join(','), now.getTime()), now, accountId: id, force: dto.force }, obs);
    const row = await this.ownedAccount(userId, id);
    return { ...this.view(row, new Date()), ingest: outcome };
  }

  /**
   * The edit form's settings: owner, Don't expire, Background updating, Don't update, Archived, Auto-login, how the
   * sign-in is kept, Balance Watch and a goal. Don't update turns off Background updating, Balance Watch and Auto-login.
   */
  private async settingsData(userId: string, a: AccountRow, dto: UpdateAccountDto): Promise<Prisma.LoyaltyAccountUpdateInput> {
    const data: Prisma.LoyaltyAccountUpdateInput = {};
    if (dto.profileId !== undefined && dto.profileId !== a.profileId) {
      await this.profile(userId, dto.profileId);
      data.profile = { connect: { id: dto.profileId } };
    }
    for (const f of ['archived', 'doNotExpire', 'backgroundUpdating', 'dontUpdate'] as const) if (dto[f] !== undefined) data[f] = dto[f];
    if (dto.goalPoints !== undefined) data.goalPoints = dto.goalPoints;
    if (dto.expiryPolicyType !== undefined) {
      data.expiryPolicyType = dto.expiryPolicyType;
      data.expiryPolicyMonths = dto.expiryPolicyType === 'ACTIVITY' || dto.expiryPolicyType === 'FIXED' ? dto.expiryPolicyMonths ?? a.expiryPolicyMonths ?? null : null;
      if ((dto.expiryPolicyType === 'ACTIVITY' || dto.expiryPolicyType === 'FIXED') && !data.expiryPolicyMonths) throw new BadRequestException('Give the number of months for this rule');
    } else if (dto.expiryPolicyMonths !== undefined) data.expiryPolicyMonths = dto.expiryPolicyMonths;
    if (dto.credentialMode !== undefined) {
      // an older client's "Program e-mails": no live source, e-mails on
      const mode = dto.credentialMode === 'EMAIL' ? 'MANUAL' : dto.credentialMode;
      if (dto.credentialMode === 'EMAIL' && dto.emailUpdates === undefined) data.emailUpdates = true;
      if (mode === 'SERVER_VAULT' && !a.credential) throw new BadRequestException('Save the sign-in first to keep it on the server');
      if (mode !== 'SERVER_VAULT' && a.credential) throw new BadRequestException('Remove the stored sign-in first');
      data.credentialMode = mode;
    }
    if (dto.emailUpdates !== undefined) data.emailUpdates = dto.emailUpdates;
    if (dto.autoLogin === true && !a.credential) throw new BadRequestException('Auto-login needs a stored sign-in');
    if (dto.autoLogin !== undefined) data.autoLogin = dto.autoLogin;
    if (dto.balanceWatch !== undefined) {
      if (dto.balanceWatch === null) Object.assign(data, { watchStartedAt: null, watchBaseline: null, watchSource: null, watchExpectedPoints: null, watchRequestedAt: null });
      else {
        if (dto.dontUpdate ?? a.dontUpdate) throw new BadRequestException("Balance Watch needs updating: turn off Don't update first");
        Object.assign(data, { watchStartedAt: a.watchStartedAt ?? new Date(), watchBaseline: a.watchStartedAt ? a.watchBaseline : a.balance, watchSource: dto.balanceWatch.source ?? null, watchExpectedPoints: dto.balanceWatch.expectedPoints ?? null, watchRequestedAt: date(dto.balanceWatch.requestedAt) });
      }
    }
    if (dto.dontUpdate === true) Object.assign(data, { backgroundUpdating: false, autoLogin: false, watchStartedAt: null, watchBaseline: null, watchSource: null, watchExpectedPoints: null, watchRequestedAt: null });
    return data;
  }

  async deleteAccount(userId: string, id: string) {
    await this.ownedAccount(userId, id);
    await this.prisma.loyaltyAccount.delete({ where: { id } });
  }

  /**
   * The accounts dashboard (AwardWallet parity): category → member groups, status, unconfirmed changes with OK,
   * sub-accounts (certificates, elite status, the cards that earn a bank's points), totals and the year's expiring value.
   */
  async accountsDashboard(userId: string, opts: { archived?: boolean; profileId?: string | null } = {}, now = new Date()) {
    if (opts.profileId) await this.profile(userId, opts.profileId);
    const [accounts, members, pending, changes, certs, statuses, cards, targets] = await Promise.all([
      this.accounts(userId, now),
      this.prisma.profile.findMany({ where: { userId }, select: { id: true, nickname: true, isPrimary: true }, orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }] }),
      this.prisma.loyaltyObservation.findMany({ where: { userId, entity: 'ACCOUNT', field: 'balance', outcome: { in: ['PENDING', 'CONFLICT'] }, resolvedAt: null, accountId: { not: null } }, select: { id: true, accountId: true, value: true, sourceType: true, observedAt: true } }),
      this.prisma.loyaltyEvent.findMany({ where: { userId, kind: { not: 'SNAPSHOT' }, occurredAt: { gte: new Date(now.getTime() - 30 * DAY) } }, select: { accountId: true, points: true, occurredAt: true } }),
      this.certificates(userId, undefined, now),
      this.statuses(userId, now),
      this.prisma.walletCard.findMany({ where: { wallet: { userId }, status: { not: 'CLOSED' } }, select: { id: true, profileId: true, nickname: true, lastFour: true, cardholder: true, card: { select: { name: true, currency: { select: { code: true } } } } } }),
      // how each account is refreshed and how the last try went (SyncStatusService keeps these, key loyalty:<accountId>)
      this.prisma.syncTarget.findMany({ where: { userId, kind: 'LOYALTY_ACCOUNT' }, select: { id: true, key: true, status: true, channel: true, actionKind: true, actionText: true, actionUrl: true, lastError: true } }),
    ]);
    const key = (program: string | null | undefined, member: string) => `${(program ?? '').toLowerCase()}|${member}`;
    const byProgram = new Map(accounts.map((a) => [key(a.programName, a.member), a.id]));
    const subs: SubAccountInput[] = [];
    for (const c of certs) {
      if (!isLive(c.view)) continue;
      const accountId = c.accountId ?? byProgram.get(key(c.program, c.member));
      if (accountId) subs.push({ accountId, kind: 'CERTIFICATE', name: c.name, valueCents: c.worth.cents || null, expiresAt: c.expiresAt, daysLeft: c.view.daysLeft });
    }
    for (const s of statuses) {
      if (!s.current) continue;
      const accountId = byProgram.get(key(s.program, s.member));
      if (accountId) subs.push({ accountId, kind: 'STATUS', name: `${s.level} status`, expiresAt: s.expiresAt, daysLeft: s.view.daysLeft });
    }
    const memberById = new Map(members.map((m) => [m.id, m.nickname]));
    const walletById = new Map(cards.map((w) => [w.id, w]));
    const attachedWalletIds = new Set<string>();
    const attachedKeys = new Set<string>();
    for (const a of accounts) {
      for (const s of a.subAccountBalances) {
        if (s.walletCardId) attachedWalletIds.add(s.walletCardId);
        const l4 = normalizeLast4(s.last4);
        if (l4) attachedKeys.add(`${a.id}|${l4}`);
        const w = s.walletCardId ? walletById.get(s.walletCardId) : undefined;
        const productTitle = w?.card.name ?? s.cardProductName ?? s.cardName;
        const nickTitle = w?.nickname ?? s.cardNickname ?? null;
        const holderTitle = s.accountHolderName ?? (w?.profileId ? memberById.get(w.profileId) ?? null : null);
        const suspect = !w && s.subType === 'CARD' && !validateCardIdentityCandidate(productTitle).ok;
        subs.push({
          id: s.id,
          accountId: a.id,
          kind: 'CARD',
          name: productTitle,
          cardProductName: productTitle,
          cardNickname: nickTitle,
          accountHolderName: holderTitle,
          suspectIdentity: suspect,
          last4: l4,
          balance: s.balance,
          pendingBalance: s.pendingBalance,
          status: s.status,
          verificationStatus: s.verificationStatus,
          captureSource: s.captureSource,
          capturedAt: s.capturedAt,
          lastAttemptAt: s.lastAttemptAt,
          lastError: s.lastError,
          walletCardId: s.walletCardId,
          cardholder: w?.cardholder ?? null,
        });
      }
    }
    for (const w of cards) {
      if (attachedWalletIds.has(w.id)) continue;
      const canonical = canonicalProgramCode(w.card.currency?.code, ALIASES);
      if (!canonical) continue;
      const matching = accounts.filter((a) => canonicalProgramCode(a.programCode, ALIASES) === canonical);
      // Avoid cross-member leakage: exact member match first, or exact accountLast4 match, or unique unassigned fallback
      const wLast4 = normalizeLast4(w.lastFour);
      const acct =
        matching.find((a) => w.profileId && a.profileId === w.profileId && (!wLast4 || !a.accountLast4 || normalizeLast4(a.accountLast4) === wLast4)) ??
        (w.profileId ? matching.find((a) => a.profileId === w.profileId) : matching.length === 1 ? matching[0] : undefined);
      if (!acct) continue;
      if (wLast4 && attachedKeys.has(`${acct.id}|${wLast4}`)) continue;
      subs.push({
        accountId: acct.id,
        kind: 'CARD',
        name: w.card.name,
        cardProductName: w.card.name,
        cardNickname: w.nickname ?? null,
        accountHolderName: w.profileId ? memberById.get(w.profileId) ?? null : null,
        suspectIdentity: false,
        last4: w.lastFour,
        balance: null,
        status: 'UNAVAILABLE',
        verificationStatus: 'UNVERIFIED',
        walletCardId: w.id,
        cardholder: w.cardholder,
      });
    }
    return buildAccountsDashboard({
      accounts,
      members,
      pending: pending.filter((p) => typeof p.value === 'number').map((p) => ({ observationId: p.id, accountId: p.accountId as string, value: p.value as number, source: p.sourceType, observedAt: p.observedAt })),
      changes,
      subAccounts: subs,
      sync: targets.filter((t) => t.key.startsWith('loyalty:')).map((t) => ({ accountId: t.key.slice('loyalty:'.length), targetId: t.id, status: t.status, channel: t.channel, actionKind: t.actionKind, actionText: t.actionText, actionUrl: t.actionUrl, lastError: t.lastError })),
      archived: !!opts.archived,
      profileId: opts.profileId ?? null,
      now,
    });
  }

  /** Correct a program's (or bank currency's) expiry rule; marked verified with its source unless said otherwise. */
  async setProgramPolicy(code: string, dto: { policyType: string; months?: number; resetConditions?: string[]; note?: string; source: string; verified?: boolean }) {
    const months = dto.policyType === 'ACTIVITY' || dto.policyType === 'FIXED' ? dto.months ?? null : null;
    if ((dto.policyType === 'ACTIVITY' || dto.policyType === 'FIXED') && !months) throw new BadRequestException('Give the number of months for this rule');
    const data = { policyType: dto.policyType as never, policyMonths: months, resetConditions: dto.resetConditions ?? [], policyNote: dto.note ?? null, policySource: dto.source, policyVerified: dto.verified ?? true };
    const p = await this.prisma.loyaltyProgram.findUnique({ where: { code } });
    if (p) return this.prisma.loyaltyProgram.update({ where: { code }, data, select: { code: true, policyType: true, policyMonths: true, policyVerified: true, policySource: true } });
    const c = await this.prisma.rewardCurrency.findUnique({ where: { code } });
    if (!c) throw new NotFoundException('Program not found');
    return this.prisma.rewardCurrency.update({ where: { code }, data, select: { code: true, policyType: true, policyMonths: true, policyVerified: true, policySource: true } });
  }

  async reconcileAccount(userId: string, id: string, mode: 'CALCULATED' | 'REPORTED', now = new Date()) {
    return this.ingest.reconcileAccountChoice(userId, id, mode, now);
  }

  /** An account's change log: balance events and what each source reported (accepted, held or rejected). */
  async changeLog(userId: string, id: string, limit = 100) {
    await this.ownedAccount(userId, id);
    const [events, observations] = await Promise.all([
      this.prisma.loyaltyEvent.findMany({ where: { userId, accountId: id }, orderBy: { occurredAt: 'desc' }, take: limit, select: { kind: true, points: true, balanceAfter: true, occurredAt: true, note: true } }),
      this.prisma.loyaltyObservation.findMany({ where: { userId, accountId: id, entity: 'ACCOUNT' }, orderBy: { observedAt: 'desc' }, take: limit, select: { id: true, field: true, value: true, sourceType: true, method: true, outcome: true, observedAt: true, resolvedAt: true } }),
    ]);
    return { events, observations: observations.map((o) => ({ ...o, method: o.method.slice(0, 40) })) };
  }

  /** OK on one or more unconfirmed balance changes (all of them when no ids are given). */
  async confirmChanges(userId: string, ids?: string[], now = new Date()) {
    const rows = await this.prisma.loyaltyObservation.findMany({ where: { userId, entity: 'ACCOUNT', outcome: { in: ['PENDING', 'CONFLICT'] }, resolvedAt: null, ...(ids?.length ? { id: { in: ids } } : { field: 'balance' }) }, select: { id: true } });
    for (const r of rows) await this.ingest.resolve(userId, r.id, 'ACCEPT', now);
    return { confirmed: rows.length };
  }

  /** Records a balance change. Earn, purchase, transfer and redeem count as activity for expiration unless set otherwise. */
  async addEvent(userId: string, id: string, dto: AccountEventDto) {
    const a = await this.ownedAccount(userId, id);
    const at = dto.occurredAt ? new Date(dto.occurredAt) : new Date();
    let delta = 0;
    let balance = a.balance;
    if (dto.kind === 'SNAPSHOT') balance = dto.balance ?? a.balance;
    else if (dto.kind === 'ADJUST') {
      if (dto.balance == null) throw new BadRequestException('ADJUST needs the new balance');
      delta = dto.balance - a.balance;
      balance = dto.balance;
    } else if (INFLOW.includes(dto.kind)) {
      delta = dto.points;
      balance = a.balance + dto.points;
    } else if (OUTFLOW.includes(dto.kind)) {
      if (dto.points > a.balance) throw new BadRequestException('That is more points than the account holds');
      delta = -dto.points;
      balance = a.balance - dto.points;
    }
    const data: Prisma.LoyaltyAccountUpdateInput = { balance, refreshedAt: new Date() };
    if (balance !== a.balance) {
      // the balance now comes from this manual entry
      data.provenance = { ...((a.provenance ?? {}) as Record<string, unknown>), balance: { sourceType: 'MANUAL', reliability: 25, observedAt: at.toISOString(), verification: 'UNVERIFIED' } } as Prisma.InputJsonValue;
      data.balanceSource = 'MANUAL';
      data.balanceObservedAt = at;
    }
    if (ACTIVITY.includes(dto.kind) && (!a.lastActivityAt || at > a.lastActivityAt)) data.lastActivityAt = at;
    if (['EARN', 'BONUS', 'PURCHASE'].includes(dto.kind)) data.lifetimePoints = a.lifetimePoints + dto.points;
    await this.prisma.$transaction([
      this.prisma.loyaltyEvent.create({ data: { userId, accountId: id, kind: dto.kind, points: delta, balanceAfter: balance, occurredAt: at, note: dto.note ?? null } }),
      this.prisma.loyaltyAccount.update({ where: { id }, data }),
    ]);
    return this.view(await this.ownedAccount(userId, id), new Date());
  }

  /** Balance history by month, category totals and growth for one account. */
  async history(userId: string, id: string, months = 12, now = new Date()) {
    const a = await this.ownedAccount(userId, id);
    const events = a.events.map((e) => ({ kind: e.kind, points: e.points, balanceAfter: e.balanceAfter, occurredAt: e.occurredAt }));
    const series = monthlyHistory(events, a.balance, now, Math.min(Math.max(months, 2), 60));
    return { account: this.view(a, now), months: series, growth: growthSummary(series), totals: trackingTotals(events, a.balance, a.pendingBalance), events: a.events.slice(-100).reverse() };
  }

  /** One row per account: expiry, risk, alert text and ways to keep the points alive. */
  async expirations(userId: string, now = new Date()) {
    const accts = (await this.accounts(userId, now)).filter((a) => a.balance > 0);
    const items = accts.map((a) => ({
      accountId: a.id,
      member: a.member,
      program: a.nickname ? `${a.programName} (${a.nickname})` : a.programName,
      unit: a.unit,
      balance: a.balance,
      valueCents: a.valueCents,
      prediction: a.prediction,
      policy: a.policy,
      message: a.prediction.level === 'NONE' || (a.prediction.level === 'LOW' && a.prediction.expiresAt == null) ? null : alertText(a.programName, a.unit, a.prediction),
      preservation: a.prediction.level === 'HIGH' || a.prediction.level === 'MEDIUM' || a.prediction.level === 'EXPIRED' ? preservationAdvice(a.kind, a.policy.resetConditions, a.prediction.daysLeft).slice(0, 5) : [],
    }));
    items.sort((x, y) => y.prediction.riskScore - x.prediction.riskScore || (x.prediction.daysLeft ?? 99_999) - (y.prediction.daysLeft ?? 99_999));
    return { generatedAt: now, atRiskPoints: items.filter((i) => i.prediction.level === 'HIGH' || i.prediction.level === 'EXPIRED').reduce((s, i) => s + i.prediction.atRiskPoints, 0), items };
  }

  // ───────────── certificates ─────────────

  private certDomain(c: Prisma.LoyaltyCertificateGetPayload<{ include: { profile: { select: { nickname: true } }; program: { select: { name: true; centsPerPoint: true } } } }>): Cert & { memberId: string; usedAt: Date | null } {
    const cert: Cert & { memberId: string; usedAt: Date | null } = { id: c.id, category: c.category, name: c.name, program: c.program?.name ?? c.programName ?? null, member: c.profile.nickname, memberId: c.profileId, status: c.status, quantity: c.quantity, issuedAt: c.issuedAt, expiresAt: c.expiresAt, pointCap: c.pointCap, eligible: c.eligible, blackout: c.blackout, restrictions: c.restrictions, transferable: c.transferable, potentialValueCents: c.potentialValueCents, valueCents: c.valueCents, usedAt: c.usedAt };
    // no value entered: what it is likely worth (a free night up to its point cap, at the program's ¢ per point)
    cert.estimatedValueCents = certificateEstimateCents(cert, c.program ? Number(c.program.centsPerPoint) : null);
    return cert;
  }

  private async certRows(userId: string) {
    return this.prisma.loyaltyCertificate.findMany({ where: { userId }, include: { profile: { select: { nickname: true } }, program: { select: { name: true, centsPerPoint: true } } }, orderBy: [{ expiresAt: 'asc' }] });
  }

  async certificates(userId: string, category?: string, now = new Date()) {
    const rows = (await this.certRows(userId)).filter((c) => !category || c.category === category);
    return rows.map((c) => {
      const cert = this.certDomain(c);
      // what it counts for in every total (entered, else estimated, else none); a travel credit is its cash value
      const worth = c.category === 'TRAVEL_CREDIT' ? { cents: certValueCents(cert), basis: 'ENTERED' as const } : certWorth(cert);
      return { ...cert, subtype: c.subtype, number: c.number, fareClasses: c.fareClasses, usageNote: c.usageNote, accountId: c.accountId, view: certState(c, now), worth };
    });
  }

  /** Live certificates as the totals see them: the one input to Loyalty Overview and the Certificates hub. */
  private liveCertWorths(certs: Awaited<ReturnType<LoyaltyService['certificates']>>): CertWorthRow[] {
    return certs.filter((c) => isLive(c.view)).map((c) => ({ category: c.category, member: c.member, quantity: c.quantity, valueCents: c.worth.cents, basis: c.worth.basis, program: c.program }));
  }

  /** Certificate counts and value, the same numbers the Loyalty Overview's Certificates tile shows; travel credits beside them. */
  async certificateSummary(userId: string, now = new Date()) {
    const certs = await this.certificates(userId, undefined, now);
    const live = this.liveCertWorths(certs);
    const credits = live.filter((c) => c.category === 'TRAVEL_CREDIT');
    return { ...certificateMetrics(live), travelCredits: { count: credits.length, valueCents: credits.reduce((s, c) => s + c.valueCents, 0) } };
  }

  // ───────────── program credits ─────────────

  /** Each program's credits, apart from its points value; optionally one household member's. */
  async programCredits(userId: string, memberId?: string, now = new Date()) {
    if (memberId) await this.profile(userId, memberId);
    const [accounts, rows] = await Promise.all([
      this.accounts(userId, now),
      this.prisma.loyaltyCertificate.findMany({ where: { userId, category: 'TRAVEL_CREDIT' }, include: { profile: { select: { nickname: true } }, program: { select: { code: true, name: true } } } }),
    ]);
    return buildProgramCredits(
      accounts.map((a) => ({ memberId: a.profileId, member: a.member, programCode: a.programCode, programName: a.programName, valueCents: a.valueCents, active: a.active })),
      rows.map((c) => ({ id: c.id, memberId: c.profileId, member: c.profile.nickname, programCode: c.program?.code ?? null, program: c.program?.name ?? c.programName, type: c.name, source: c.subtype, status: c.status, valueCents: c.valueCents, potentialValueCents: c.potentialValueCents, restrictions: c.restrictions, expiresAt: c.expiresAt })),
      now,
      memberId ?? null,
    );
  }

  /** A credit on a program: a registry program by code, a bank currency (kept by its name), or a program's name. */
  async createProgramCredit(userId: string, dto: ProgramCreditDto) {
    await this.profile(userId, dto.profileId);
    let programId: string | null = null;
    let programName: string | null = dto.programName?.trim() || null;
    if (dto.programCode) {
      const code = dto.programCode.toUpperCase();
      const [program, currency] = await Promise.all([this.prisma.loyaltyProgram.findUnique({ where: { code } }), this.prisma.rewardCurrency.findUnique({ where: { code } })]);
      if (program) [programId, programName] = [program.id, null];
      else if (currency) programName = currency.name;
      else throw new BadRequestException(`Unknown program "${dto.programCode}"`);
    }
    if (!programId && !programName) throw new BadRequestException('Say which program the credit is for (programCode or programName)');
    return this.prisma.loyaltyCertificate.create({
      data: {
        userId,
        profileId: dto.profileId,
        programId,
        programName,
        category: 'TRAVEL_CREDIT',
        name: dto.type.trim(),
        subtype: dto.source?.trim() || null,
        valueCents: dto.balanceCents ?? 0,
        potentialValueCents: dto.annualCents ?? 0,
        restrictions: creditTerms({ resets: dto.resets, annualCents: dto.annualCents, notes: dto.notes }),
        expiresAt: date(dto.expiresAt),
        status: dto.status ?? 'AVAILABLE',
        quantity: 1,
      },
    });
  }

  private async ownedCredit(userId: string, id: string) {
    const c = await this.prisma.loyaltyCertificate.findFirst({ where: { id, userId, category: 'TRAVEL_CREDIT' } });
    if (!c) throw new NotFoundException('Credit not found');
    return c;
  }

  /** Balance, expiry, status, yearly value, reset rule, notes or source; what is not sent is kept. */
  async updateProgramCredit(userId: string, id: string, dto: UpdateProgramCreditDto) {
    const c = await this.ownedCredit(userId, id);
    const old = creditTermsOf(c.restrictions);
    const annual = dto.annualCents !== undefined ? dto.annualCents : c.potentialValueCents > 0 ? c.potentialValueCents : null;
    const data: Prisma.LoyaltyCertificateUpdateInput = {
      restrictions: creditTerms({ resets: dto.resets !== undefined ? dto.resets : old.resets, annualCents: annual, notes: dto.notes !== undefined ? dto.notes : old.notes }),
    };
    if (dto.balanceCents !== undefined) data.valueCents = dto.balanceCents;
    if (dto.annualCents !== undefined) data.potentialValueCents = dto.annualCents ?? 0;
    if (dto.source !== undefined) data.subtype = dto.source?.trim() || null;
    if (dto.type !== undefined) data.name = dto.type.trim();
    if (dto.expiresAt !== undefined) data.expiresAt = dto.expiresAt ? date(dto.expiresAt) : null;
    if (dto.status !== undefined) {
      data.status = dto.status;
      data.usedAt = dto.status === 'USED' ? new Date() : null;
    }
    return this.prisma.loyaltyCertificate.update({ where: { id }, data });
  }

  async deleteProgramCredit(userId: string, id: string) {
    await this.ownedCredit(userId, id);
    await this.prisma.loyaltyCertificate.delete({ where: { id } });
  }

  async createCertificate(userId: string, dto: CertificateDto) {
    await this.profile(userId, dto.profileId);
    const program = await this.programByCode(dto.programCode);
    if (dto.accountId) await this.ownedAccount(userId, dto.accountId);
    const issued = date(dto.issuedAt);
    const expires = date(dto.expiresAt);
    if (issued && expires && expires < issued) throw new BadRequestException('expiresAt must be after issuedAt');
    const row = await this.prisma.loyaltyCertificate.create({
      data: {
        userId, profileId: dto.profileId, programId: program?.id ?? null, programName: program ? null : dto.programName ?? null, accountId: dto.accountId ?? null, category: dto.category, subtype: dto.subtype ?? null, name: dto.name,
        number: dto.number ?? null, issuedAt: issued, expiresAt: expires, quantity: dto.quantity ?? 1, pointCap: dto.pointCap ?? null, restrictions: dto.restrictions ?? null,
        eligible: dto.eligible ?? [], blackout: dto.blackout ?? null, fareClasses: dto.fareClasses ?? null, transferable: dto.transferable ?? false, potentialValueCents: dto.potentialValueCents ?? 0,
        valueCents: dto.valueCents ?? null, status: dto.status ?? 'AVAILABLE',
      },
    });
    return row;
  }

  private async ownedCert(userId: string, id: string) {
    const c = await this.prisma.loyaltyCertificate.findFirst({ where: { id, userId }, include: { profile: { select: { nickname: true } }, program: { select: { name: true, centsPerPoint: true } } } });
    if (!c) throw new NotFoundException('Certificate not found');
    return c;
  }

  async updateCertificate(userId: string, id: string, dto: UpdateCertificateDto) {
    await this.ownedCert(userId, id);
    const data: Prisma.LoyaltyCertificateUpdateInput = {};
    if (dto.expiresAt !== undefined) data.expiresAt = date(dto.expiresAt);
    if (dto.quantity !== undefined) data.quantity = dto.quantity;
    if (dto.valueCents !== undefined) data.valueCents = dto.valueCents;
    if (dto.potentialValueCents !== undefined) data.potentialValueCents = dto.potentialValueCents;
    if (dto.restrictions !== undefined) data.restrictions = dto.restrictions;
    if (dto.blackout !== undefined) data.blackout = dto.blackout;
    if (dto.usageNote !== undefined) data.usageNote = dto.usageNote;
    if (dto.status !== undefined) {
      data.status = dto.status;
      data.usedAt = dto.status === 'USED' ? new Date() : null;
    }
    return this.prisma.loyaltyCertificate.update({ where: { id }, data });
  }

  async deleteCertificate(userId: string, id: string) {
    await this.ownedCert(userId, id);
    await this.prisma.loyaltyCertificate.delete({ where: { id } });
  }

  /** Expiring and unused certificates, with the best qualifying hotel from the stays you give (or the stored value). */
  async certificateIntelligence(userId: string, stays: Stay[] = [], now = new Date()) {
    const certs = (await this.certRows(userId)).map((c) => this.certDomain(c));
    return certificateOpportunities(certs, stays, now);
  }

  async checkRedemption(userId: string, id: string, stays: Stay[], now = new Date()) {
    const c = this.certDomain(await this.ownedCert(userId, id));
    return stays.map((s) => ({ hotel: s.hotel, checkIn: day(s.checkIn), ...checkFreeNight(c, s, now) }));
  }

  // ───────────── elite status ─────────────

  private async statusRows(userId: string) {
    return this.prisma.eliteStatus.findMany({ where: { userId }, include: { profile: { select: { nickname: true } } }, orderBy: [{ expiresAt: 'desc' }, { createdAt: 'desc' }] });
  }

  private eliteDomain(s: Prisma.EliteStatusGetPayload<{ include: { profile: { select: { nickname: true } } } }>): Elite & { memberId: string } {
    return { id: s.id, program: s.programName, level: s.level, member: s.profile.nickname, memberId: s.profileId, periodStart: s.periodStart, expiresAt: s.expiresAt, metric: s.metric, progress: s.progress, required: s.required, maintained: s.maintained, valueCents: s.valueCents };
  }

  /** Every status row (the qualification history) with progress, renewal likelihood and actions; `current` marks the latest per member and program. */
  async statuses(userId: string, now = new Date()) {
    const rows = await this.statusRows(userId);
    const latest = new Map<string, string>();
    for (const r of rows) {
      const key = `${r.profileId}|${r.programName.toLowerCase()}`;
      if (!latest.has(key)) latest.set(key, r.id); // rows are newest first
    }
    return rows.map((r) => ({ ...this.eliteDomain(r), kind: r.kind, lifetime: r.lifetime, earnedAt: r.earnedAt, renewalRequirement: r.renewalRequirement, benefits: r.benefits, current: latest.get(`${r.profileId}|${r.programName.toLowerCase()}`) === r.id, view: eliteView(this.eliteDomain(r), now) }));
  }

  // ───────────── cash-back balances ─────────────

  /** Each member's cash-back sites with the balances they reported or imported (no site is ever logged into). */
  async cashbackAccounts(userId: string) {
    const rows = await this.prisma.userCashbackAccount.findMany({ where: { userId }, include: { site: { select: { code: true, name: true, kind: true, pointCents: true } }, profile: { select: { nickname: true } } }, orderBy: [{ balanceCents: 'desc' }] });
    return rows.map((r) => ({
      id: r.id,
      memberId: r.profileId,
      member: r.profile.nickname,
      siteCode: r.site.code,
      site: r.site.name,
      kind: r.site.kind,
      balanceCents: r.balanceCents,
      pendingCents: r.pendingCents,
      lifetimeCents: r.lifetimeCents,
      expiresAt: r.expiresAt,
      balanceUpdatedAt: r.balanceUpdatedAt,
      source: r.balanceSource,
    }));
  }

  /** Records a cash-back balance; adds the site to the member's sites when it is not there yet. Lifetime earnings never go down. */
  async setCashbackBalance(userId: string, dto: CashbackBalanceDto, source: 'MANUAL' | 'IMPORT' = 'MANUAL', now = new Date()) {
    await this.profile(userId, dto.profileId);
    const site = await this.prisma.cashbackSite.findUnique({ where: { code: dto.siteCode } });
    if (!site) throw new BadRequestException(`Unknown cash-back site "${dto.siteCode}"`);
    const cur = await this.prisma.userCashbackAccount.findUnique({ where: { profileId_siteId: { profileId: dto.profileId, siteId: site.id } } });
    const balanceCents = dto.balanceCents ?? cur?.balanceCents ?? 0;
    const pendingCents = dto.pendingCents ?? cur?.pendingCents ?? 0;
    // with no lifetime figure, a balance that grew counts the growth as earned
    const grown = cur ? Math.max(0, balanceCents + pendingCents - cur.balanceCents - cur.pendingCents) : balanceCents + pendingCents;
    const lifetimeCents = Math.max(cur?.lifetimeCents ?? 0, dto.lifetimeCents ?? (cur?.lifetimeCents ?? 0) + grown);
    const data = { balanceCents, pendingCents, lifetimeCents, expiresAt: dto.expiresAt === undefined ? cur?.expiresAt ?? null : date(dto.expiresAt), balanceUpdatedAt: now, balanceSource: source };
    const row = await this.prisma.userCashbackAccount.upsert({ where: { profileId_siteId: { profileId: dto.profileId, siteId: site.id } }, update: data, create: { userId, profileId: dto.profileId, siteId: site.id, ...data } });
    return { id: row.id, siteCode: site.code, ...data };
  }

  async createStatus(userId: string, dto: StatusDto) {
    await this.profile(userId, dto.profileId);
    const program = await this.programByCode(dto.programCode);
    if (dto.accountId) await this.ownedAccount(userId, dto.accountId);
    return this.prisma.eliteStatus.create({
      data: { userId, profileId: dto.profileId, programId: program?.id ?? null, accountId: dto.accountId ?? null, programName: dto.programName, kind: dto.kind, level: dto.level, earnedAt: date(dto.earnedAt), lifetime: dto.lifetime ?? false, periodStart: date(dto.periodStart), expiresAt: date(dto.expiresAt), metric: dto.metric ?? null, progress: dto.progress ?? 0, required: dto.required ?? 0, maintained: dto.maintained ?? false, renewalRequirement: dto.renewalRequirement ?? null, benefits: dto.benefits ?? [], valueCents: dto.valueCents ?? 0 },
    });
  }

  async updateStatus(userId: string, id: string, dto: UpdateStatusDto) {
    const s = await this.prisma.eliteStatus.findFirst({ where: { id, userId } });
    if (!s) throw new NotFoundException('Status not found');
    return this.prisma.eliteStatus.update({ where: { id }, data: { ...(dto.level !== undefined && { level: dto.level }), ...(dto.lifetime !== undefined && { lifetime: dto.lifetime }), ...(dto.expiresAt !== undefined && { expiresAt: date(dto.expiresAt) }), ...(dto.progress !== undefined && { progress: dto.progress }), ...(dto.required !== undefined && { required: dto.required }), ...(dto.maintained !== undefined && { maintained: dto.maintained }), ...(dto.valueCents !== undefined && { valueCents: dto.valueCents }) } });
  }

  async deleteStatus(userId: string, id: string) {
    const r = await this.prisma.eliteStatus.deleteMany({ where: { id, userId } });
    if (!r.count) throw new NotFoundException('Status not found');
  }

  // ───────────── memberships ─────────────

  private memberDomain(m: Prisma.MembershipGetPayload<{ include: { profile: { select: { nickname: true } } } }>): Member & { memberId: string } {
    return { id: m.id, kind: m.kind, name: m.name, member: m.profile.nickname, memberId: m.profileId, expiresAt: m.expiresAt, renewalAt: m.renewalAt, renewalCostCents: m.renewalCostCents, autoRenew: m.autoRenew, annualValueCents: m.annualValueCents };
  }

  async memberships(userId: string, credits: CreditInfo[] = [], now = new Date()) {
    const rows = await this.prisma.membership.findMany({ where: { userId }, include: { profile: { select: { nickname: true } } }, orderBy: [{ expiresAt: 'asc' }] });
    return rows.map((m) => {
      const d = this.memberDomain(m);
      const sug = renewalCreditSuggestion(d, credits.map((c) => ({ benefit: c.benefit, card: c.card, remainingCents: c.remainingCents })));
      return { ...d, joinedAt: m.joinedAt, memberLast4: m.memberLast4, benefits: m.benefits, renewalMethod: m.renewalMethod, linkedWalletCardId: m.linkedWalletCardId, notes: m.notes, view: membershipView(d, now), creditSuggestion: sug?.text ?? null };
    });
  }

  async createMembership(userId: string, dto: MembershipDto) {
    await this.profile(userId, dto.profileId);
    if (dto.linkedWalletCardId) {
      const wc = await this.prisma.walletCard.findFirst({ where: { id: dto.linkedWalletCardId, wallet: { userId } }, select: { id: true } });
      if (!wc) throw new BadRequestException('Linked card not found in your wallet');
    }
    return this.prisma.membership.create({
      data: { userId, profileId: dto.profileId, kind: dto.kind, name: dto.name, joinedAt: date(dto.joinedAt), renewalAt: date(dto.renewalAt), expiresAt: date(dto.expiresAt), memberNumberEnc: dto.memberNumber ? encryptSecret(dto.memberNumber) : null, memberLast4: dto.memberNumber ? dto.memberNumber.slice(-4) : null, benefits: dto.benefits ?? [], renewalCostCents: dto.renewalCostCents ?? 0, renewalMethod: dto.renewalMethod ?? null, autoRenew: dto.autoRenew ?? false, linkedWalletCardId: dto.linkedWalletCardId ?? null, annualValueCents: dto.annualValueCents ?? 0, notes: dto.notes ?? null },
      select: { id: true, kind: true, name: true, expiresAt: true, memberLast4: true },
    });
  }

  async updateMembership(userId: string, id: string, dto: UpdateMembershipDto) {
    const m = await this.prisma.membership.findFirst({ where: { id, userId } });
    if (!m) throw new NotFoundException('Membership not found');
    return this.prisma.membership.update({ where: { id }, data: { ...(dto.renewalAt !== undefined && { renewalAt: date(dto.renewalAt) }), ...(dto.expiresAt !== undefined && { expiresAt: date(dto.expiresAt) }), ...(dto.renewalCostCents !== undefined && { renewalCostCents: dto.renewalCostCents }), ...(dto.autoRenew !== undefined && { autoRenew: dto.autoRenew }), ...(dto.annualValueCents !== undefined && { annualValueCents: dto.annualValueCents }), ...(dto.linkedWalletCardId !== undefined && { linkedWalletCardId: dto.linkedWalletCardId }) }, select: { id: true, expiresAt: true, autoRenew: true } });
  }

  async deleteMembership(userId: string, id: string) {
    const r = await this.prisma.membership.deleteMany({ where: { id, userId } });
    if (!r.count) throw new NotFoundException('Membership not found');
  }

  /** The member number, decrypted for the owner only. */
  async revealMemberNumber(userId: string, id: string) {
    const m = await this.prisma.membership.findFirst({ where: { id, userId }, select: { memberNumberEnc: true } });
    if (!m) throw new NotFoundException('Membership not found');
    return { memberNumber: m.memberNumberEnc ? decryptSecret(m.memberNumberEnc) : null };
  }

  // ───────────── valuation, forecast, household ─────────────

  async valuation(userId: string, credits: CreditInfo[] = [], now = new Date()) {
    const [accts, certRows, statusList, memberList, cashback] = await Promise.all([this.accounts(userId, now), this.certRows(userId), this.statuses(userId, now), this.memberships(userId, [], now), this.cashbackAccounts(userId)]);
    const valued: ValuedAccount[] = accts.filter((a) => a.active).map((a) => ({ id: a.id, member: a.member, memberId: a.profileId, program: a.programName, unit: a.unit, balance: a.balance, pending: a.pendingBalance, centsPerPoint: a.centsPerPoint, prediction: a.prediction, expiredPoints: a.expiredPoints, redeemedPoints: a.redeemedPoints }));
    const certs: ValuedCert[] = certRows.map((c) => this.certDomain(c));
    const statuses: ValuedStatus[] = statusList.filter((s) => s.current).map((s) => ({ id: s.id, program: s.program, level: s.level, member: s.member, memberId: s.memberId, periodStart: s.periodStart, expiresAt: s.expiresAt, metric: s.metric, progress: s.progress, required: s.required, maintained: s.maintained, valueCents: s.valueCents, view: s.view }));
    const memberships = memberList.map((m) => ({ id: m.id, kind: m.kind, name: m.name, member: m.member, memberId: m.memberId, expiresAt: m.expiresAt, renewalAt: m.renewalAt, renewalCostCents: m.renewalCostCents, autoRenew: m.autoRenew, annualValueCents: m.annualValueCents })) as ValuedMembership[];
    return valueAssets({ now, accounts: valued, certificates: certs, statuses, memberships, unusedCreditsCents: credits.reduce((s, c) => s + c.remainingCents, 0), cashback: cashback.map((c) => ({ memberId: c.memberId, member: c.member, balanceCents: c.balanceCents, pendingCents: c.pendingCents })) });
  }

  async forecast(userId: string, credits: CreditInfo[] = [], now = new Date()) {
    const [accts, certs, statusList, memberList] = await Promise.all([this.accounts(userId, now), this.certificates(userId, undefined, now), this.statuses(userId, now), this.memberships(userId, [], now)]);
    const items: ForecastItem[] = [];
    for (const a of accts) {
      const p: ExpiryPrediction = a.prediction;
      if (p.tranches.length)
        for (const t of p.tranches) items.push({ type: 'POINTS', label: `${a.programName} ${a.unit}`, member: a.member, date: t.date, valueCents: Math.round(t.points * a.centsPerPoint), detail: `${t.points.toLocaleString('en-US')} ${a.unit}` });
      else if (p.expiresAt && p.atRiskPoints > 0) items.push({ type: 'POINTS', label: `${a.programName} ${a.unit}`, member: a.member, date: p.expiresAt, valueCents: Math.round(p.atRiskPoints * a.centsPerPoint), detail: `${p.atRiskPoints.toLocaleString('en-US')} ${a.unit}, ${p.confidence}% confidence` });
    }
    for (const c of certs) if (c.expiresAt && isLive(c.view)) items.push({ type: c.category, label: c.name, member: c.member, date: c.expiresAt, valueCents: certValueCents(c) });
    for (const s of statusList) if (s.current && s.expiresAt && !s.maintained) items.push({ type: 'STATUS', label: `${s.program} ${s.level}`, member: s.member, date: s.expiresAt, valueCents: s.valueCents, detail: s.view.headline });
    for (const m of memberList) {
      const when = m.expiresAt ?? m.renewalAt;
      if (when) items.push({ type: 'MEMBERSHIP', label: m.name, member: m.member, date: when, valueCents: m.annualValueCents });
    }
    for (const c of credits) if (c.expiresAt && c.remainingCents > 0) items.push({ type: 'CREDIT', label: `${c.card}: ${c.benefit}`, member: c.member ?? '', date: c.expiresAt, valueCents: c.remainingCents });
    return buildForecast(items, now);
  }

  /** Points, certificates, travel credits, status and cash back by how soon they expire (30 / 60 / 90 / 180 days). */
  async expirationDashboard(userId: string, now = new Date()) {
    const [accounts, certificates, statuses, cashback] = await Promise.all([this.accounts(userId, now), this.certificates(userId, undefined, now), this.statuses(userId, now), this.cashbackAccounts(userId)]);
    return buildExpiryDashboard({ accounts, certificates, statuses, cashback: cashback.map((c) => ({ ...c, site: c.site })) }, now);
  }

  /** The household's rewards in one place: bank points, airline and hotel points by program, certificates and cash back. */
  async summary(userId: string, now = new Date()) {
    const [accounts, certificates, cashback] = await Promise.all([this.accounts(userId, now), this.certificates(userId, undefined, now), this.cashbackAccounts(userId)]);
    return buildLoyaltySummary(
      accounts.filter((a) => a.active).map((a) => ({ program: a.programName, code: a.programCode, kind: a.kind, isBank: a.isBankCurrency, member: a.member, balance: a.balance, unit: a.unit, valueCents: a.valueCents })),
      this.liveCertWorths(certificates),
      cashback.map((c) => ({ site: c.site, member: c.member, balanceCents: c.balanceCents, pendingCents: c.pendingCents })),
    );
  }

  /** Pay for a trip with what the household holds: certificates, hotel points, miles or a transfer, credits, cash back. */
  async redemptionPlan(userId: string, dto: RedemptionPlanDto, now = new Date()) {
    const [accounts, certificates, cashback, cat] = await Promise.all([this.accounts(userId, now), this.certificates(userId, undefined, now), this.cashbackAccounts(userId), this.travelCatalog()]);
    const cur = new Map(cat.currencies.map((c) => [c.id, c]));
    const prog = new Map(cat.programs.map((p) => [p.id, p]));
    return planRedemption(
      { destination: dto.destination, nights: dto.nights ?? 5, travelers: dto.travelers ?? 2, cashRateCents: dto.cashRateCents, cabin: dto.cabin, include: dto.include, hotelPrefs: dto.hotelPrefs, airlinePrefs: dto.airlinePrefs },
      {
        accounts: accounts.filter((a) => a.active && a.balance > 0).map((a) => ({ id: a.id, member: a.member, program: a.programName, code: a.programCode, kind: a.kind, isBank: a.isBankCurrency, balance: a.balance, centsPerPoint: a.centsPerPoint, daysLeft: a.prediction.daysLeft ?? null })),
        certificates: certificates.filter((c) => isLive(c.view)).map((c) => ({ id: c.id, member: c.member, name: c.name, program: c.program, category: c.category, daysLeft: c.view.daysLeft, valueCents: certValueCents(c), quantity: c.quantity })),
        transfers: cat.partners
          .map((p) => ({ c: cur.get(p.currencyId), g: prog.get(p.programId), p }))
          .filter((x) => x.c && x.g)
          .map(({ c, g, p }) => ({ currencyCode: c!.code, currencyName: c!.name, programCode: g!.code, programName: g!.name, programKind: g!.kind, ratioFrom: p.ratioFrom, ratioTo: p.ratioTo, bonusPercent: bonusActive(p, now) ? p.bonusPercent : null })),
        cashback: cashback.map((c) => ({ site: c.site, member: c.member, balanceCents: c.balanceCents })),
      },
    );
  }

  /** Everything the tracker workbook holds, in its own column order. */
  async trackerData(userId: string, now = new Date()): Promise<TrackerData> {
    const [accounts, certificates, statuses, cashback, members, memberships, trips] = await Promise.all([
      this.accounts(userId, now),
      this.certificates(userId, undefined, now),
      this.statuses(userId, now),
      this.cashbackAccounts(userId),
      this.prisma.profile.findMany({ where: { userId }, select: { nickname: true, relationship: true, isPrimary: true }, orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }] }),
      this.prisma.membership.findMany({ where: { userId }, select: { name: true, expiresAt: true, memberLast4: true, notes: true, profile: { select: { nickname: true } } }, orderBy: [{ createdAt: 'asc' }] }),
      this.prisma.itinerary.findMany({ where: { userId }, include: { profile: { select: { nickname: true } } }, orderBy: { startAt: 'asc' }, take: 2000 }),
    ]);
    // Owner on Certificates, Credits, Elite Status and Cashback: the role ("Me", "Spouse") when only one member has
    // it, else the name ("Jo" of three children). Household Member on Loyalty_Programs: always the role.
    const roleOf = (r: string) => RELATIONSHIP_LABELS.find(([k]) => k === r)?.[1] ?? 'Other';
    const role = new Map(members.map((m) => [m.nickname, m.isPrimary ? 'Me' : roleOf(m.relationship)]));
    const label = new Map(members.map((m) => [m.nickname, m.isPrimary ? 'Me' : members.filter((x) => !x.isPrimary && x.relationship === m.relationship).length === 1 && m.relationship !== 'OTHER' ? roleOf(m.relationship) : m.nickname]));
    const who = (nickname: string) => label.get(nickname) ?? nickname;
    const cap = (s: string) => s.charAt(0) + s.slice(1).toLowerCase();
    const isCredit = (c: { category: string }) => c.category === 'TRAVEL_CREDIT';
    return {
      owners: members.map((m) => ({ name: m.nickname, label: who(m.nickname), role: role.get(m.nickname) as string })),
      programs: [
        ...accounts.map((a) => ({ type: programTypeLabel(a.kind, a.isBankCurrency), program: a.programName, owner: a.member, member: role.get(a.member) ?? who(a.member), accountLast4: a.accountLast4, tier: a.statusLevel, balance: a.balance, centsPerPoint: a.centsPerPoint, lastUpdated: a.balanceObservedAt ?? a.refreshedAt, expiresAt: a.expiresAt ?? a.prediction.expiresAt, statusExpiresAt: a.statusDeadline, active: a.active, lastActivityAt: a.lastActivityAt, notes: a.notes, ...accountRuleOut(a.policy), archived: a.archived, doNotExpire: a.doNotExpire, updating: a.dontUpdate ? "Don't update" : a.backgroundUpdating ? 'Background' : 'Manual only', goalPoints: a.goalPoints })),
        // memberships (Global Entry, a passport…) are Loyalty_Programs rows of type Membership, with no points
        ...memberships.map((m) => ({ type: 'Membership', program: m.name, owner: m.profile.nickname, member: role.get(m.profile.nickname) ?? who(m.profile.nickname), accountLast4: m.memberLast4, tier: null, balance: null, centsPerPoint: null, lastUpdated: null, expiresAt: m.expiresAt, statusExpiresAt: null, active: true, lastActivityAt: null, notes: m.notes })),
      ],
      certificates: certificates.filter((c) => !isCredit(c)).map((c) => ({ owner: who(c.member), program: c.program ?? '', type: c.name, quantity: c.quantity, issuedAt: c.issuedAt, expiresAt: c.expiresAt, valueCents: certValueCents(c), restrictions: c.restrictions, status: cap(c.view.effectiveStatus === 'CANCELLED' ? 'USED' : c.view.effectiveStatus), notes: c.usageNote })),
      credits: certificates.filter(isCredit).map((c) => {
        const t = creditTermsOf(c.restrictions);
        return { owner: who(c.member), program: c.program ?? '', type: c.name, balanceCents: c.valueCents ?? null, expiresAt: c.expiresAt, status: cap(c.view.effectiveStatus === 'CANCELLED' ? 'USED' : c.view.effectiveStatus), source: c.subtype, annualCents: c.potentialValueCents || null, resets: t.resets, lastUpdated: null, notes: t.notes };
      }),
      statuses: statuses.filter((s) => s.current).map((s) => ({ owner: who(s.member), program: s.program, level: s.level, earnedAt: s.earnedAt, expiresAt: s.expiresAt, lifetime: s.lifetime, progress: s.required > 0 ? `${s.progress}/${s.required}${s.metric ? ` ${s.metric}` : ''}` : null, valueCents: s.valueCents, benefits: s.benefits })),
      cashback: cashback.map((c) => ({ owner: who(c.member), merchant: c.site, balanceCents: c.balanceCents, pendingCents: c.pendingCents, lifetimeCents: c.lifetimeCents, expiresAt: c.expiresAt })),
      // a trip for the whole household is the primary member's on the sheet (the import reads "Me" back as them)
      trips: trips.map((t) => ({ owner: t.profile ? who(t.profile.nickname) : 'Me', kind: cap(t.kind), provider: t.provider, title: t.title, startAt: t.startAt, endAt: t.endAt, origin: t.origin, destination: t.destination, confirmationLast4: t.confirmationLast4, pointsUsed: t.pointsUsed, cashCents: t.cashCents, notes: t.notes })),
    };
  }

  /** Everything at a glance. */
  async dashboard(userId: string, credits: CreditInfo[] = [], now = new Date()) {
    const [valuation, exp, certOps, statuses, members, fc] = await Promise.all([this.valuation(userId, credits, now), this.expirations(userId, now), this.certificateIntelligence(userId, [], now), this.statuses(userId, now), this.memberships(userId, credits, now), this.forecast(userId, credits, now)]);
    return {
      valuation,
      atRiskPoints: exp.atRiskPoints,
      expiringAccounts: exp.items.filter((i) => i.message && i.prediction.daysLeft != null && i.prediction.daysLeft <= 365).slice(0, 5),
      certificates: certOps.slice(0, 5),
      statuses: statuses.filter((s) => s.current && s.view.risk !== 'NONE').slice(0, 5),
      memberships: members.filter((m) => m.view.state === 'EXPIRING' || m.view.state === 'EXPIRED').slice(0, 5),
      nextThirtyDays: fc.buckets[0],
      overdue: fc.overdue,
    };
  }

  /** Per member and combined: assets, expirations and the best use of each bank balance. */
  async household(userId: string, credits: CreditInfo[] = [], now = new Date()) {
    const [valuation, accts, cat] = await Promise.all([this.valuation(userId, credits, now), this.accounts(userId, now), this.travelCatalog()]);
    const byCode = new Map(cat.currencies.map((c) => [c.code, c]));
    const transfers = accts
      .filter((a) => a.isCurrency && a.balance > 0 && a.programCode && byCode.has(a.programCode))
      .map((a) => {
        const best = transferOptions(byCode.get(a.programCode!)!, cat.partners, cat.programs, now)[0];
        return best ? { member: a.member, currency: a.programName, points: a.balance, program: best.program.name, bonusPercent: best.bonusPercent, centsPerPoint: best.centsPerPoint, upliftVsCash: best.upliftVsCash } : null;
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    const expiring = accts.filter((a) => a.prediction.daysLeft != null && a.prediction.daysLeft <= 365 && a.prediction.atRiskPoints > 0).map((a) => ({ member: a.member, program: a.programName, atRiskPoints: a.prediction.atRiskPoints, daysLeft: a.prediction.daysLeft, level: a.prediction.level }));
    return { combined: { currentCents: valuation.currentCents, potentialCents: valuation.potentialCents, atRiskCents: valuation.atRiskCents, annualNetCents: valuation.annualNetCents, totalPoints: valuation.totalPoints }, members: valuation.members, expiring, transfers };
  }

  // ───────────── transfer partners and bonuses ─────────────

  private async travelCatalog() {
    const [cur, prog, part] = await Promise.all([this.prisma.rewardCurrency.findMany(), this.prisma.loyaltyProgram.findMany({ where: { isActive: true } }), this.prisma.transferPartner.findMany()]);
    const currencies: Currency[] = cur.map((c) => ({ id: c.id, code: c.code, name: c.name, centsPerPoint: Number(c.centsPerPoint), isCash: c.isCash, householdPooling: c.householdPooling, transferIncrement: c.transferIncrement }));
    const programs: Program[] = prog.map((p) => ({ id: p.id, code: p.code, name: p.name, kind: p.kind, centsPerPoint: Number(p.centsPerPoint), householdPooling: p.householdPooling }));
    const partners: Partner[] = part.map((p) => ({ currencyId: p.currencyId, programId: p.programId, ratioFrom: p.ratioFrom, ratioTo: p.ratioTo, transferDays: p.transferDays, bonusPercent: p.bonusPercent, bonusEndsAt: p.bonusEndsAt }));
    return { currencies, programs, partners };
  }

  /** Every transfer route with its ratio, current bonus, history statistics and a transfer / wait recommendation. */
  async transferRoutes(now = new Date()) {
    const [cat, records] = await Promise.all([this.travelCatalog(), this.prisma.transferBonusRecord.findMany({ orderBy: { startsAt: 'asc' } })]);
    const cur = new Map(cat.currencies.map((c) => [c.id, c]));
    const prog = new Map(cat.programs.map((p) => [p.id, p]));
    const rec = new Map<string, typeof records>();
    for (const r of records) rec.set(`${r.currencyId}|${r.programId}`, [...(rec.get(`${r.currencyId}|${r.programId}`) ?? []), r]);
    return cat.partners
      .map((p) => {
        const c = cur.get(p.currencyId)!;
        const g = prog.get(p.programId)!;
        const history = rec.get(`${p.currencyId}|${p.programId}`) ?? [];
        const stats: BonusStats = bonusStats(history);
        const active = bonusActive(p, now) ? p.bonusPercent : null;
        return { currency: c.code, currencyName: c.name, program: g.code, programName: g.name, ratio: `${p.ratioFrom}:${p.ratioTo}`, transferDays: p.transferDays, activeBonusPercent: active, bonusEndsAt: active ? p.bonusEndsAt : null, effectiveCentsPerPoint: Math.round((p.ratioTo / p.ratioFrom) * (1 + (active ?? 0) / 100) * g.centsPerPoint * 1000) / 1000, stats, advice: bonusAdvice(active, stats, now), history: history.slice(-12).reverse() };
      })
      .sort((a, b) => (b.activeBonusPercent ?? 0) - (a.activeBonusPercent ?? 0) || a.currencyName.localeCompare(b.currencyName) || a.programName.localeCompare(b.programName));
  }

  /** Logs the bonuses that are active right now as history (idempotent per route and start date). */
  async recordActiveBonuses(now = new Date()): Promise<number> {
    const active = await this.prisma.transferPartner.findMany({ where: { bonusPercent: { gt: 0 }, OR: [{ bonusEndsAt: null }, { bonusEndsAt: { gt: now } }] } });
    let n = 0;
    for (const p of active) {
      // the start is the day first seen unless a record for this bonus is already open
      const open = await this.prisma.transferBonusRecord.findFirst({ where: { currencyId: p.currencyId, programId: p.programId, bonusPercent: p.bonusPercent, OR: [{ endsAt: null }, { endsAt: { gt: now } }] } });
      if (open) {
        if (p.bonusEndsAt && (!open.endsAt || open.endsAt.getTime() !== p.bonusEndsAt.getTime())) await this.prisma.transferBonusRecord.update({ where: { id: open.id }, data: { endsAt: p.bonusEndsAt } });
        continue;
      }
      const startsAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
      await this.prisma.transferBonusRecord.upsert({ where: { currencyId_programId_startsAt: { currencyId: p.currencyId, programId: p.programId, startsAt } }, update: {}, create: { currencyId: p.currencyId, programId: p.programId, bonusPercent: p.bonusPercent, startsAt, endsAt: p.bonusEndsAt, source: 'observed by PointWise' } });
      n++;
    }
    return n;
  }

  async addBonusRecord(dto: BonusRecordDto) {
    const [c, p] = await Promise.all([this.prisma.rewardCurrency.findUnique({ where: { code: dto.currency.toUpperCase() } }), this.prisma.loyaltyProgram.findUnique({ where: { code: dto.program.toUpperCase() } })]);
    if (!c || !p) throw new BadRequestException('Unknown currency or program');
    const startsAt = new Date(dto.startsAt);
    return this.prisma.transferBonusRecord.upsert({ where: { currencyId_programId_startsAt: { currencyId: c.id, programId: p.id, startsAt } }, update: { bonusPercent: dto.bonusPercent, endsAt: date(dto.endsAt), source: dto.source ?? 'admin' }, create: { currencyId: c.id, programId: p.id, bonusPercent: dto.bonusPercent, startsAt, endsAt: date(dto.endsAt), source: dto.source ?? 'admin' } });
  }

  // ───────────── award trips ─────────────

  private async balancesFor(userId: string, accts: Array<ReturnType<LoyaltyService['view']>>, cat: Awaited<ReturnType<LoyaltyService['travelCatalog']>>): Promise<Balance[]> {
    const progByCode = new Map(cat.programs.map((p) => [p.code, p]));
    const curByCode = new Map(cat.currencies.map((c) => [c.code, c]));
    const out: Balance[] = [];
    const seen = new Set<string>();
    for (const a of accts) {
      if (!a.programCode || a.balance <= 0) continue;
      const cur = a.isBankCurrency ? curByCode.get(a.programCode) : undefined;
      const pr = !a.isBankCurrency ? progByCode.get(a.programCode) : undefined;
      if (!cur && !pr) continue;
      out.push({ profileId: a.profileId, member: a.member, currencyId: cur?.id ?? null, programId: pr?.id ?? null, points: a.balance });
      seen.add(`${a.profileId}|${cur?.id ?? ''}|${pr?.id ?? ''}`);
    }
    // balances entered on the earlier Travel page still count when no account covers them
    const legacy = await this.prisma.loyaltyBalance.findMany({ where: { userId }, include: { profile: { select: { nickname: true } } } });
    for (const b of legacy) if (!seen.has(`${b.profileId}|${b.currencyId ?? ''}|${b.programId ?? ''}`)) out.push({ profileId: b.profileId, member: b.profile.nickname, currencyId: b.currencyId, programId: b.programId, points: b.points });
    return out;
  }

  async evaluateTrip(userId: string, dto: AwardTripDto, now = new Date()) {
    const from = new Date(dto.dateFrom);
    const to = new Date(dto.dateTo);
    if (to < from) throw new BadRequestException('dateTo must not be before dateFrom');
    const booker = dto.bookerProfileId ? (await this.profile(userId, dto.bookerProfileId)).id : undefined;
    const [accts, cat, certRows, records] = await Promise.all([this.accounts(userId, now), this.travelCatalog(), this.certRows(userId), this.prisma.transferBonusRecord.findMany()]);
    const balances = await this.balancesFor(userId, accts, cat);
    const region: Region = dto.region ?? 'LONG_HAUL';
    const estimated = dto.pointsNeeded == null;
    const pointsNeeded = dto.pointsNeeded ?? estimateAwardPoints(dto.cabin, region, dto.travelers ?? 1, true);
    const trip: TripInput = { destination: dto.destination, departs: from, returns: to, cabin: dto.cabin, airlinePrefs: dto.airlinePrefs ?? [], hotelPrefs: dto.hotelPrefs ?? [], now };

    // programs worth evaluating: airlines the household holds miles in or can transfer to, plus preferred ones
    const heldCurrencies = new Set(balances.filter((b) => b.currencyId).map((b) => b.currencyId!));
    const heldPrograms = new Set(balances.filter((b) => b.programId).map((b) => b.programId!));
    const reachable = new Set(cat.partners.filter((p) => heldCurrencies.has(p.currencyId)).map((p) => p.programId));
    const prefNorm = trip.airlinePrefs.map((p) => p.toLowerCase());
    const candidates = cat.programs.filter((p) => p.kind === 'AIRLINE' && (heldPrograms.has(p.id) || reachable.has(p.id) || prefNorm.some((x) => p.name.toLowerCase().includes(x) || p.code.toLowerCase().includes(x))));
    const accountsByProgram = new Map<string, number>();
    for (const a of accts) if (a.programCode && a.prediction.daysLeft != null && a.prediction.daysLeft <= 365) accountsByProgram.set(a.programCode, (accountsByProgram.get(a.programCode) ?? 0) + a.prediction.atRiskPoints);
    const histByRoute = new Map<string, typeof records>();
    for (const r of records) histByRoute.set(`${r.currencyId}|${r.programId}`, [...(histByRoute.get(`${r.currencyId}|${r.programId}`) ?? []), r]);
    const curById = new Map(cat.currencies.map((c) => [c.id, c]));
    const options: AwardOption[] = candidates.map((p) => {
      const plan = planAward({ programId: p.id, pointsNeeded, bookerProfileId: booker }, balances, cat.currencies, cat.partners, cat.programs, now);
      const transfers = plan.steps.filter((s) => s.kind === 'TRANSFER');
      let bonus: number | null = null;
      let advice = null;
      for (const s of transfers) {
        const c = cat.currencies.find((x) => x.code === s.from);
        const partner = c && cat.partners.find((x) => x.currencyId === c.id && x.programId === p.id);
        if (c && partner) {
          if (bonusActive(partner, now)) bonus = Math.max(bonus ?? 0, partner.bonusPercent);
          advice = advice ?? bonusAdvice(bonusActive(partner, now) ? partner.bonusPercent : null, bonusStats(histByRoute.get(`${c.id}|${p.id}`) ?? []), now);
        }
      }
      void curById;
      return { programCode: p.code, programName: p.name, kind: p.kind, pointsNeeded, covered: plan.covered, shortfall: plan.shortfall, costCents: plan.totalCostCents, maxTransferDays: plan.maxTransferDays, usesTransfer: transfers.length > 0, activeBonusPercent: bonus, bonusAdvice: advice, expiringPoints: accountsByProgram.get(p.code) ?? 0, summary: plan.summary };
    });
    const ranked = rankAwardOptions(options, trip);
    const certMatches = matchCertificates(certRows.map((c) => this.certDomain(c)), trip);
    const expiring = accts.filter((a) => a.prediction.level === 'HIGH' || a.prediction.level === 'EXPIRED').map((a) => ({ member: a.member, program: a.programName, atRiskPoints: a.prediction.atRiskPoints, daysLeft: a.prediction.daysLeft }));
    const result = {
      destination: dto.destination,
      region,
      cabin: dto.cabin,
      pointsNeeded,
      pointsEstimated: estimated,
      estimateNote: estimated ? 'No exact award price was given, so this uses a coarse planning estimate. Enter the price from the airline for a precise plan.' : null,
      options: ranked.slice(0, 6),
      certificates: certMatches,
      expiringAssets: expiring,
      hotelPrefs: trip.hotelPrefs,
      generatedAt: now,
    };
    let tripId: string | null = null;
    if (dto.save) {
      const row = await this.prisma.awardTrip.create({ data: { userId, destination: dto.destination, dateFrom: from, dateTo: to, cabin: dto.cabin, hotelPrefs: trip.hotelPrefs, airlinePrefs: trip.airlinePrefs, pointsNeeded, result: JSON.parse(JSON.stringify(result)) as Prisma.InputJsonValue } });
      tripId = row.id;
    }
    return { ...result, tripId };
  }

  async trips(userId: string) {
    return this.prisma.awardTrip.findMany({ where: { userId }, orderBy: { dateFrom: 'asc' }, take: 50 });
  }

  async deleteTrip(userId: string, id: string) {
    const r = await this.prisma.awardTrip.deleteMany({ where: { id, userId } });
    if (!r.count) throw new NotFoundException('Trip not found');
  }
}

export type { LoyaltyKind };
