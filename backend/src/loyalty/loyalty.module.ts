import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Injectable, Module, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { buildTrackerWorkbook, trackerCsv } from './loyalty-workbook';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { BenefitAuditModule, BenefitAuditService } from '../benefit-audit/benefit-audit.module';
import { AuthUser, CurrentUser, Roles } from '../common/decorators';
import { RolesGuard } from '../common/guards';
import { PrismaService } from '../common/prisma.service';
import { NotificationsModule, NotificationsService } from '../notifications/notifications.service';
import { alertText, alertThreshold } from '../domain/loyalty-expiration';
import { certState, isLive } from '../domain/loyalty-assets';
import { expiryPriority } from '../domain/loyalty-expiry-dashboard';
import { CatalogQuery, ConfirmChangesDto, CredentialDto, DashboardQuery, ProgramPolicyDto, RevealDto } from './loyalty.dto';
import { watchOutcome } from '../domain/sync-schedule';
import { LoyaltyCatalogService } from './loyalty-catalog.service';
import { LoyaltyCredentialsService } from './loyalty-credentials.service';
import { CertificateMintService } from './certificate-mint.service';
import { AccountEventDto, AwardTripDto, BonusRecordDto, CashbackBalanceDto, RedemptionPlanDto, CertificateDto, CertificateQuery, CreateAccountDto, MembershipDto, ProgramCreditDto, ProgramCreditQuery, ReconcileAccountDto, RedemptionCheckDto, StatusDto, UpdateAccountDto, UpdateCertificateDto, UpdateMembershipDto, UpdateProgramCreditDto, UpdateStatusDto } from './loyalty.dto';
import { CreditInfo, LoyaltyService } from './loyalty.service';
import { LoyaltyIngestModule } from './loyalty-ingest.service';

const day = (d: Date) => d.toISOString().slice(0, 10);
const usd = (c: number) => `$${Math.round(c / 100).toLocaleString('en-US')}`;

/** Unused card credits from the benefit tracker, with their period end. */
export async function creditsFor(benefits: BenefitAuditService, userId: string, now = new Date()): Promise<CreditInfo[]> {
  const roll = await benefits.rollupView(userId, 'account', now).catch(() => null);
  return (roll?.records ?? []).filter((r) => r.remainingCents > 0).map((r) => ({ benefit: r.benefitName, card: r.card, member: r.cardholder, remainingCents: r.remainingCents, expiresAt: r.periodEnd }));
}

@ApiTags('loyalty')
@ApiBearerAuth()
@Controller('loyalty')
export class LoyaltyController {
  constructor(
    private readonly svc: LoyaltyService,
    private readonly benefits: BenefitAuditService,
    private readonly catalogs: LoyaltyCatalogService,
    private readonly credentials: LoyaltyCredentialsService,
  ) {}

  @Get('programs') programs() {
    return this.svc.registry();
  }

  /** The "Add a program" dialog: search over names, other names and sites; one category; the popular grid. */
  @Get('catalog') catalog(@Query() q: CatalogQuery) {
    return this.catalogs.catalog(q.q ?? '', q.category, q.limit ?? 60);
  }

  /** The accounts dashboard: Active or Archived, everyone or one member. */
  @Get('dashboard/accounts') accountsDashboard(@CurrentUser() u: AuthUser, @Query() q: DashboardQuery) {
    return this.svc.accountsDashboard(u.sub, { archived: q.tab === 'archived', profileId: q.profileId ?? null });
  }
  /** OK on unconfirmed balance changes (Confirm all when no ids are given). */
  @Post('changes/confirm') @HttpCode(200) confirmChanges(@CurrentUser() u: AuthUser, @Body() dto: ConfirmChangesDto) {
    return this.svc.confirmChanges(u.sub, dto.ids);
  }

  // a stored program sign-in (ADR-036): never returned except by reveal, after the PointWise password
  @Get('accounts/:id/credential') credential(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.credentials.status(u.sub, id);
  }
  @Put('accounts/:id/credential') saveCredential(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CredentialDto) {
    return this.credentials.save(u.sub, id, dto);
  }
  @Delete('accounts/:id/credential') @HttpCode(204) removeCredential(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.credentials.remove(u.sub, id);
  }
  @Post('accounts/:id/credential/reveal') @HttpCode(200) revealCredential(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RevealDto) {
    return this.credentials.reveal(u.sub, id, dto.password);
  }
  @Get('accounts/:id/credential/audit') credentialAudit(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.credentials.auditLog(u.sub, id);
  }

  // accounts
  @Get('accounts') accounts(@CurrentUser() u: AuthUser) {
    return this.svc.accounts(u.sub);
  }
  @Post('accounts') createAccount(@CurrentUser() u: AuthUser, @Body() dto: CreateAccountDto) {
    return this.svc.createAccount(u.sub, dto);
  }
  @Patch('accounts/:id') updateAccount(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateAccountDto) {
    return this.svc.updateAccount(u.sub, id, dto);
  }
  @Delete('accounts/:id') @HttpCode(204) deleteAccount(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.deleteAccount(u.sub, id);
  }
  @Post('accounts/:id/events') addEvent(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AccountEventDto) {
    return this.svc.addEvent(u.sub, id, dto);
  }
  @Post('accounts/:id/reconcile') @HttpCode(200) reconcileAccount(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReconcileAccountDto) {
    return this.svc.reconcileAccount(u.sub, id, dto.mode);
  }
  /** The account's change log: balance events and every source's report. */
  @Get('accounts/:id/changes') changeLog(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.changeLog(u.sub, id);
  }
  @Get('accounts/:id/history') history(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Query('months') months?: string) {
    return this.svc.history(u.sub, id, months ? Number(months) || 12 : 12);
  }
  @Get('expirations') expirations(@CurrentUser() u: AuthUser) {
    return this.svc.expirations(u.sub);
  }

  // program credits: each program's credits, apart from its points
  @Get('program-credits') programCredits(@CurrentUser() u: AuthUser, @Query() q: ProgramCreditQuery) {
    return this.svc.programCredits(u.sub, q.memberId);
  }
  @Post('program-credits') createProgramCredit(@CurrentUser() u: AuthUser, @Body() dto: ProgramCreditDto) {
    return this.svc.createProgramCredit(u.sub, dto);
  }
  @Patch('program-credits/:id') updateProgramCredit(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateProgramCreditDto) {
    return this.svc.updateProgramCredit(u.sub, id, dto);
  }
  @Delete('program-credits/:id') @HttpCode(204) deleteProgramCredit(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.deleteProgramCredit(u.sub, id);
  }

  // certificates
  @Get('certificates') certificates(@CurrentUser() u: AuthUser, @Query() q: CertificateQuery) {
    return this.svc.certificates(u.sub, q.category);
  }
  @Post('certificates') createCert(@CurrentUser() u: AuthUser, @Body() dto: CertificateDto) {
    return this.svc.createCertificate(u.sub, dto);
  }
  @Get('certificates/summary') certSummary(@CurrentUser() u: AuthUser) {
    return this.svc.certificateSummary(u.sub);
  }
  @Get('certificates/opportunities') certOps(@CurrentUser() u: AuthUser) {
    return this.svc.certificateIntelligence(u.sub);
  }
  @Patch('certificates/:id') updateCert(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateCertificateDto) {
    return this.svc.updateCertificate(u.sub, id, dto);
  }
  @Delete('certificates/:id') @HttpCode(204) deleteCert(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.deleteCertificate(u.sub, id);
  }
  @Post('certificates/:id/check') @HttpCode(200) check(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RedemptionCheckDto) {
    return this.svc.checkRedemption(u.sub, id, dto.stays.map((s) => ({ ...s, checkIn: new Date(s.checkIn) })));
  }
  /** Same hotels as the opportunities list, so "what could I redeem where" can be asked of any list of stays. */
  @Post('certificates/opportunities') @HttpCode(200) certOpsFor(@CurrentUser() u: AuthUser, @Body() dto: RedemptionCheckDto) {
    return this.svc.certificateIntelligence(u.sub, dto.stays.map((s) => ({ ...s, checkIn: new Date(s.checkIn) })));
  }

  // elite status
  @Get('status') statuses(@CurrentUser() u: AuthUser) {
    return this.svc.statuses(u.sub);
  }
  @Post('status') createStatus(@CurrentUser() u: AuthUser, @Body() dto: StatusDto) {
    return this.svc.createStatus(u.sub, dto);
  }
  @Patch('status/:id') updateStatus(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateStatusDto) {
    return this.svc.updateStatus(u.sub, id, dto);
  }
  @Delete('status/:id') @HttpCode(204) deleteStatus(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.deleteStatus(u.sub, id);
  }

  // memberships
  @Get('memberships') async memberships(@CurrentUser() u: AuthUser) {
    return this.svc.memberships(u.sub, await creditsFor(this.benefits, u.sub));
  }
  @Post('memberships') createMembership(@CurrentUser() u: AuthUser, @Body() dto: MembershipDto) {
    return this.svc.createMembership(u.sub, dto);
  }
  @Patch('memberships/:id') updateMembership(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateMembershipDto) {
    return this.svc.updateMembership(u.sub, id, dto);
  }
  @Delete('memberships/:id') @HttpCode(204) deleteMembership(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.deleteMembership(u.sub, id);
  }
  @Get('memberships/:id/number') reveal(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.revealMemberNumber(u.sub, id);
  }

  // valuation, forecast, household, dashboard
  @Get('valuation') async valuation(@CurrentUser() u: AuthUser) {
    return this.svc.valuation(u.sub, await creditsFor(this.benefits, u.sub));
  }
  @Get('forecast') async forecast(@CurrentUser() u: AuthUser) {
    return this.svc.forecast(u.sub, await creditsFor(this.benefits, u.sub));
  }
  @Get('household') async household(@CurrentUser() u: AuthUser) {
    return this.svc.household(u.sub, await creditsFor(this.benefits, u.sub));
  }
  @Get('dashboard') async dashboard(@CurrentUser() u: AuthUser) {
    return this.svc.dashboard(u.sub, await creditsFor(this.benefits, u.sub));
  }
  @Post('redemption-plan') @HttpCode(200) redemptionPlan(@CurrentUser() u: AuthUser, @Body() dto: RedemptionPlanDto) {
    return this.svc.redemptionPlan(u.sub, dto);
  }
  @Get('summary') summary(@CurrentUser() u: AuthUser) {
    return this.svc.summary(u.sub);
  }
  @Get('expiration-dashboard') expirationDashboard(@CurrentUser() u: AuthUser) {
    return this.svc.expirationDashboard(u.sub);
  }

  // cash-back balances (reported by the member or imported; no site is logged into)
  @Get('cashback') cashback(@CurrentUser() u: AuthUser) {
    return this.svc.cashbackAccounts(u.sub);
  }
  @Put('cashback') setCashback(@CurrentUser() u: AuthUser, @Body() dto: CashbackBalanceDto) {
    return this.svc.setCashbackBalance(u.sub, dto);
  }

  // the Loyalty Membership Tracker workbook (account numbers as last 4 only)
  @Get('export.xlsx') async exportXlsx(@CurrentUser() u: AuthUser, @Res() res: Response) {
    const buf = await buildTrackerWorkbook(await this.svc.trackerData(u.sub));
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="PointWise Loyalty Membership Tracker.xlsx"');
    res.setHeader('Cache-Control', 'no-store');
    res.end(buf);
  }
  @Get('export.csv') async exportCsv(@CurrentUser() u: AuthUser, @Query('sheet') sheet: string, @Res() res: Response) {
    const which = (['programs', 'certificates', 'credits', 'status', 'cashback', 'trips'] as const).find((s) => s === (sheet ?? 'programs'));
    if (!which) throw new BadRequestException('sheet must be programs, certificates, credits, status, cashback or trips');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="pointwise-loyalty-${which}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    res.end(trackerCsv(await this.svc.trackerData(u.sub), which));
  }

  // transfers
  @Get('transfers') transfers() {
    return this.svc.transferRoutes();
  }

  // award trips
  @Post('award-trips') @HttpCode(200) evaluate(@CurrentUser() u: AuthUser, @Body() dto: AwardTripDto) {
    return this.svc.evaluateTrip(u.sub, dto);
  }
  @Get('award-trips') trips(@CurrentUser() u: AuthUser) {
    return this.svc.trips(u.sub);
  }
  @Delete('award-trips/:id') @HttpCode(204) deleteTrip(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.deleteTrip(u.sub, id);
  }
}

@ApiTags('admin')
@ApiBearerAuth()
@Roles('ADMIN')
@UseGuards(RolesGuard)
@Controller('admin/loyalty')
export class LoyaltyAdminController {
  constructor(
    private readonly svc: LoyaltyService,
    private readonly catalogs: LoyaltyCatalogService,
  ) {}

  /** Accounts typed in by hand whose name is now a catalog program: a dry run unless apply=true. */
  @Post('catalog/map-accounts') @HttpCode(200) mapAccounts(@Query('apply') apply?: string) {
    return this.catalogs.mapAccounts(apply === 'true');
  }

  /** Correct a program's expiry rule (the expiration rules engine), with where it comes from. */
  @Put('programs/:code/policy') setPolicy(@Param('code') code: string, @Body() dto: ProgramPolicyDto) {
    return this.svc.setProgramPolicy(code, dto);
  }

  /** Fetch AwardWallet's published point values now (otherwise weekly). */
  @Post('catalog/values') @HttpCode(200) refreshValues() {
    return this.catalogs.refreshValues().then((matched) => ({ matched }));
  }

  /** Record a transfer bonus seen in the wild, so history and averages improve. */
  @Put('bonus-records') record(@Body() dto: BonusRecordDto) {
    return this.svc.addBonusRecord(dto);
  }
}

/** Scheduled loyalty work. Idempotent: notifications are keyed by asset, expiry date and threshold. */
@Injectable()
export class LoyaltyJobsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly svc: LoyaltyService,
    private readonly catalogs: LoyaltyCatalogService,
  ) {}

  /**
   * Hourly: Balance Watch. A watch ends when the expected points have landed (notified) or after 30 days without them
   * (notified too). The watched account itself is refreshed every 4 hours by the refresh schedule (sync-schedule.ts).
   */
  async checkBalanceWatches(now: Date): Promise<number> {
    const rows = await this.prisma.loyaltyAccount.findMany({ where: { watchStartedAt: { not: null } }, select: { id: true, userId: true, profileId: true, balance: true, watchBaseline: true, watchExpectedPoints: true, watchStartedAt: true, watchSource: true, program: { select: { name: true } }, currency: { select: { name: true } }, customName: true }, take: 5000 });
    let n = 0;
    for (const a of rows) {
      const o = watchOutcome({ baseline: a.watchBaseline, expected: a.watchExpectedPoints, balance: a.balance, startedAt: a.watchStartedAt as Date, now });
      if (o.state === 'WAITING') continue;
      const name = a.program?.name ?? a.currency?.name ?? a.customName ?? 'Your account';
      const from = a.watchSource ? ` from ${a.watchSource}` : '';
      const [title, body] =
        o.state === 'ARRIVED'
          ? [`${name}: transfer arrived`, `${o.gained.toLocaleString('en-US')} points arrived${from}. Balance Watch is off again.`]
          : [`${name}: transfer not seen`, `The points you expected${from} have not shown up in 30 days. Check with the program; Balance Watch is off.`];
      await this.notifications.notify(a.userId, 'LOYALTY_WATCH', title, body, `/loyalty/accounts/${a.id}/edit`, `loy:watch:${a.id}:${(a.watchStartedAt as Date).toISOString()}`, { profileId: a.profileId });
      await this.prisma.loyaltyAccount.update({ where: { id: a.id }, data: { watchStartedAt: null, watchBaseline: null, watchSource: null, watchExpectedPoints: null, watchRequestedAt: null } });
      n++;
    }
    return n;
  }

  /** Weekly: AwardWallet's published point values (free feed, attribution shown wherever the values appear). */
  refreshPointValues(now: Date): Promise<number> {
    return this.catalogs.refreshValues(now);
  }

  /** Alerts at 365 / 180 / 90 / 60 / 30 / 14 / 7 / 1 days for points, certificates, memberships and status. Returns alerts created. */
  async scanExpirations(now: Date): Promise<number> {
    await this.svc.recordActiveBonuses(now);
    await this.prisma.loyaltyCertificate.updateMany({ where: { status: { in: ['AVAILABLE', 'RESERVED'] }, expiresAt: { lt: now } }, data: { status: 'EXPIRED' } });
    const users = await this.prisma.user.findMany({
      where: { OR: [{ loyaltyAccounts: { some: {} } }, { loyaltyCertificates: { some: {} } }, { memberships: { some: {} } }, { eliteStatuses: { some: {} } }, { cashbackAccounts: { some: { expiresAt: { not: null } } } }] },
      select: { id: true, notificationPrefs: { select: { loyaltyExpiring: true } } },
      take: 2000,
    });
    let n = 0;
    for (const u of users) {
      if (u.notificationPrefs?.loyaltyExpiring === false) continue;
      const profileOf = async (e: 'acct' | 'cert' | 'mem' | 'status' | 'cash', id: string): Promise<string | null> => {
        if (e === 'cash') return id;
        const where = { where: { id }, select: { profileId: true } };
        const r = e === 'acct' ? await this.prisma.loyaltyAccount.findUnique(where) : e === 'cert' ? await this.prisma.loyaltyCertificate.findUnique(where) : e === 'mem' ? await this.prisma.membership.findUnique(where) : await this.prisma.eliteStatus.findUnique(where);
        return r?.profileId ?? null;
      };
      const send = async (key: string, title: string, body: string, whose: ['acct' | 'cert' | 'mem' | 'status' | 'cash', string]) => {
        const before = await this.prisma.notification.count({ where: { userId: u.id, dedupeKey: key } });
        // the member whose points, certificate, membership or status it is also hears about it, on their own sign-in
        await this.notifications.notify(u.id, 'LOYALTY_EXPIRING', title, body, '/loyalty', key, { profileId: await profileOf(...whose) });
        if (!before) n++;
      };
      // each alert says what is at stake and how urgent it is (domain/loyalty-expiry-dashboard expiryPriority)
      const stake = (days: number, cents: number) => {
        const pr = expiryPriority(days, cents);
        return ` Value at stake ${usd(cents)}; priority ${pr.level.toLowerCase()} (${pr.score}/100).`;
      };
      for (const a of await this.svc.accounts(u.id, now)) {
        const p = a.prediction;
        const t = alertThreshold(p.daysLeft);
        if (!a.active || !t || !p.expiresAt || p.atRiskPoints <= 0) continue;
        await send(`loy:acct:${a.id}:${day(p.expiresAt)}:${t}`, `${a.programName}: ${a.unit} at risk`, `${alertText(a.programName, a.unit, p)} Confidence ${p.confidence}% (${p.source}).${stake(p.daysLeft ?? 0, Math.round(p.atRiskPoints * a.centsPerPoint))}`, ['acct', a.id]);
      }
      for (const c of await this.svc.certificates(u.id, undefined, now)) {
        const v = c.view;
        const t = alertThreshold(v.daysLeft);
        if (!isLive(v) || !t || !c.expiresAt) continue;
        const cents = (c.valueCents ?? c.potentialValueCents) * Math.max(1, c.quantity);
        await send(`loy:cert:${c.id}:${t}`, `${c.name} expires in ${v.daysLeft} day(s)`, `${c.name} (${c.member}) expires ${day(c.expiresAt)}.${cents ? stake(v.daysLeft ?? 0, cents) : ''}`, ['cert', c.id]);
      }
      for (const m of await this.svc.memberships(u.id, [], now)) {
        const when = m.expiresAt ?? m.renewalAt;
        const t = alertThreshold(m.view.daysLeft);
        if (!when || !t) continue;
        await send(`loy:mem:${m.id}:${day(when)}:${t}`, `${m.name} expires in ${m.view.daysLeft} day(s)`, m.view.headline, ['mem', m.id]);
      }
      for (const s of await this.svc.statuses(u.id, now)) {
        const t = alertThreshold(s.view.daysLeft);
        if (!s.current || s.maintained || !t || !s.expiresAt || s.view.risk === 'LOW' || s.view.risk === 'NONE') continue;
        await send(`loy:status:${s.id}:${t}`, `${s.program} ${s.level} status at risk`, `${s.view.headline}. ${s.view.actions[0] ?? ''}`.trim(), ['status', s.id]);
      }
      for (const c of await this.svc.cashbackAccounts(u.id)) {
        if (!c.expiresAt || c.balanceCents <= 0) continue;
        const days = Math.ceil((c.expiresAt.getTime() - now.getTime()) / 86_400_000);
        const t = alertThreshold(days);
        if (!t) continue;
        await send(`loy:cash:${c.id}:${day(c.expiresAt)}:${t}`, `${c.site} cash back expires in ${days} day(s)`, `${c.member}'s ${usd(c.balanceCents)} at ${c.site} expires ${day(c.expiresAt)}. Request the payout.${stake(days, c.balanceCents)}`, ['cash', c.memberId]);
      }
    }
    return n;
  }

  /** Once a month, write a snapshot of every balance so history charts have a point even in quiet months. */
  async snapshotBalances(now: Date): Promise<number> {
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const rows = await this.prisma.loyaltyAccount.findMany({ where: { balance: { gt: 0 }, events: { none: { kind: 'SNAPSHOT', occurredAt: { gte: monthStart } } } }, select: { id: true, userId: true, balance: true }, take: 10_000 });
    if (!rows.length) return 0;
    await this.prisma.loyaltyEvent.createMany({ data: rows.map((r) => ({ userId: r.userId, accountId: r.id, kind: 'SNAPSHOT' as const, points: 0, balanceAfter: r.balance, occurredAt: now, note: 'Monthly snapshot' })) });
    return rows.length;
  }
}

export { certState };

/** Providers only (no controllers): shared by the API, the worker and the AI tools. */
@Module({ imports: [NotificationsModule, LoyaltyIngestModule], providers: [LoyaltyService, LoyaltyJobsService, LoyaltyCatalogService, LoyaltyCredentialsService, CertificateMintService], exports: [LoyaltyService, LoyaltyJobsService, LoyaltyCatalogService, LoyaltyCredentialsService, CertificateMintService, LoyaltyIngestModule] })
export class LoyaltyCoreModule {}

@Module({ imports: [LoyaltyCoreModule, BenefitAuditModule], controllers: [LoyaltyController, LoyaltyAdminController] })
export class LoyaltyModule {}
