import { capturedAt } from '../domain/captured-at';
import { BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { OfferEventType, Prisma } from '@prisma/client';
import { createHash, randomBytes } from 'crypto';
import { PAT_PREFIX, hashToken } from '../common/pat';
import { PrismaService } from '../common/prisma.service';
import { daysLeft, duplicateCounts } from '../domain/offer-smart-enroll';
import { InvItem } from '../domain/offer-snapshot-diff';
import { parseOfferText } from '../domain/offer-import';
import { parseOfferPage } from '../domain/offer-page';
import { offersHint } from '../domain/capture-hints';
import { pageDigits } from '../domain/email-alerts';
import { cardFromDigits } from '../domain/page-activity';
import { pageLines } from '../domain/page-blocks';
import { defaultTimezone, nextRunAt, validTimezone } from '../domain/offer-sync-plan';
import { normalizeMerchant } from '../domain/offer-enrollment-rules';
import { WalletService } from '../wallet/wallet.service';
import { CONNECTORS, MOVED_TO_BENEFITSYNC, OfferSyncService } from './offer-sync.service';
import { ConnectorRegistry } from './connector';
import { CreateOfferAccountDto, EnrollResultsDto, IngestSnapshotDto, InboxQuery, PolicyDto, RuleDto, UpdateOfferAccountDto } from './offer-automation.dto';

/** BenefitSync's answer to a sync request (an issuer account read through BenefitSync), as stored on the run */
function remoteOf(messages: unknown): { status: string; decision: string; overridable: boolean } | null {
  const m = Array.isArray(messages) ? (messages[0] as { benefitsync?: unknown; decision?: unknown; overridable?: unknown } | undefined) : undefined;
  return m && typeof m.benefitsync === 'string' ? { status: m.benefitsync, decision: String(m.decision ?? ''), overridable: m.overridable === true } : null;
}
import { EnrollmentService } from './enrollment.service';

import { issuerForName } from '../domain/issuer-catalog';

export const EXTENSION_SCOPE = 'offers:ingest';
/** New extension tokens also work for the Cards extension's statements and benefit credits (card-extension module). */
const CARDS_SCOPE = 'cards:ingest';
const MAX_ACTIVE_TOKENS = 5;

const HISTORY_TYPES: OfferEventType[] = ['DISCOVERED', 'UPDATED', 'REMOVED', 'EXPIRED', 'REDEEMED', 'ACTIVATED', 'AUTO_ENROLLED', 'ENROLL_ATTEMPT', 'DECISION', 'SYNC', 'RULE_CHANGED', 'IMPORTED'];

/** Accounts, rules, policy, the offer inbox and dashboards, and the extension and paste intake. */
@Injectable()
export class OfferAutomationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly wallet: WalletService,
    private readonly sync: OfferSyncService,
    private readonly enrollment: EnrollmentService,
    @Inject(CONNECTORS) private readonly registry: ConnectorRegistry,
  ) {}

  // ───────────── accounts ─────────────

  /** An account as the API shows it: never any credential, session or device-trust data. */
  async view(a: Prisma.OfferAccountGetPayload<{ include: { issuer: { select: { id: true; name: true; offersUrl: true } }; cards: true } }>, now = new Date()) {
    const check = this.sync.canSync(a);
    return {
      id: a.id,
      issuer: { id: a.issuer.id, name: a.issuer.name, offersUrl: a.issuer.offersUrl },
      profileId: a.profileId,
      holderLabel: a.holderLabel,
      connectorKind: a.connectorKind,
      mfaMethod: a.mfaMethod,
      syncHealth: a.syncHealth,
      lastLoginAt: a.lastLoginAt,
      lastSyncAt: a.lastSyncAt,
      lastError: a.lastError,
      locked: !!a.lockedAt,
      automationOptIn: a.automationOptIn,
      optInAckAt: a.optInAckAt,
      cadence: a.cadence,
      syncHour: a.syncHour,
      timezone: a.timezone,
      nextRunAt: check.ok ? nextRunAt(a, now) : null,
      canSync: check.ok,
      cannotSyncBecause: check.ok ? null : check.reason,
      walletCardIds: a.cards.map((c) => c.walletCardId),
      viaBenefitSync: a.connectorKind === 'BENEFITSYNC',
    };
  }

  private include() {
    return { issuer: { select: { id: true, name: true, offersUrl: true } }, cards: true } as const;
  }

  async accounts(userId: string) {
    const rows = await this.prisma.offerAccount.findMany({ where: { userId }, include: this.include(), orderBy: { createdAt: 'asc' } });
    return Promise.all(rows.map((r) => this.view(r)));
  }

  private async assertCards(userId: string, ids: string[] | undefined) {
    for (const id of ids ?? []) await this.wallet.assertOwned(userId, id);
  }

  async createAccount(userId: string, dto: CreateOfferAccountDto) {
    const issuer = await this.prisma.issuer.findUnique({ where: { id: dto.issuerId } });
    if (!issuer) throw new NotFoundException('Issuer not found');
    if (dto.profileId) {
      const p = await this.prisma.profile.findFirst({ where: { id: dto.profileId, userId } });
      if (!p) throw new ForbiddenException('Not your household member');
    }
    await this.assertCards(userId, dto.walletCardIds);
    const tz = dto.timezone ?? defaultTimezone();
    if (!validTimezone(tz)) throw new BadRequestException('Unknown time zone');
    if (dto.connectorKind === 'ISSUER_LOGIN') throw new BadRequestException(MOVED_TO_BENEFITSYNC);
    if (dto.connectorKind === 'MOCK' && process.env.OFFER_MOCK_ENABLED === 'false') throw new BadRequestException('The mock issuer is switched off.');
    if (dto.automationOptIn && !dto.ackTermsRisk) throw new BadRequestException('Confirm that you have read the note before turning on automatic reading.');
    const auto = dto.connectorKind === 'MOCK';
    const a = await this.prisma.offerAccount.create({
      data: {
        userId, issuerId: issuer.id, profileId: dto.profileId ?? null, holderLabel: dto.holderLabel, connectorKind: dto.connectorKind,
        mfaMethod: dto.mfaMethod ?? 'NONE', cadence: dto.cadence ?? 'DAILY', syncHour: dto.syncHour ?? 2, timezone: tz,
        automationOptIn: !!dto.automationOptIn, optInAckAt: dto.automationOptIn ? new Date() : null,
        syncHealth: auto ? (dto.automationOptIn ? 'HEALTHY' : 'DISABLED') : 'HEALTHY',
        cards: { create: (dto.walletCardIds ?? []).map((walletCardId) => ({ walletCardId })) },
      },
      include: this.include(),
    });
    await this.sync.audit(userId, 'offer-account.create', 'OfferAccount', a.id, { issuer: issuer.name, connectorKind: dto.connectorKind, holder: dto.holderLabel, optIn: !!dto.automationOptIn });
    return this.view(a);
  }

  async updateAccount(userId: string, id: string, dto: UpdateOfferAccountDto) {
    const a = await this.sync.loadAccount(userId, id);
    const data: Prisma.OfferAccountUpdateInput = {};
    const changed: Record<string, unknown> = {};
    if (dto.holderLabel !== undefined) (data.holderLabel = dto.holderLabel), (changed.holderLabel = dto.holderLabel);
    if (dto.mfaMethod !== undefined) (data.mfaMethod = dto.mfaMethod), (changed.mfaMethod = dto.mfaMethod);
    if (dto.cadence !== undefined) (data.cadence = dto.cadence), (changed.cadence = dto.cadence);
    if (dto.syncHour !== undefined) (data.syncHour = dto.syncHour), (changed.syncHour = dto.syncHour);
    if (dto.timezone !== undefined) {
      if (!validTimezone(dto.timezone)) throw new BadRequestException('Unknown time zone');
      data.timezone = dto.timezone;
      changed.timezone = dto.timezone;
    }
    if (dto.automationOptIn !== undefined) {
      if (dto.automationOptIn && !dto.ackTermsRisk && !a.optInAckAt) throw new BadRequestException('Confirm that you have read the note before turning on automatic reading.');
      data.automationOptIn = dto.automationOptIn;
      if (dto.automationOptIn && dto.ackTermsRisk) data.optInAckAt = new Date();
      if (!dto.automationOptIn) data.syncHealth = 'DISABLED';
      changed.automationOptIn = dto.automationOptIn;
    }
    if (dto.unlock) {
      data.lockedAt = null;
      data.failedLogins = 0;
      data.syncHealth = a.automationOptIn ? 'HEALTHY' : 'DISABLED';
      data.lastError = null;
      changed.unlock = true;
    }
    if (dto.walletCardIds) {
      await this.assertCards(userId, dto.walletCardIds);
      await this.prisma.offerAccountCard.deleteMany({ where: { accountId: id } });
      await this.prisma.offerAccountCard.createMany({ data: dto.walletCardIds.map((walletCardId) => ({ accountId: id, walletCardId })) });
      changed.walletCardIds = dto.walletCardIds.length;
    }
    const upd = await this.prisma.offerAccount.update({ where: { id }, data, include: this.include() });
    await this.sync.audit(userId, 'offer-account.update', 'OfferAccount', id, changed);
    return this.view(upd);
  }

  /** Turns automatic reading off; the account stays and can be fed by other sources. */
  async disconnect(userId: string, id: string) {
    await this.sync.loadAccount(userId, id);
    await this.prisma.offerAccount.update({ where: { id }, data: { automationOptIn: false, syncHealth: 'DISABLED', failedLogins: 0, lockedAt: null } });
    await this.sync.audit(userId, 'offer-account.disconnect', 'OfferAccount', id, { automation: 'off' });
    return { ok: true };
  }

  async deleteAccount(userId: string, id: string) {
    await this.sync.loadAccount(userId, id);
    await this.prisma.offerAccount.delete({ where: { id } });
    await this.sync.audit(userId, 'offer-account.delete', 'OfferAccount', id);
  }

  // ───────────── rules and policy ─────────────

  rules(userId: string) {
    return this.prisma.enrollmentRule.findMany({ where: { userId }, orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }] });
  }

  private ruleValue(dto: RuleDto): string {
    const v = dto.matcherValue.trim();
    if (!v && dto.matcher !== 'SPEND_HISTORY') throw new BadRequestException('A rule needs a value.');
    if (dto.matcher === 'MIN_VALUE' && !/^\d+$/.test(v)) throw new BadRequestException('A minimum value is a whole number of cents.');
    if (dto.matcher === 'OFFER_TYPE' && !['STATEMENT_CREDIT', 'CASHBACK_PERCENT', 'POINTS_BONUS', 'SPEND_GET', 'PORTAL_RATE', 'COUPON'].includes(v.toUpperCase())) throw new BadRequestException('Unknown offer type.');
    return dto.matcher === 'CATEGORY' ? v.toLowerCase() : v;
  }

  async createRule(userId: string, dto: RuleDto) {
    if (dto.accountId) await this.sync.loadAccount(userId, dto.accountId);
    if (dto.walletCardId) await this.wallet.assertOwned(userId, dto.walletCardId);
    const r = await this.prisma.enrollmentRule.create({ data: { userId, label: dto.label, kind: dto.kind, matcher: dto.matcher, matcherValue: this.ruleValue(dto), accountId: dto.accountId ?? null, walletCardId: dto.walletCardId ?? null, priority: dto.priority ?? 100, enabled: dto.enabled ?? true } });
    await this.sync.audit(userId, 'enrollment-rule.create', 'EnrollmentRule', r.id, { label: r.label, kind: r.kind, matcher: r.matcher, value: r.matcherValue });
    await this.sync.event(userId, 'RULE_CHANGED', 'USER', { ruleId: r.id, action: 'created', label: r.label, kind: r.kind });
    return r;
  }

  async updateRule(userId: string, id: string, dto: RuleDto) {
    const cur = await this.prisma.enrollmentRule.findFirst({ where: { id, userId } });
    if (!cur) throw new NotFoundException('Rule not found');
    const r = await this.prisma.enrollmentRule.update({ where: { id }, data: { label: dto.label, kind: dto.kind, matcher: dto.matcher, matcherValue: this.ruleValue(dto), accountId: dto.accountId ?? null, walletCardId: dto.walletCardId ?? null, priority: dto.priority ?? cur.priority, enabled: dto.enabled ?? cur.enabled } });
    await this.sync.audit(userId, 'enrollment-rule.update', 'EnrollmentRule', id, { label: r.label, kind: r.kind });
    await this.sync.event(userId, 'RULE_CHANGED', 'USER', { ruleId: id, action: 'updated', label: r.label });
    return r;
  }

  async deleteRule(userId: string, id: string) {
    const r = await this.prisma.enrollmentRule.deleteMany({ where: { id, userId } });
    if (!r.count) throw new NotFoundException('Rule not found');
    await this.sync.audit(userId, 'enrollment-rule.delete', 'EnrollmentRule', id);
    await this.sync.event(userId, 'RULE_CHANGED', 'USER', { ruleId: id, action: 'deleted' });
  }

  async policy(userId: string) {
    const p = await this.sync.policy(userId);
    return { mode: p.mode, autoFilter: p.filter };
  }

  async setPolicy(userId: string, dto: PolicyDto) {
    const filter = (dto.autoFilter ?? {}) as Prisma.InputJsonValue;
    await this.prisma.enrollmentPolicy.upsert({ where: { userId }, update: { mode: dto.mode, autoFilter: filter }, create: { userId, mode: dto.mode, autoFilter: filter } });
    await this.sync.audit(userId, 'enrollment-policy.set', 'EnrollmentPolicy', userId, { mode: dto.mode, autoFilter: dto.autoFilter ?? {} });
    await this.sync.event(userId, 'RULE_CHANGED', 'USER', { action: 'policy', mode: dto.mode });
    return this.policy(userId);
  }

  // ───────────── inbox and dashboards ─────────────

  async inbox(userId: string, q: InboxQuery, now = new Date()) {
    const tab = q.tab ?? 'all';
    const soon = new Date(now.getTime() + 14 * 86_400_000);
    const where: Prisma.OfferSnapshotItemWhereInput = { userId, ...(q.accountId ? { accountId: q.accountId } : {}), ...(q.profileId ? { account: { profileId: q.profileId } } : {}) };
    const byTab: Record<string, Prisma.OfferSnapshotItemWhereInput> = {
      all: { status: { in: ['AVAILABLE', 'ENROLLED'] } },
      new: { status: 'AVAILABLE', decision: { in: ['NEW', 'RECOMMENDED'] } },
      review: { status: 'AVAILABLE', decision: 'PENDING_REVIEW' },
      queued: { status: 'AVAILABLE', decision: 'APPROVED' },
      enrolled: { status: 'ENROLLED' },
      auto: { status: 'ENROLLED', autoEnrolled: true },
      expiring: { status: { in: ['AVAILABLE', 'ENROLLED'] }, endsAt: { gte: now, lte: soon } },
      redeemed: { status: 'REDEEMED' },
      history: { status: { in: ['REMOVED', 'EXPIRED', 'REDEEMED'] } },
    };
    const rows = await this.prisma.offerSnapshotItem.findMany({ where: { ...where, ...byTab[tab] }, include: { account: { select: { id: true, holderLabel: true, profileId: true, issuer: { select: { name: true } } } } }, orderBy: [{ score: 'desc' }, { endsAt: 'asc' }], take: 500 });
    const dup = duplicateCounts(rows.map((r) => ({ id: r.id, merchantText: r.merchantText, offerType: r.offerType, valueCents: r.valueCents, percent: r.percent === null ? null : Number(r.percent), points: r.points, minSpendCents: r.minSpendCents, endsAt: r.endsAt })));
    const cards = await this.prisma.walletCard.findMany({ where: { id: { in: rows.map((r) => r.walletCardId).filter((x): x is string => !!x) } }, select: { id: true, lastFour: true, nickname: true, card: { select: { name: true } } } });
    const cardName = new Map(cards.map((c) => [c.id, `${c.nickname || c.card.name}${c.lastFour ? ` ··${c.lastFour}` : ''}`]));
    return rows.map((r) => ({
      id: r.id, accountId: r.accountId, holder: r.account.holderLabel, issuer: r.account.issuer.name, profileId: r.account.profileId,
      walletCardId: r.walletCardId, card: r.walletCardId ? (cardName.get(r.walletCardId) ?? null) : null,
      merchant: r.merchantText, title: r.title, category: r.category, offerType: r.offerType, valueCents: r.valueCents, percent: r.percent === null ? null : Number(r.percent), points: r.points, minSpendCents: r.minSpendCents,
      endsAt: r.endsAt, daysLeft: daysLeft(r.endsAt, now), status: r.status, decision: r.decision, reason: r.decisionReason, score: r.score, scoreDetail: r.scoreDetail, autoEnrolled: r.autoEnrolled,
      sameOfferOnCards: dup.get(r.id) ?? 1, firstSeenAt: r.firstSeenAt, enrolledAt: r.enrolledAt,
    }));
  }

  async counts(userId: string, now = new Date()) {
    const soon = new Date(now.getTime() + 14 * 86_400_000);
    const c = (where: Prisma.OfferSnapshotItemWhereInput) => this.prisma.offerSnapshotItem.count({ where: { userId, ...where } });
    const [fresh, review, queued, enrolled, auto, expiring, redeemed, all] = await Promise.all([
      c({ status: 'AVAILABLE', decision: { in: ['NEW', 'RECOMMENDED'] } }), c({ status: 'AVAILABLE', decision: 'PENDING_REVIEW' }), c({ status: 'AVAILABLE', decision: 'APPROVED' }), c({ status: 'ENROLLED' }), c({ status: 'ENROLLED', autoEnrolled: true }),
      c({ status: { in: ['AVAILABLE', 'ENROLLED'] }, endsAt: { gte: now, lte: soon } }), c({ status: 'REDEEMED' }), c({ status: { in: ['AVAILABLE', 'ENROLLED'] } }),
    ]);
    return { all, new: fresh, review, queued, enrolled, auto, expiring, redeemed };
  }

  /** Every offer-related event for the member: discovery, decisions, enrollments, removals, expirations, rule changes, syncs. */
  async history(userId: string, opts: { type?: string; limit?: number }) {
    const types = opts.type ? HISTORY_TYPES.filter((t) => t === opts.type) : HISTORY_TYPES;
    return this.prisma.offerEvent.findMany({ where: { userId, type: { in: types } }, orderBy: { createdAt: 'desc' }, take: Math.min(opts.limit ?? 100, 500) });
  }

  async attempts(userId: string, itemId?: string) {
    return this.prisma.enrollmentAttempt.findMany({ where: { userId, ...(itemId ? { itemId } : {}) }, orderBy: { createdAt: 'desc' }, take: 200, include: { item: { select: { merchantText: true, title: true } } } });
  }

  /** What offers have saved and could still save. Realized savings come from statement credits that were matched to the offer. */
  async savings(userId: string, now = new Date()) {
    const enrolled = await this.prisma.offerSnapshotItem.findMany({ where: { userId, status: { in: ['ENROLLED', 'REDEEMED'] } }, select: { id: true, valueCents: true, status: true, userOfferId: true, endsAt: true, autoEnrolled: true } });
    const uoIds = enrolled.map((e) => e.userOfferId).filter((x): x is string => !!x);
    const used = uoIds.length ? await this.prisma.userOffer.findMany({ where: { id: { in: uoIds } }, select: { id: true, amountUsedCents: true, status: true } }) : [];
    const realized = used.reduce((s, u) => s + u.amountUsedCents, 0);
    const potential = enrolled.filter((e) => e.status === 'ENROLLED' && (!e.endsAt || e.endsAt > now)).reduce((s, e) => s + e.valueCents, 0);
    const missedRows = await this.prisma.offerSnapshotItem.findMany({ where: { userId, status: 'EXPIRED', decision: { in: ['RECOMMENDED', 'PENDING_REVIEW', 'NEW'] }, valueCents: { gte: 1_000 } }, select: { valueCents: true } });
    const available = await this.prisma.offerSnapshotItem.findMany({ where: { userId, status: 'AVAILABLE', decision: { in: ['RECOMMENDED', 'PENDING_REVIEW', 'APPROVED'] } }, select: { valueCents: true } });
    return {
      realizedCents: realized,
      enrolledPotentialCents: potential,
      notYetAddedCents: available.reduce((s, a) => s + a.valueCents, 0),
      missedCents: missedRows.reduce((s, m) => s + m.valueCents, 0),
      enrolledCount: enrolled.length,
      autoEnrolledCount: enrolled.filter((e) => e.autoEnrolled).length,
      note: 'Realized savings are statement credits matched to an offer; potential is the value of offers you are enrolled in that have not ended.',
    };
  }

  async syncDashboard(userId: string, batchId?: string) {
    const runs = await this.prisma.offerSyncRun.findMany({ where: { userId, ...(batchId ? { batchId } : {}) }, orderBy: { createdAt: 'desc' }, take: batchId ? 50 : 40, include: { account: { select: { holderLabel: true, issuer: { select: { name: true } } } } } });
    const totals = runs.reduce((t, r) => ({ found: t.found + r.found, added: t.added + r.added, errors: t.errors + r.errors, warnings: t.warnings + r.warnings, processed: t.processed + (['SUCCESS', 'PARTIAL', 'FAILED', 'NEEDS_MFA'].includes(r.status) ? 1 : 0) }), { found: 0, added: 0, errors: 0, warnings: 0, processed: 0 });
    return {
      accounts: batchId ? undefined : await this.accounts(userId),
      runs: runs.map((r) => ({ id: r.id, batchId: r.batchId, accountId: r.accountId, holder: r.account?.holderLabel ?? null, issuer: r.account?.issuer.name ?? null, trigger: r.trigger, status: r.status, attempt: r.attempt, found: r.found, added: r.added, updated: r.updated, removed: r.removed, expired: r.expired, enrolled: r.enrolled, errors: r.errors, warnings: r.warnings, progress: r.progress, error: r.error, remote: remoteOf(r.messages), startedAt: r.startedAt, finishedAt: r.finishedAt, createdAt: r.createdAt })),
      totals,
      done: runs.length > 0 && runs.every((r) => ['SUCCESS', 'PARTIAL', 'FAILED', 'NEEDS_MFA'].includes(r.status)),
    };
  }

  // ───────────── extension and paste intake ─────────────

  async createExtensionToken(userId: string, name = 'Cards extension') {
    const count = await this.prisma.personalAccessToken.count({ where: { userId, revokedAt: null, scopes: { has: EXTENSION_SCOPE } } });
    if (count >= MAX_ACTIVE_TOKENS) throw new BadRequestException(`Maximum of ${MAX_ACTIVE_TOKENS} active extension tokens`);
    const token = PAT_PREFIX + randomBytes(32).toString('base64url');
    const row = await this.prisma.personalAccessToken.create({ data: { userId, name: name.slice(0, 60), prefix: token.slice(0, PAT_PREFIX.length + 6), tokenHash: hashToken(token), scopes: [EXTENSION_SCOPE, CARDS_SCOPE], expiresAt: new Date(Date.now() + 90 * 86_400_000) } });
    await this.sync.audit(userId, 'offer-token.create', 'PersonalAccessToken', row.id, { scope: EXTENSION_SCOPE });
    return { id: row.id, name: row.name, token, expiresAt: row.expiresAt, scopes: row.scopes };
  }

  /** Resolves an offers:ingest bearer token to its owner, or null. Updates lastUsedAt at most once a minute. */
  async verifyToken(token: string | undefined): Promise<string | null> {
    if (!token || !token.startsWith(PAT_PREFIX) || token.length > 200) return null;
    const row = await this.prisma.personalAccessToken.findUnique({ where: { tokenHash: hashToken(token) }, include: { user: { select: { deletedAt: true } } } });
    if (!row || row.revokedAt || (row.expiresAt && row.expiresAt < new Date()) || row.user.deletedAt || !row.scopes.includes(EXTENSION_SCOPE)) return null;
    if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 60_000) await this.prisma.personalAccessToken.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } });
    return row.userId;
  }

  extensionTokens(userId: string) {
    return this.prisma.personalAccessToken.findMany({ where: { userId, revokedAt: null, scopes: { has: EXTENSION_SCOPE } }, select: { id: true, name: true, prefix: true, scopes: true, lastUsedAt: true, expiresAt: true, createdAt: true }, orderBy: { createdAt: 'desc' } });
  }

  async revokeExtensionToken(userId: string, id: string) {
    const r = await this.prisma.personalAccessToken.updateMany({ where: { id, userId, revokedAt: null, scopes: { has: EXTENSION_SCOPE } }, data: { revokedAt: new Date() } });
    if (!r.count) throw new NotFoundException('Token not found');
    await this.sync.audit(userId, 'offer-token.revoke', 'PersonalAccessToken', id);
  }

  /** Turns the visible text of an offers page (or pasted offers) into inventory rows. */
  parseText(text: string, cardKey: string): InvItem[] {
    const parsed = parseOfferText(text, 300);
    const seen = new Set<string>();
    const out: InvItem[] = [];
    for (const p of parsed.offers) {
      const end = p.endsAt ? p.endsAt.toISOString().slice(0, 10) : '';
      const externalId = createHash('sha1').update([normalizeMerchant(p.merchantText), p.offerType, p.valueCents, p.percent ?? '', p.points ?? '', p.minSpendCents ?? '', end].join('|')).digest('hex').slice(0, 20);
      if (seen.has(externalId)) continue;
      seen.add(externalId);
      out.push({ externalId, cardKey, merchantText: p.merchantText, title: p.raw.slice(0, 140), category: null, offerType: p.offerType, valueCents: p.valueCents, percent: p.percent, points: p.points, minSpendCents: p.minSpendCents, terms: p.raw.slice(0, 600), endsAt: p.endsAt, enrolled: /\b(added|enrolled|activated)\b/i.test(p.raw) });
    }
    return out;
  }

  /**
   * An issuer's offers page read by the extension: offers spread over several lines, the section saying whether each
   * is on the card already, the bank's own product banners dropped. The key is the merchant and the expiry (with the
   * card), so an "Added to Card" offer first seen without its terms stays the same offer when its terms show.
   */
  parsePage(text: string, cardKey: string, issuerCode?: string | null, now = new Date()) {
    const { offers, diagnostics } = parseOfferPage(text, { issuerCode, now });
    const seen = new Set<string>();
    const items: InvItem[] = [];
    for (const p of offers) {
      const end = p.endsAt ? p.endsAt.toISOString().slice(0, 10) : '';
      const key = end ? [normalizeMerchant(p.merchantText), end] : [normalizeMerchant(p.merchantText), p.offerType, p.valueCents, p.percent ?? '', p.points ?? '', p.minSpendCents ?? ''];
      const externalId = createHash('sha1').update(['page', ...key].join('|')).digest('hex').slice(0, 20);
      if (seen.has(externalId)) continue;
      seen.add(externalId);
      items.push({ externalId, cardKey, merchantText: p.merchantText, title: p.raw.slice(0, 140), category: null, offerType: p.offerType, valueCents: p.valueCents, percent: p.percent, points: p.points, minSpendCents: p.minSpendCents, terms: p.terms ?? p.raw.slice(0, 600), endsAt: p.endsAt, enrolled: p.enrolled });
    }
    return { items, diagnostics, enrolled: offers.filter((o) => o.enrolled).length };
  }

  private async accountForIngest(userId: string, dto: { accountId?: string; issuer?: string; householdMemberId?: string }) {
    if (dto.accountId) return this.sync.loadAccount(userId, dto.accountId);
    if (!dto.issuer) throw new BadRequestException('Say which account or issuer this page belongs to.');
    if (dto.householdMemberId) return this.memberAccount(userId, dto.householdMemberId, dto.issuer);
    const a = await this.prisma.offerAccount.findFirst({ where: { userId, issuer: { name: { equals: dto.issuer, mode: 'insensitive' } }, connectorKind: { in: ['EXTENSION', 'MANUAL', 'EMAIL'] } }, include: { issuer: { select: { id: true, name: true, offersUrl: true } }, cards: { include: { walletCard: { select: { lastFour: true } } } } } });
    if (!a) throw new NotFoundException('No extension account for that issuer. Add one under Accounts first.');
    return a;
  }

  /**
   * The Cards extension names the member and the bank instead of an account id: that member's own offer account for
   * the issuer (extension, manual or email), else a new extension account covering the member's open cards at the
   * issuer. Unassigned cards and accounts are the primary member's. Another member's account is never used.
   */
  private async memberAccount(userId: string, memberId: string, issuerName: string) {
    const members = await this.prisma.profile.findMany({ where: { userId }, select: { id: true, nickname: true, isPrimary: true }, orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }] });
    const member = members.find((m) => m.id === memberId);
    if (!member) throw new BadRequestException('That household member is not in your household. Reload the household in the extension.');
    const primary = members[0]?.id === member.id;
    const ofMember = primary ? { OR: [{ profileId: member.id }, { profileId: null }] } : { profileId: member.id };
    // the catalog knows the bank's other names (Amex = American Express), whatever the stored row lists
    const cat = issuerForName(issuerName);
    const names = cat ? [cat.name, ...cat.aliases] : [issuerName];
    const issuers = await this.prisma.issuer.findMany({ where: { OR: [...names.map((n) => ({ name: { equals: n, mode: 'insensitive' as const } })), { aliases: { hasSome: names } }] }, select: { id: true, name: true } });
    if (!issuers.length) throw new NotFoundException(`PointWise does not list ${issuerName} as an issuer yet.`);
    const issuerIds = issuers.map((i) => i.id);
    const cards = await this.prisma.walletCard.findMany({ where: { wallet: { userId }, ...ofMember, status: { not: 'CLOSED' }, closedAt: null, card: { issuerId: { in: issuerIds } } }, select: { id: true, card: { select: { issuerId: true } } } });
    const issuer = issuers.find((i) => cards.some((c) => c.card.issuerId === i.id))
      ?? (cat ? issuers.find((i) => i.name.toLowerCase() === cat.name.toLowerCase()) : undefined)
      ?? issuers[0];
    const found = await this.prisma.offerAccount.findFirst({ where: { userId, issuerId: { in: issuerIds }, ...ofMember, connectorKind: { in: ['EXTENSION', 'MANUAL', 'EMAIL'] } }, orderBy: [{ connectorKind: 'asc' }, { createdAt: 'asc' }], select: { id: true, connectorKind: true } });
    if (found) {
      // a card the member added since the account was made is covered too (so the page's digits can pick it)
      if (found.connectorKind === 'EXTENSION' && cards.length) await this.prisma.offerAccountCard.createMany({ data: cards.map((c) => ({ accountId: found.id, walletCardId: c.id })), skipDuplicates: true });
      return this.sync.loadAccount(userId, found.id);
    }
    const a = await this.prisma.offerAccount.create({ data: { userId, issuerId: issuer.id, profileId: member.id, holderLabel: `${member.nickname} · ${issuer.name} (extension)`.slice(0, 80), connectorKind: 'EXTENSION', syncHealth: 'HEALTHY', cadence: 'MANUAL', cards: { create: cards.map((c) => ({ walletCardId: c.id })) } }, select: { id: true } });
    await this.sync.audit(userId, 'offer-account.create', 'OfferAccount', a.id, { issuer: issuer.name, connectorKind: 'EXTENSION', via: 'cards-extension' });
    return this.sync.loadAccount(userId, a.id);
  }

  /** Another member's card of this bank on the page, and none of the chosen member's: whose page it is instead. */
  private async offersMemberMismatch(userId: string, account: { profileId: string | null; issuerId: string }, text: string) {
    const found = pageDigits(pageLines(text));
    if (!found.length) return null;
    const cards = await this.prisma.walletCard.findMany({ where: { wallet: { userId }, status: { not: 'CLOSED' }, card: { issuerId: account.issuerId }, lastFour: { not: null } }, select: { profileId: true, lastFour: true, profile: { select: { id: true, nickname: true, isPrimary: true } } } });
    const primary = await this.prisma.profile.findFirst({ where: { userId, isPrimary: true }, select: { id: true } });
    const owner = (c: (typeof cards)[number]) => c.profileId ?? primary?.id ?? null;
    const me = account.profileId ?? primary?.id ?? null;
    const shown = cards.filter((c) => found.some((f) => {
      const a = c.lastFour!.replace(/\D/g, '');
      const b = f.digits.replace(/\D/g, '');
      if (a.length >= 5 && b.length >= 5) return a.slice(-5) === b.slice(-5);
      return a.slice(-4) === b.slice(-4);
    }));
    if (!shown.length || shown.some((c) => owner(c) === me)) return null;
    const others = [...new Set(shown.map(owner))];
    if (others.length !== 1 || !others[0]) return null;
    const other = await this.prisma.profile.findFirst({ where: { id: others[0], userId }, select: { id: true, nickname: true } });
    return other ? { memberId: other.id, memberName: other.nickname, reason: `This page shows ${other.nickname}'s card, not the chosen member's. Switch to ${other.nickname}, or send it anyway.` } : null;
  }

  /** The extension (or a paste) hands over the text of an offers page. The text is parsed and discarded. */
  async ingestSnapshot(userId: string, dto: IngestSnapshotDto, via: 'EXTENSION' | 'USER_ENTERED' | 'EMAIL' = 'EXTENSION') {
    const account = await this.accountForIngest(userId, dto);
    // the card: the digits sent; else the card numbers the page shows (a dashboard lists several: the one shown after
    // the offers heading); one card on the account: that one; else the offers stay with the bank
    const cards = account.cards.map((c) => ({ id: c.walletCardId, lastFour: c.walletCard.lastFour }));
    const sent = dto.lastFour?.replace(/\D/g, '') ?? '';
    const byDigits = (d: string) => {
      const clean = d.replace(/\D/g, '');
      if (clean.length >= 5) {
        const exact5 = cards.filter((c) => !!c.lastFour && c.lastFour.replace(/\D/g, '').slice(-5) === clean.slice(-5));
        if (exact5.length) return exact5;
      }
      return cards.filter((c) => !!c.lastFour && (c.lastFour.endsWith(clean.slice(-4)) || clean.endsWith(c.lastFour.slice(-4))));
    };
    let cardKey = '';
    if (sent) cardKey = byDigits(sent).length === 1 ? byDigits(sent)[0].id : '';
    else if (via === 'EXTENSION') {
      const lines = pageLines(dto.text);
      cardKey = cardFromDigits(cards, pageDigits(lines), lines, /offers|deals/i)?.id ?? '';
    }
    if (!cardKey && !sent && cards.length === 1) cardKey = cards[0].id;
    // the page shows another member's card of this bank and none of this member's: nothing is saved (as for credits)
    if (via === 'EXTENSION' && !sent && !cardKey && !dto.confirmMember) {
      const mismatch = await this.offersMemberMismatch(userId, account, dto.text);
      if (mismatch) return { accepted: false, accountId: account.id, reason: mismatch.reason, mismatch, found: 0, diagnostics: null, toAdd: [] as Array<{ externalId: string; cardKey: string }> };
    }
    const cat = issuerForName(account.issuer.name);
    let items: InvItem[] = [];
    let diagnostics: ReturnType<OfferAutomationService['parsePage']>['diagnostics'] | null = null;
    let enrolledCount = 0;
    if (via === 'EXTENSION') {
      const page = this.parsePage(dto.text, cardKey, cat?.code);
      items = page.items;
      diagnostics = page.diagnostics;
      enrolledCount = page.enrolled;
    }
    // one offer per line (a pasted list, an email); not on a benefits page, whose credit lines read like offers
    if (!items.length && !diagnostics?.creditsPage) items = this.parseText(dto.text, cardKey);
    const hint = diagnostics ? offersHint(diagnostics, items.length, { issuerName: cat?.name ?? account.issuer.name, pageUrl: cat?.offersUrl ?? account.issuer.offersUrl, pagePath: dto.pagePath }) : null;
    const diag = diagnostics ? { sections: diagnostics.sections, blocks: diagnostics.blocks, crossSells: diagnostics.crossSells, unread: diagnostics.unread, creditsPage: diagnostics.creditsPage, textLength: diagnostics.textLength, hint } : null;
    if (items.length === 0) return { accepted: false, accountId: account.id, reason: hint ?? 'No offers were recognised on this page.', found: 0, diagnostics: diag, toAdd: [] as Array<{ externalId: string; cardKey: string }> };
    const result = await this.sync.applyInventory(account, { items, cards: [] }, { source: via, actor: via === 'USER_ENTERED' ? 'USER' : 'SYSTEM', partial: via === 'EMAIL', ...(via === 'EMAIL' ? {} : { cardScope: cardKey }) });
    await this.prisma.offerAccount.update({ where: { id: account.id }, data: { lastSyncAt: capturedAt(dto.capturedAt), syncHealth: 'HEALTHY', lastError: null } });
    await this.sync.event(userId, 'SYNC', via === 'USER_ENTERED' ? 'USER' : 'SYSTEM', { action: 'snapshot', accountId: account.id, via, found: items.length, pageHash: dto.pageHash ?? null });
    return { accepted: true, accountId: account.id, found: items.length, enrolled: enrolledCount || items.filter((i) => i.enrolled).length, crossSells: diagnostics?.crossSells ?? 0, cardKey: cardKey || null, cardMatched: !!cardKey, cardLastFour: cards.find((c) => c.id === cardKey)?.lastFour?.slice(-5) ?? null, diagnostics: diag, added: result.added, updated: result.updated, removed: result.removed, expired: result.expired, unchanged: result.unchanged, idempotent: result.idempotent, warnings: result.warnings, toAdd: await this.queueFor(userId, account.id, cardKey || undefined) };
  }

  /**
   * An offer-alert email from an issuer. It lists only some offers, so it adds and updates but never removes. Returns a
   * note for the mailbox log, or null when the member has no email account for this issuer or the mail has no offers.
   */
  async ingestFromMail(userId: string, issuerName: string, text: string, profileId: string | null = null): Promise<string | null> {
    const account = await this.prisma.offerAccount.findFirst({ where: { userId, ...(profileId && { profileId }), connectorKind: 'EMAIL', issuer: { name: { equals: issuerName, mode: 'insensitive' } } }, select: { id: true } });
    if (!account) return null;
    const r = await this.ingestSnapshot(userId, { accountId: account.id, text }, 'EMAIL');
    if (!r.accepted) return null;
    return `offer email read: ${r.found} offer(s), ${r.added} new`;
  }

  /** Resolves an existing offer account by explicit accountId or by issuer name/aliases + optional household member. */
  private async findExtensionAccount(userId: string, opts: { accountId?: string; issuer?: string; householdMemberId?: string }) {
    if (opts.accountId) {
      await this.sync.loadAccount(userId, opts.accountId);
      return opts.accountId;
    }
    if (!opts.issuer?.trim()) return null;
    const cat = issuerForName(opts.issuer.trim());
    const names = cat ? [cat.name, ...cat.aliases] : [opts.issuer.trim()];
    const profileFilter = opts.householdMemberId ? { OR: [{ profileId: opts.householdMemberId }, { profileId: null }] } : {};
    const found = await this.prisma.offerAccount.findFirst({
      where: {
        userId,
        ...profileFilter,
        issuer: { OR: [...names.map((n) => ({ name: { equals: n, mode: 'insensitive' as const } })), { aliases: { hasSome: names } }] },
      },
      orderBy: [{ lastSyncAt: 'desc' }, { createdAt: 'asc' }],
      select: { id: true },
    });
    return found?.id ?? null;
  }

  /** Approved offers queued for extension enrollment, supporting either accountId or issuer lookup. */
  async approvedForExtension(userId: string, opts: { accountId?: string; issuer?: string; cardKey?: string; householdMemberId?: string }) {
    if (!opts.accountId && !opts.issuer?.trim()) throw new BadRequestException('Provide accountId or issuer.');
    const resolvedId = await this.findExtensionAccount(userId, opts);
    if (!resolvedId) return { accountId: null, toAdd: [], requests: [] };
    const toAdd = await this.queueFor(userId, resolvedId, opts.cardKey);
    return { accountId: resolvedId, toAdd, requests: toAdd };
  }

  /** Offers approved for the extension to add in the member's own browser, optionally scoped to one wallet card. */
  async queueFor(userId: string, accountId: string, cardKey?: string) {
    const rows = await this.prisma.offerSnapshotItem.findMany({
      where: { userId, accountId, status: 'AVAILABLE', decision: 'APPROVED', ...(cardKey ? { cardKey } : {}) },
      select: { externalId: true, cardKey: true, walletCardId: true, merchantText: true, title: true, terms: true, minSpendCents: true, valueCents: true },
    });
    const wcIds = [...new Set(rows.map((r) => r.walletCardId).filter((x): x is string => !!x))];
    const wcRows = wcIds.length ? await this.prisma.walletCard.findMany({ where: { id: { in: wcIds } }, select: { id: true, lastFour: true } }) : [];
    const lastFourOf = new Map(wcRows.map((w) => [w.id, w.lastFour?.slice(-5) ?? null]));
    return rows.map((r) => ({
      externalId: r.externalId,
      cardKey: r.cardKey,
      merchantText: r.merchantText,
      title: r.title,
      terms: r.terms ?? null,
      minSpendCents: r.minSpendCents ?? null,
      valueCents: r.valueCents,
      cardLastFour: r.walletCardId ? (lastFourOf.get(r.walletCardId) ?? null) : null,
    }));
  }

  /** The extension reports what happened after the member clicked Enroll selected. */
  async enrollResults(userId: string, dto: EnrollResultsDto) {
    const resolvedId = await this.findExtensionAccount(userId, { accountId: dto.accountId, issuer: dto.issuer, householdMemberId: dto.householdMemberId });
    if (!resolvedId) throw new NotFoundException('No offer account found for this issuer.');
    await this.sync.loadAccount(userId, resolvedId);
    const out: Array<{ externalId: string; result: string }> = [];
    for (const r of dto.results) {
      const item = await this.prisma.offerSnapshotItem.findFirst({ where: { userId, accountId: resolvedId, externalId: r.externalId, cardKey: r.cardKey } });
      if (!item) {
        out.push({ externalId: r.externalId, result: 'UNKNOWN' });
        continue;
      }
      if (r.outcome === 'FAILURE') {
        await this.prisma.offerSnapshotItem.update({ where: { id: item.id }, data: { decision: 'FAILED', decisionReason: (r.message ?? 'The page did not accept it.').slice(0, 200) } });
        await this.prisma.enrollmentAttempt.create({ data: { userId, itemId: item.id, accountId: resolvedId, mode: 'BULK_APPROVAL', actor: 'USER', result: 'FAILURE', detail: { message: r.message ?? null, via: 'extension' } } });
        await this.sync.event(userId, 'ENROLL_ATTEMPT', 'USER', { itemId: item.id, result: 'FAILURE', via: 'extension', message: r.message ?? null });
        out.push({ externalId: r.externalId, result: 'FAILURE' });
        continue;
      }
      const marked = await this.enrollment.markEnrolled(userId, item.id, 'EXTENSION', { mode: 'BULK_APPROVAL', result: r.outcome });
      out.push({ externalId: r.externalId, result: marked.result });
    }
    return { accountId: resolvedId, results: out };
  }
}
