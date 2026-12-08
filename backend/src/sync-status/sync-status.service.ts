/**
 * The unified sync status (docs/sync-orchestrator.md). One SyncTarget row per thing that can go stale, rebuilt from each
 * channel's own records — loyalty observations and the refresh engine, benefit usages, offer accounts, the capture
 * status (bank connection, alert e-mails, statements) and the LoyaltySync / BenefitSync links — so no channel has to
 * report here and nothing can drift. The orchestrator job adds dispatch: it nudges what a channel the member set up can
 * refresh unattended (a mailbox sync, a sync-service hint, a bank sync) and turns the rest into an action for the member.
 * PointWise itself never signs in anywhere.
 */
import { BadRequestException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { PrismaService } from '../common/prisma.service';
import { CaptureService } from '../capture/capture.service';
import { LoyaltyAutomationService } from '../loyalty/loyalty-automation.service';
import { MailboxService } from '../mailbox/mailbox.service';
import { ConnectionsService } from '../portfolio/connections';
import { LoyaltySyncService } from '../loyaltysync/loyaltysync.service';
import { BenefitSyncService } from '../benefitsync/benefitsync.service';
import { programByCode } from '../domain/loyalty-email';
import { catalogByCode } from '../domain/program-catalog';
import { issuerForName } from '../domain/issuer-catalog';
import {
  AUTOMATIC,
  creditsTarget,
  LinkFacts,
  loyaltyTarget,
  liveSourceOf,
  LoyaltyFacts,
  RefreshPlan,
  refreshPlan,
  mergeDispatch,
  offersTarget,
  statementTarget,
  STATUS_ORDER,
  TargetKind,
  TargetState,
  TargetStatus,
} from '../domain/sync-target';

export interface Scope {
  ownerId: string;
  /** a member's own sign-in sees only their own targets */
  profileId: string | null;
}

interface Derived extends TargetState {
  kind: TargetKind;
  key: string;
  label: string;
  /** catalog program or issuer code */
  code: string | null;
  profileId: string | null;
  /** what the orchestrator would call to refresh it unattended */
  dispatch?: { kind: 'LOYALTY_LINK' | 'BENEFIT_LINK'; linkId: string; fields: string[] } | { kind: 'MAILBOX' } | { kind: 'BANK'; connectionId: string };
  /** loyalty accounts: every way the member's own Refresh may update it (the account's sources) */
  plan?: RefreshPlan;
  accountId?: string;
}

export interface RetryAccountResult {
  /** something ran on the server (PointWise Sync was asked, or the mailbox was read) */
  dispatched: boolean;
  status: string | null;
  channel: string | null;
  action: { kind: string; text: string | null; url: string | null } | null;
  /** one line per source that ran or applies, in order */
  results: Array<{ source: 'SYNC_SERVICE' | 'MAILBOX' | 'EXTENSION'; outcome: 'RUNNING' | 'UPDATED' | 'CONFIRMED' | 'CONFIRM' | 'NONE' | 'FAILED' | 'OPEN' | 'NEEDS_YOU'; message: string; delta?: number; url?: string | null }>;
  /** the browser is the live source: where to open it */
  extension: { url: string | null; program: string; autoLogin: boolean; storedSignIn: boolean } | null;
  /** no live source and e-mails off: the page offers to type the balance */
  manualOnly: boolean;
  message: string;
}

const day = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** a program's site from its catalog domains, as an https address */
const siteOf = (domains: string[]) => (domains[0] ? `https://${domains[0].replace(/^https?:\/\//, '')}` : null);

const CREDIT_SOURCES = ['EXTENSION', 'BENEFITSYNC', 'MANUAL', 'AUTO_CREDIT'] as const;
const enabled = () => process.env.SYNC_ORCHESTRATOR_ENABLED !== 'false';
const maxPerRun = () => Math.max(1, Number(process.env.SYNC_ORCHESTRATOR_MAX_PER_RUN ?? 50) || 50);

@Injectable()
export class SyncStatusService {
  private readonly logger = new Logger(SyncStatusService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly loyalty: LoyaltyAutomationService,
    private readonly capture: CaptureService,
    @Optional() private readonly mailboxes?: MailboxService,
    @Optional() private readonly connections?: ConnectionsService,
    @Optional() private readonly loyaltySync?: LoyaltySyncService,
    @Optional() private readonly benefitSync?: BenefitSyncService,
  ) {}

  /** Every target of a household, derived from the channels' records (household-wide; scoping happens on read). */
  async derive(ownerId: string, now: Date): Promise<Derived[]> {
    const [members, accounts, refresh, conflicts, lsLinks, bsLinks, mailboxes, cards, offerAccounts, capture] = await Promise.all([
      this.prisma.profile.findMany({ where: { userId: ownerId }, select: { id: true, nickname: true, isPrimary: true }, orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }] }),
      // archived accounts and accounts set to Don't update are never refreshed (the account edit form)
      this.prisma.loyaltyAccount.findMany({ where: { userId: ownerId, archived: false, dontUpdate: false }, select: { id: true, profileId: true, credentialMode: true, emailUpdates: true, autoLogin: true, credential: { select: { id: true } }, program: { select: { code: true, domains: true } }, currency: { select: { code: true, domains: true } } } }),
      this.loyalty.refreshStatus(ownerId, now),
      this.prisma.loyaltyObservation.groupBy({ by: ['accountId'], where: { userId: ownerId, outcome: { in: ['CONFLICT', 'PENDING'] }, resolvedAt: null }, _count: true }),
      this.prisma.loyaltySyncLink.findMany({ where: { userId: ownerId, status: { in: ['ACTIVE', 'NEEDS_ATTENTION'] } }, select: { id: true, remoteLinkId: true, loyaltyAccountId: true, status: true, notice: true, actionUrl: true } }),
      this.prisma.benefitSyncLink.findMany({ where: { userId: ownerId, status: { in: ['ACTIVE', 'NEEDS_ATTENTION'] } }, select: { id: true, remoteLinkId: true, profileId: true, provider: true, status: true, notice: true, actionUrl: true } }),
      this.prisma.mailbox.findMany({ where: { userId: ownerId, active: true }, select: { id: true, profileId: true } }),
      this.prisma.walletCard.findMany({
        where: { wallet: { userId: ownerId }, status: { not: 'CLOSED' } },
        select: { id: true, profileId: true, nickname: true, lastFour: true, card: { select: { name: true, issuer: { select: { name: true } } } }, benefits: { where: { enabled: true, kind: 'CREDIT' }, select: { id: true } } },
      }),
      this.prisma.offerAccount.findMany({ where: { userId: ownerId }, select: { id: true, profileId: true, connectorKind: true, lastSyncAt: true, syncHealth: true, lastError: true, holderLabel: true, issuer: { select: { name: true } } } }),
      this.capture.status(ownerId, now),
    ]);
    const primaryId = members.find((m) => m.isPrimary)?.id ?? members[0]?.id ?? null;
    const nick = new Map(members.map((m) => [m.id, m.nickname]));
    const conflictsBy = new Map(conflicts.map((c) => [c.accountId, c._count]));
    const out: Derived[] = [];

    // loyalty accounts
    const acct = new Map(accounts.map((a) => [a.id, a]));
    for (const r of refresh.accounts as Array<Record<string, any>>) {
      const a = acct.get(r.accountId);
      if (!a) continue;
      const code = a?.program?.code ?? a?.currency?.code ?? null;
      const cat = catalogByCode(code);
      const link = lsLinks.find((l) => l.loyaltyAccountId === r.accountId) ?? null;
      const profileId = a?.profileId ?? primaryId;
      const mailbox = mailboxes.some((m) => !m.profileId || m.profileId === profileId);
      const facts: LoyaltyFacts = {
        program: r.program,
        lastObservedAt: r.lastObservedAt ?? null,
        source: r.source ?? null,
        nextRefreshAt: r.nextRefreshAt ?? null,
        due: !!r.due,
        conflicts: conflictsBy.get(r.accountId) ?? 0,
        link: link as LinkFacts | null,
        mailbox,
        emailRules: !!(code && programByCode(code)),
        extensionRefresh: !!cat?.refresh?.auto,
        accountUrl: cat?.refresh?.url ?? siteOf(a?.program?.domains ?? a?.currency?.domains ?? []),
        liveSource: liveSourceOf(a?.credentialMode),
        emailUpdates: a?.emailUpdates ?? true,
        autoLogin: !!a?.autoLogin && !!a?.credential,
      };
      const state = loyaltyTarget(facts);
      out.push({
        ...state,
        kind: 'LOYALTY_ACCOUNT',
        key: `loyalty:${r.accountId}`,
        code: cat?.code ?? code,
        label: `${r.program} · ${r.member}`.slice(0, 120),
        profileId,
        dispatch: state.channel === 'SYNC_SERVICE' && link ? { kind: 'LOYALTY_LINK', linkId: link.id, fields: ['balance'] } : state.channel === 'MAILBOX' ? { kind: 'MAILBOX' } : undefined,
        plan: refreshPlan(facts),
        accountId: r.accountId,
      });
    }

    // card credits: the newest usage any channel recorded
    const benefitIds = cards.flatMap((c) => c.benefits.map((b) => b.id));
    const usage = benefitIds.length
      ? await this.prisma.benefitUsage.groupBy({ by: ['userBenefitId', 'source'], where: { userBenefitId: { in: benefitIds }, source: { in: [...CREDIT_SOURCES] } }, _max: { createdAt: true } })
      : [];
    const cardOfBenefit = new Map(cards.flatMap((c) => c.benefits.map((b) => [b.id, c.id] as const)));
    const lastCredit = new Map<string, { at: Date; source: string }>();
    for (const u of usage) {
      const cardId = cardOfBenefit.get(u.userBenefitId);
      const at = u._max.createdAt;
      if (!cardId || !at) continue;
      const cur = lastCredit.get(cardId);
      if (!cur || cur.at < at) lastCredit.set(cardId, { at, source: u.source });
    }
    const cardName = (c: (typeof cards)[number]) => `${c.nickname || c.card.name}${c.lastFour ? ` …${c.lastFour.slice(-4)}` : ''}`;
    for (const c of cards) {
      if (!c.benefits.length) continue;
      const issuer = issuerForName(c.card.issuer.name);
      const profileId = c.profileId ?? primaryId;
      const link = bsLinks.find((l) => l.profileId === profileId && !!issuer && l.provider.toUpperCase() === issuer.code) ?? null;
      const seen = lastCredit.get(c.id) ?? null;
      const state = creditsTarget({ issuer: issuer?.name ?? c.card.issuer.name, lastSeenAt: seen?.at ?? null, source: seen?.source ?? null, link: link as LinkFacts | null, tracker: issuer?.creditTracker === 'TRACKER', creditsUrl: issuer?.creditsUrl ?? null }, now);
      out.push({
        ...state,
        kind: 'CARD_CREDITS',
        key: `credits:${c.id}`,
        code: issuer?.code ?? null,
        label: `${cardName(c)} credits · ${nick.get(profileId ?? '') ?? ''}`.trim().slice(0, 120),
        profileId,
        dispatch: state.channel === 'SYNC_SERVICE' && link ? { kind: 'BENEFIT_LINK', linkId: link.id, fields: ['credits'] } : undefined,
      });
    }

    // offers accounts
    for (const o of offerAccounts) {
      const issuer = issuerForName(o.issuer.name);
      const state = offersTarget({ issuer: issuer?.name ?? o.issuer.name, connectorKind: o.connectorKind, lastSyncAt: o.lastSyncAt, syncHealth: o.syncHealth, lastError: o.lastError, offersUrl: issuer?.offersUrl ?? null }, now);
      const profileId = o.profileId ?? primaryId;
      const link = o.connectorKind === 'BENEFITSYNC' ? (bsLinks.find((l) => l.profileId === profileId && !!issuer && l.provider.toUpperCase() === issuer.code) ?? null) : null;
      out.push({
        ...state,
        kind: 'CARD_OFFERS',
        key: `offers:${o.id}`,
        code: issuer?.code ?? null,
        label: `${issuer?.name ?? o.issuer.name} offers · ${nick.get(profileId ?? '') ?? o.holderLabel}`.slice(0, 120),
        profileId,
        dispatch: state.channel === 'SYNC_SERVICE' && link ? { kind: 'BENEFIT_LINK', linkId: link.id, fields: ['offers'] } : state.channel === 'MAILBOX' ? { kind: 'MAILBOX' } : undefined,
      });
    }

    // statements (transactions): from the capture status
    const byId = new Map(cards.map((c) => [c.id, c]));
    for (const s of capture.cards as Array<Record<string, any>>) {
      const c = byId.get(s.walletCardId);
      if (!c) continue;
      const issuer = issuerForName(s.issuer);
      const state = statementTarget(
        {
          issuer: issuer?.name ?? s.issuer,
          via: s.via,
          needsReauth: !!s.bank?.needsReauth,
          statementDue: !!s.statementDue,
          lastTransactionAt: s.lastTransactionAt ? new Date(s.lastTransactionAt) : null,
          statementsThrough: s.statements?.through ? new Date(s.statements.through) : null,
          statementsUrl: issuer?.statementsUrl ?? null,
        },
        now,
      );
      const profileId = c.profileId ?? primaryId;
      out.push({
        ...state,
        kind: 'CARD_STATEMENT',
        key: `statement:${c.id}`,
        code: issuer?.code ?? null,
        label: `${cardName(c)} transactions · ${nick.get(profileId ?? '') ?? ''}`.trim().slice(0, 120),
        profileId,
        dispatch: s.via === 'BANK' && s.bank?.connectionId ? { kind: 'BANK', connectionId: s.bank.connectionId } : s.via === 'EMAIL' ? { kind: 'MAILBOX' } : undefined,
      });
    }
    return out;
  }

  /** Rebuilds the household's rows (keeping the orchestrator's attempts and backoff) and drops targets that no longer exist. */
  async refresh(ownerId: string, now = new Date()) {
    const derived = await this.derive(ownerId, now);
    const prev = new Map((await this.prisma.syncTarget.findMany({ where: { userId: ownerId } })).map((r) => [r.key, r]));
    const rows = [];
    for (const d of derived) {
      const p = prev.get(d.key) ?? null;
      // a run the orchestrator started stays RUNNING until new data arrives or an hour passes
      const running = p?.status === 'RUNNING' && p.lastAttemptAt && now.getTime() - p.lastAttemptAt.getTime() < 3_600_000 && !(d.lastSyncedAt && d.lastSyncedAt >= p.lastAttemptAt);
      const m = running ? { ...d, status: 'RUNNING' as TargetStatus, attempts: p!.attempts, lastAttemptAt: p!.lastAttemptAt, lastError: p!.lastError } : mergeDispatch(d, p, now);
      const data = {
        profileId: d.profileId,
        kind: d.kind,
        label: d.label,
        code: d.code,
        lastSyncedAt: m.lastSyncedAt,
        lastSource: m.lastSource?.slice(0, 12) ?? null,
        nextSyncAt: m.nextSyncAt,
        status: m.status,
        channel: m.channel,
        actionKind: m.actionKind,
        actionText: m.actionText,
        actionUrl: m.actionUrl,
        attempts: m.attempts,
        lastAttemptAt: m.lastAttemptAt,
        lastError: m.lastError,
      };
      rows.push(await this.prisma.syncTarget.upsert({ where: { userId_key: { userId: ownerId, key: d.key } }, create: { userId: ownerId, key: d.key, ...data }, update: data }));
      prev.delete(d.key);
    }
    if (prev.size) await this.prisma.syncTarget.deleteMany({ where: { userId: ownerId, key: { in: [...prev.keys()] } } });
    return { derived, rows };
  }

  /** GET /sync-status: rows the caller may see, most urgent first, with a summary. */
  async view(scope: Scope, now = new Date()) {
    const { rows } = await this.refresh(scope.ownerId, now);
    const mine = rows.filter((r) => !scope.profileId || r.profileId === scope.profileId);
    mine.sort((a, b) => STATUS_ORDER[a.status as TargetStatus] - STATUS_ORDER[b.status as TargetStatus] || (a.lastSyncedAt?.getTime() ?? 0) - (b.lastSyncedAt?.getTime() ?? 0));
    const members = await this.prisma.profile.findMany({ where: { userId: scope.ownerId, ...(scope.profileId && { id: scope.profileId }) }, select: { id: true, nickname: true } });
    const count = (s: string) => mine.filter((r) => r.status === s).length;
    return {
      generatedAt: now,
      summary: { total: mine.length, ok: count('OK'), due: count('DUE'), queued: count('QUEUED') + count('RUNNING'), needsYou: count('NEEDS_USER'), conflicts: count('CONFLICT'), failed: count('FAILED') },
      members: members.map((m) => ({ id: m.id, name: m.nickname })),
      targets: mine.map((r) => ({
        id: r.id,
        kind: r.kind,
        label: r.label,
        code: r.code,
        profileId: r.profileId,
        status: r.status,
        channel: r.channel,
        automatic: AUTOMATIC.has(r.channel as never),
        lastSyncedAt: r.lastSyncedAt,
        lastSource: r.lastSource,
        nextSyncAt: r.nextSyncAt,
        action: r.actionKind ? { kind: r.actionKind, text: r.actionText, url: r.actionUrl } : null,
        attempts: r.attempts,
        lastError: r.lastError,
      })),
    };
  }

  /** Dispatches one due target through its automatic channel. Claims the row first, so two runs never dispatch it twice. */
  private async dispatch(ownerId: string, d: Derived, now: Date): Promise<boolean> {
    if (!d.dispatch) return false;
    const claimed = await this.prisma.syncTarget.updateMany({ where: { userId: ownerId, key: d.key, status: { in: ['DUE', 'FAILED'] } }, data: { status: 'RUNNING', lastAttemptAt: now, attempts: { increment: 1 } } });
    if (!claimed.count) return false;
    let error: string | null = null;
    try {
      if (d.dispatch.kind === 'LOYALTY_LINK') await this.loyaltySync?.hint(ownerId, d.dispatch.linkId, d.dispatch.fields);
      else if (d.dispatch.kind === 'BENEFIT_LINK') await this.benefitSync?.hint(ownerId, d.dispatch.linkId, d.dispatch.fields);
      else if (d.dispatch.kind === 'BANK') await this.connections?.sync(ownerId, d.dispatch.connectionId, now);
      else if (d.dispatch.kind === 'MAILBOX') {
        const boxes = await this.prisma.mailbox.findMany({ where: { userId: ownerId, active: true, ...(d.profileId && { OR: [{ profileId: null }, { profileId: d.profileId }] }) }, select: { id: true }, take: 3 });
        for (const b of boxes) await this.mailboxes?.sync(b.id, now);
      }
    } catch (e) {
      error = (e instanceof Error ? e.message : String(e)).slice(0, 300);
      this.logger.warn(`dispatch ${d.key} failed: ${error}`);
    }
    await this.prisma.syncTarget.updateMany({ where: { userId: ownerId, key: d.key }, data: { lastError: error } });
    return true;
  }

  /**
   * One household's pass: rebuild, then dispatch the due targets an automatic channel can refresh. A mailbox is synced
   * once per pass however many targets it feeds. Returns how many were dispatched.
   */
  async orchestrate(ownerId: string, now = new Date(), budget = maxPerRun()): Promise<number> {
    const { derived, rows } = await this.refresh(ownerId, now);
    const statusOf = new Map(rows.map((r) => [r.key, r.status]));
    let n = 0;
    let mailboxDone = false;
    for (const d of derived) {
      if (n >= budget) break;
      if (statusOf.get(d.key) !== 'DUE' || !d.dispatch) continue;
      if (d.dispatch.kind === 'MAILBOX') {
        if (mailboxDone) {
          await this.prisma.syncTarget.updateMany({ where: { userId: ownerId, key: d.key, status: 'DUE' }, data: { status: 'RUNNING', lastAttemptAt: now, attempts: { increment: 1 } } });
          continue;
        }
        mailboxDone = true;
      }
      if (await this.dispatch(ownerId, d, now)) n++;
    }
    return n;
  }

  /** The job: every household with something to keep current, up to the per-run budget in total. */
  async orchestrateAll(now = new Date()): Promise<number> {
    if (!enabled()) return 0;
    const owners = await this.prisma.user.findMany({
      where: { OR: [{ loyaltyAccounts: { some: {} } }, { wallet: { cards: { some: {} } } }], profiles: { some: {} } },
      select: { id: true },
      take: 500,
    });
    let budget = maxPerRun();
    let total = 0;
    for (const o of owners) {
      if (budget <= 0) break;
      try {
        const n = await this.orchestrate(o.id, now, budget);
        budget -= n;
        total += n;
      } catch (e) {
        this.logger.warn(`orchestrate ${o.id} failed: ${e instanceof Error ? e.message : e}`);
      }
    }
    return total;
  }

  /** POST /sync-status/:id/retry: clears the backoff and dispatches now when a channel can; otherwise returns the action. */
  async retry(scope: Scope, id: string, now = new Date()) {
    const row = await this.prisma.syncTarget.findFirst({ where: { id, userId: scope.ownerId, ...(scope.profileId && { profileId: scope.profileId }) } });
    if (!row) throw new NotFoundException('Not found');
    await this.prisma.syncTarget.update({ where: { id }, data: { attempts: 0, lastAttemptAt: null, lastError: null, status: 'DUE' } });
    const { derived, rows } = await this.refresh(scope.ownerId, now);
    const d = derived.find((x) => x.key === row.key);
    const r = rows.find((x) => x.key === row.key);
    if (d && r?.status === 'DUE' && d.dispatch) {
      await this.dispatch(scope.ownerId, d, now);
      return { dispatched: true, action: null };
    }
    return { dispatched: false, action: r?.actionKind ? { kind: r.actionKind, text: r.actionText, url: r.actionUrl } : null, status: r?.status ?? null };
  }

  /**
   * POST /sync-status/loyalty/:accountId/retry, the Accounts page's per-row Refresh. Runs what the account is set to
   * use, in order, and says what each one did: its PointWise Sync link (hinted now, due or not), the member's mailbox
   * when program e-mails are on (with the real outcome for this account), and the program's site for the extension when
   * the browser or a stored sign-in is the live source. An account with no live source and e-mails off is typed in by
   * hand. The server never signs in anywhere itself.
   */
  async retryAccount(scope: Scope, accountId: string, now = new Date()): Promise<RetryAccountResult> {
    const acct = await this.prisma.loyaltyAccount.findFirst({
      where: { id: accountId, userId: scope.ownerId, ...(scope.profileId && { profileId: scope.profileId }) },
      select: { archived: true, dontUpdate: true, balance: true, profileId: true, customName: true, program: { select: { name: true } }, currency: { select: { name: true } } },
    });
    if (!acct) throw new NotFoundException('Not found');
    const none = { dispatched: false, status: null, channel: null, action: null, results: [], extension: null, manualOnly: false };
    if (acct.archived || acct.dontUpdate) return { ...none, message: 'Updating is off for this account (archived or Don’t update). Change it in the account’s edit form.' };
    const program = acct.program?.name ?? acct.currency?.name ?? acct.customName ?? 'this program';
    const key = `loyalty:${accountId}`;
    const { derived, rows } = await this.refresh(scope.ownerId, now);
    const d = derived.find((x) => x.key === key);
    const r = rows.find((x) => x.key === key);
    if (!d?.plan || !r) return { ...none, manualOnly: true, message: 'Nothing updates this account automatically. Type the new balance in.' };
    const plan = d.plan;
    const results: RetryAccountResult['results'] = [];
    let status: string = r.status;

    // 1. PointWise Sync (the only thing that signs in, in its own service); a link waiting for the member says what it needs
    if (!plan.syncLinkId && r.channel === 'SYNC_SERVICE' && r.status === 'NEEDS_USER') {
      results.push({ source: 'SYNC_SERVICE', outcome: 'NEEDS_YOU', message: r.actionText ?? 'PointWise Sync needs you to sign in again.', url: r.actionUrl ?? null });
    } else if (plan.syncLinkId) {
      if (r.status === 'RUNNING') results.push({ source: 'SYNC_SERVICE', outcome: 'RUNNING', message: 'PointWise Sync is already updating it.' });
      else {
        await this.prisma.syncTarget.update({ where: { id: r.id }, data: { status: 'DUE', attempts: 0, lastError: null } });
        await this.dispatch(scope.ownerId, { ...d, dispatch: { kind: 'LOYALTY_LINK', linkId: plan.syncLinkId, fields: ['balance'] } }, now);
        const after = await this.prisma.syncTarget.findUnique({ where: { id: r.id }, select: { lastError: true } });
        if (after?.lastError) results.push({ source: 'SYNC_SERVICE', outcome: 'FAILED', message: `PointWise Sync could not be asked: ${after.lastError}` });
        else {
          status = 'RUNNING';
          results.push({ source: 'SYNC_SERVICE', outcome: 'RUNNING', message: 'Asked PointWise Sync to update it.' });
        }
      }
    }

    // 2. program e-mails, read now from the member's mailboxes; the outcome is this account's, not the mailbox's
    if (plan.mailbox) {
      const started = new Date();
      const boxes = await this.prisma.mailbox.findMany({ where: { userId: scope.ownerId, active: true, OR: [{ profileId: null }, { profileId: acct.profileId }] }, select: { id: true }, take: 3 });
      let error: string | null = null;
      for (const b of boxes) {
        try {
          await this.mailboxes?.sync(b.id, now);
        } catch (e) {
          error = (e instanceof Error ? e.message : String(e)).slice(0, 200);
        }
      }
      const [after, seen, lastEmail] = await Promise.all([
        this.prisma.loyaltyAccount.findUnique({ where: { id: accountId }, select: { balance: true } }),
        this.prisma.loyaltyObservation.findMany({ where: { accountId, sourceType: 'EMAIL', createdAt: { gte: started } }, select: { outcome: true } }),
        this.prisma.loyaltyObservation.findFirst({ where: { accountId, sourceType: 'EMAIL' }, orderBy: { observedAt: 'desc' }, select: { observedAt: true } }),
      ]);
      const delta = (after?.balance ?? acct.balance) - acct.balance;
      if (delta !== 0) results.push({ source: 'MAILBOX', outcome: 'UPDATED', delta, message: `Updated from e-mail (${delta > 0 ? '+' : '−'}${Math.abs(delta).toLocaleString('en-US')}).` });
      else if (seen.some((o) => o.outcome === 'CONFLICT' || o.outcome === 'PENDING')) results.push({ source: 'MAILBOX', outcome: 'CONFIRM', message: 'An e-mail shows a different balance: confirm it on the row.' });
      else if (seen.some((o) => o.outcome === 'CONFIRMED')) results.push({ source: 'MAILBOX', outcome: 'CONFIRMED', message: 'An e-mail confirmed the balance.' });
      else if (error) results.push({ source: 'MAILBOX', outcome: 'FAILED', message: `The mailbox could not be read: ${error}` });
      else results.push({ source: 'MAILBOX', outcome: 'NONE', message: lastEmail ? `No new e-mails for ${program} since ${day(lastEmail.observedAt)}.` : `No e-mails from ${program} yet.` });
    } else if (plan.email && !plan.mailboxConnected) {
      results.push({ source: 'MAILBOX', outcome: 'NONE', message: 'No mailbox is connected for this member: forward the program’s e-mails to PointWise, or connect a mailbox in Settings.' });
    } else if (plan.email && !plan.emailRules) {
      results.push({ source: 'MAILBOX', outcome: 'NONE', message: `PointWise cannot read ${program}’s e-mails yet.` });
    }

    // 3. the member's browser: the extension reads it (and signs in with the stored sign-in when Auto-login is on)
    const extension = plan.extension ? { url: plan.extension.url, program, autoLogin: plan.extension.autoLogin, storedSignIn: plan.extension.storedSignIn } : null;
    if (extension) {
      const how = extension.autoLogin ? ' It signs you in with the stored sign-in.' : extension.storedSignIn ? ' Turn on Auto-login to let it sign in with the stored sign-in.' : '';
      const noConnector = extension.storedSignIn && !plan.syncLinkId ? ' PointWise Sync has no connector for this program, so the extension does it.' : '';
      results.push({ source: 'EXTENSION', outcome: 'OPEN', message: `Open ${program} with the PointWise extension to update it.${how}${noConnector}` });
    }

    const dispatched = plan.mailbox || results.some((x) => x.source === 'SYNC_SERVICE' && x.outcome === 'RUNNING');
    if (plan.manualOnly && !results.length) return { ...none, status, channel: d.channel, manualOnly: true, message: `${program} is updated by hand: type the new balance in.` };
    return {
      dispatched,
      status,
      channel: d.channel,
      action: extension?.url ? { kind: 'OPEN_PAGE', text: results.at(-1)?.message ?? null, url: extension.url } : null,
      results,
      extension,
      manualOnly: false,
      message: results.map((x) => x.message).join(' ') || 'Nothing could update this account automatically. Type the new balance in.',
    };
  }

  /**
   * POST /sync-status/refresh-stale: dispatches every due automatic target of the caller's scope, and returns what only
   * the member's browser can refresh (for the extensions' guided refresh), per member.
   */
  async refreshStale(scope: Scope, now = new Date()) {
    const dispatched = scope.profileId ? 0 : await this.orchestrate(scope.ownerId, now);
    const rows = await this.prisma.syncTarget.findMany({ where: { userId: scope.ownerId, ...(scope.profileId && { profileId: scope.profileId }), status: { in: ['NEEDS_USER', 'FAILED'] }, channel: 'EXTENSION' } });
    return {
      dispatched,
      extension: rows.map((r) => ({ id: r.id, kind: r.kind, key: r.key, label: r.label, profileId: r.profileId, url: r.actionUrl })),
    };
  }

  /**
   * GET /sync-status/extension (an extension's token): the household's targets that a browser extension can help with,
   * so it can badge a supported site that is due and offer a guided refresh. Labels and codes only, never balances.
   */
  async forExtension(scope: Scope, kinds: TargetKind[], now = new Date()) {
    const { rows } = await this.refresh(scope.ownerId, now);
    return {
      generatedAt: now,
      targets: rows
        .filter((r) => kinds.includes(r.kind as TargetKind) && (!scope.profileId || r.profileId === scope.profileId))
        .map((r) => ({ id: r.id, kind: r.kind, key: r.key, code: r.code, label: r.label, profileId: r.profileId, status: r.status, channel: r.channel, due: ['NEEDS_USER', 'FAILED', 'DUE'].includes(r.status), lastSyncedAt: r.lastSyncedAt, url: r.actionUrl })),
    };
  }

  /** POST /sync-status/extension-progress: one step of a guided refresh, reported by an extension (token-authenticated). */
  async extensionProgress(scope: Scope, body: { targetId: string; householdMemberId?: string | null; state: string; message?: string | null }) {
    const row = await this.prisma.syncTarget.findFirst({ where: { id: body.targetId, userId: scope.ownerId, ...(scope.profileId && { profileId: scope.profileId }) } });
    if (!row) throw new NotFoundException('Not found');
    if (body.householdMemberId && row.profileId && body.householdMemberId !== row.profileId) throw new BadRequestException('This target belongs to another household member.');
    const state = String(body.state).toUpperCase();
    const status = state === 'RUNNING' ? 'RUNNING' : state === 'DONE' ? row.status : 'NEEDS_USER';
    await this.prisma.syncTarget.update({ where: { id: row.id }, data: { status, ...(state !== 'RUNNING' && state !== 'DONE' && { lastError: (body.message ?? state).slice(0, 300) }) } });
    return { ok: true };
  }
}
