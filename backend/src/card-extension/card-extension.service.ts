/**
 * The Cards browser extension's server side (docs/cards-extension.md): the household's cards for its member picker,
 * statement files the member fetched in their own signed-in bank tab, and benefit credit progress read from the
 * issuer's own tracker page. PointWise never contacts a bank; the extension sends what the member's browser already has.
 *
 * Everything is scoped by household member: a member's cards are the wallet cards assigned to them (unassigned cards
 * are the primary member's), a card chosen for another member is refused, and a statement or page that points to
 * another member (their card's digits, their name and not the chosen member's) waits for the member to confirm.
 */
import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../common/prisma.service';
import { SpendService } from '../spend/spend.service';
import { extractPdfLines } from '../spend/pdf-extract';
import { statementDigits } from '../domain/email-alerts';
import { issuerByCode, issuerForName, type CatalogIssuer } from '../domain/issuer-catalog';
import { memberRole, type HouseholdMemberRef } from '../domain/loyalty-member';
import { parseCreditPage, smallestCap, usedFromTracker } from '../domain/benefit-tracker';
import { creditsHint } from '../domain/capture-hints';
import { matchUserBenefit } from '../domain/benefitsync-events';
import { periodContaining } from '../domain/benefits';
import { norm } from '../domain/import';

export const CARDS_SCOPE = 'cards:ingest';

export type Upload = { buffer: Buffer; originalname: string; size: number };

/** A card's last digits as stored (4, or 5 for Amex), never more. */
const lastDigits = (s: string | null) => (s ? s.replace(/\D/g, '').slice(-5) || null : null);
const digitsMatch = (a: string, b: string | null) => !!b && (a === b || a.endsWith(b.slice(-4)) || b.endsWith(a.slice(-4)));
const firstName = (s: string) => norm(s).split(' ')[0] ?? '';
/** The extension's counts of what it read, echoed back in diagnostics: numbers only, a few known keys. */
export const pageFacts = (f: unknown): Record<string, number> | null => {
  if (!f || typeof f !== 'object') return null;
  const out: Record<string, number> = {};
  for (const k of ['frames', 'shadowRoots', 'collapsed', 'textLength']) {
    const v = (f as Record<string, unknown>)[k];
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = Math.max(0, Math.min(1e6, Math.round(v)));
  }
  return Object.keys(out).length ? out : null;
};

interface CardRow {
  id: string;
  profileId: string | null;
  nickname: string | null;
  lastFour: string | null;
  approvedAt: Date | null;
  card: { name: string; issuer: { name: string } };
}

export interface MemberCheck {
  memberId: string;
  memberName: string;
  memberRole: string;
  reason: string;
  /** DIGITS = the card number is another member's (strong); NAME = only another member's name is printed (weak) */
  by: 'DIGITS' | 'NAME';
}

@Injectable()
export class CardExtensionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly spend: SpendService,
  ) {}

  private members(userId: string): Promise<HouseholdMemberRef[]> {
    return this.prisma.profile.findMany({ where: { userId }, select: { id: true, nickname: true, relationship: true, isPrimary: true }, orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }] });
  }

  private openCards(userId: string): Promise<CardRow[]> {
    return this.prisma.walletCard.findMany({
      where: { wallet: { userId }, status: { not: 'CLOSED' }, closedAt: null },
      select: { id: true, profileId: true, nickname: true, lastFour: true, approvedAt: true, card: { select: { name: true, issuer: { select: { name: true } } } } },
      orderBy: { createdAt: 'asc' },
    });
  }

  /** The member's household and cards; unassigned cards belong to the primary member. */
  private async household(userId: string, memberId: string) {
    const members = await this.members(userId);
    const member = members.find((m) => m.id === memberId);
    if (!member) throw new BadRequestException('That household member is not in your household. Reload the household in the extension.');
    const primaryId = members.find((m) => m.isPrimary)?.id ?? members[0]?.id ?? null;
    const cards = await this.openCards(userId);
    const ownerOf = (c: CardRow) => c.profileId ?? primaryId;
    return { member, members, cards, ownerOf, mine: cards.filter((c) => ownerOf(c) === member.id) };
  }

  private static issuerOf(c: CardRow): CatalogIssuer | undefined {
    return issuerForName(c.card.issuer.name);
  }

  private static view(c: CardRow) {
    return { walletCardId: c.id, name: c.nickname || c.card.name, issuerName: c.card.issuer.name, issuerCode: CardExtensionService.issuerOf(c)?.code ?? null, lastFour: lastDigits(c.lastFour) };
  }

  /**
   * For the extension's member picker and card list: members with their role, and every open card with its member,
   * catalog issuer, last digits, latest statement and this period's credit progress. Nothing else about the card.
   */
  async context(userId: string, now = new Date()) {
    const members = await this.members(userId);
    const primaryId = members.find((m) => m.isPrimary)?.id ?? members[0]?.id ?? null;
    const cards = await this.openCards(userId);
    const ids = cards.map((c) => c.id);
    const [imports, benefits, offerAccounts] = await Promise.all([
      this.prisma.statementImport.findMany({ where: { walletCardId: { in: ids } }, orderBy: { createdAt: 'desc' }, select: { walletCardId: true, periodStart: true, periodEnd: true, createdAt: true, channel: true, validation: { select: { status: true } } } }),
      this.prisma.userBenefit.findMany({
        where: { walletCardId: { in: ids }, enabled: true, kind: { in: ['CREDIT', 'MEMBERSHIP'] }, amountPerPeriodCents: { gt: 0 } },
        select: { id: true, walletCardId: true, name: true, period: true, periodMonths: true, basis: true, windowStart: true, windowEnd: true, expiresOn: true, amountPerPeriodCents: true, usages: { where: { status: 'CONFIRMED' }, select: { periodStart: true, amountCents: true } } },
      }),
      this.prisma.offerAccount.findMany({ where: { userId, connectorKind: { in: ['EXTENSION', 'MANUAL', 'EMAIL'] } }, select: { id: true, profileId: true, issuer: { select: { name: true } } } }),
    ]);
    const latest = new Map<string, (typeof imports)[number]>();
    for (const i of imports) if (!latest.has(i.walletCardId)) latest.set(i.walletCardId, i);
    return {
      members: members.map((m) => ({ id: m.id, name: m.nickname, role: memberRole(m), isPrimary: m.isPrimary })),
      cards: cards.map((c) => {
        const memberId = c.profileId ?? primaryId;
        const issuer = CardExtensionService.issuerOf(c);
        const last = latest.get(c.id);
        const credits = benefits
          .filter((b) => b.walletCardId === c.id)
          .map((b) => {
            const w = periodContaining(b, c.approvedAt, now);
            const used = b.usages.filter((u) => u.periodStart.getTime() === w.start.getTime()).reduce((n, u) => n + u.amountCents, 0);
            return { benefitId: b.id, name: b.name, usedCents: Math.min(used, b.amountPerPeriodCents), amountCents: b.amountPerPeriodCents };
          });
        const offerAccount = offerAccounts.find((a) => (a.profileId ?? primaryId) === memberId && issuerForName(a.issuer.name)?.code === issuer?.code && !!issuer);
        return {
          ...CardExtensionService.view(c),
          memberId,
          lastStatement: last ? { periodStart: last.periodStart, periodEnd: last.periodEnd, importedAt: last.createdAt, channel: last.channel } : null,
          credits,
          offerAccountId: offerAccount?.id ?? null,
          needsReview: last?.validation && last.validation.status !== 'PASS' ? 1 : 0,
        };
      }),
    };
  }

  /** Another member's card digits, or only another member's name, on the page or statement. */
  private memberCheck(h: Awaited<ReturnType<CardExtensionService['household']>>, digits: string | null, text: string | null): MemberCheck | null {
    const { member, members, cards, ownerOf } = h;
    const role = (id: string) => memberRole(members.find((m) => m.id === id)!);
    if (digits) {
      const owners = new Set(cards.filter((c) => digitsMatch(digits, lastDigits(c.lastFour))).map(ownerOf).filter((x): x is string => !!x));
      if (owners.size && !owners.has(member.id) && owners.size === 1) {
        const other = members.find((m) => m.id === [...owners][0])!;
        return { memberId: other.id, memberName: other.nickname, memberRole: role(other.id), by: 'DIGITS', reason: `The card ending in ${digits.slice(-4)} is ${other.nickname}'s, not ${member.nickname}'s.` };
      }
      if (owners.has(member.id)) return null;
    }
    if (text) {
      const words = new Set(norm(text.slice(0, 20_000)).split(' '));
      const mine = firstName(member.nickname);
      if (mine.length >= 3 && words.has(mine)) return null;
      const others = members.filter((m) => m.id !== member.id && firstName(m.nickname).length >= 3 && words.has(firstName(m.nickname)));
      if (others.length === 1) return { memberId: others[0].id, memberName: others[0].nickname, memberRole: role(others[0].id), by: 'NAME', reason: `This shows ${others[0].nickname}'s name and not ${member.nickname}'s.` };
    }
    return null;
  }

  /**
   * Which of the member's cards a statement or page is for: the one the member chose, else the one whose digits it
   * shows, else the member's only card at this issuer. Candidates are the member's cards at the issuer (or all of
   * theirs when the issuer is unknown), never another member's.
   */
  private pickCard(h: Awaited<ReturnType<CardExtensionService['household']>>, issuer: CatalogIssuer | undefined, walletCardId: string | undefined, digits: string | null) {
    const atIssuer = issuer ? h.mine.filter((c) => CardExtensionService.issuerOf(c)?.code === issuer.code) : [];
    const candidates = (atIssuer.length ? atIssuer : h.mine).map(CardExtensionService.view);
    if (walletCardId) {
      const chosen = h.mine.find((c) => c.id === walletCardId);
      if (!chosen) throw new BadRequestException(h.cards.some((c) => c.id === walletCardId) ? 'That card belongs to another household member. Choose that member in the extension.' : 'That card is not in your wallet. Reload the household in the extension.');
      return { card: chosen, by: 'choice' as const, candidates };
    }
    if (digits) {
      const hits = h.mine.filter((c) => digitsMatch(digits, lastDigits(c.lastFour)));
      if (hits.length === 1) return { card: hits[0], by: 'digits' as const, candidates };
    }
    // no digits, or digits that match nothing while the member's only card here has none stored
    if (atIssuer.length === 1 && (!digits || !atIssuer[0].lastFour)) return { card: atIssuer[0], by: 'issuer' as const, candidates };
    return { card: null, by: null, candidates };
  }

  private static isPdf(f: Upload) {
    return /\.pdf$/i.test(f.originalname) || f.buffer.subarray(0, 5).toString('latin1') === '%PDF-';
  }

  /** The statement's account digits and (PDF) text, read once. */
  private async readFile(file: Upload): Promise<{ digits: string | null; text: string | null }> {
    if (CardExtensionService.isPdf(file)) {
      const lines = (await extractPdfLines(file.buffer)).flat();
      return { digits: statementDigits(lines), text: lines.slice(0, 400).join('\n') };
    }
    return { digits: await this.spend.detectDigits(file), text: null };
  }

  private async resolveStatement(userId: string, dto: StatementInput, file: Upload | undefined) {
    if (!file) throw new BadRequestException('Attach the statement file (.pdf, .csv, .ofx or .qfx).');
    const h = await this.household(userId, dto.householdMemberId);
    const issuer = issuerByCode(dto.issuerCode);
    const read = await this.readFile(file);
    const pick = this.pickCard(h, issuer, dto.walletCardId, read.digits);
    const mismatch = this.memberCheck(h, read.digits, read.text);
    return { h, issuer, read, pick, mismatch };
  }

  /** What importing this statement would do, without saving anything. */
  async previewStatement(userId: string, dto: StatementInput, file: Upload | undefined) {
    const { h, read, pick, mismatch } = await this.resolveStatement(userId, dto, file);
    const base = { member: { id: h.member.id, name: h.member.nickname }, lastDigits: read.digits ? read.digits.slice(-4) : null, memberMismatch: mismatch, candidates: pick.candidates };
    if (!pick.card)
      return { status: 'NEEDS_CARD' as const, ...base, reason: read.digits ? `None of ${h.member.nickname}'s cards ends in ${read.digits.slice(-4)}, or several do. Choose the card.` : `The statement does not show which card it is for. Choose the card.` };
    const p = await this.spend.previewStatement(userId, pick.card.id, file);
    const prior = await this.spend.priorImport(pick.card.id, file!.buffer, p.period ?? null);
    const credits = p.rows.filter((r) => r.kind === 'CREDIT');
    return {
      status: prior ? ('DUPLICATE' as const) : mismatch ? ('MEMBER_MISMATCH' as const) : ('READY' as const),
      ...base,
      card: CardExtensionService.view(pick.card),
      matchedBy: pick.by,
      format: p.format,
      period: p.period ?? null,
      totals: p.totals,
      credits: { count: credits.length, cents: credits.reduce((n, r) => n + r.amountCents, 0) },
      benefitMatches: p.rows.filter((r) => r.benefit && !r.duplicate).length,
      validation: { status: p.validation.status, confidence: p.validation.confidence, notes: p.validation.notes.slice(0, 5) },
      duplicate: prior,
    };
  }

  /**
   * Imports the statement for the member's card. Refused (nothing saved) when the card is unclear, when it points to
   * another member and the member has not confirmed, or when this statement was already imported (unless `force`).
   */
  async importStatement(userId: string, dto: StatementInput, file: Upload | undefined) {
    const { h, read, pick, mismatch } = await this.resolveStatement(userId, dto, file);
    if (!pick.card) return { imported: false, status: 'NEEDS_CARD' as const, candidates: pick.candidates, lastDigits: read.digits ? read.digits.slice(-4) : null, reason: 'Choose the card this statement is for.' };
    if (mismatch && !dto.confirmMember) return { imported: false, status: 'MEMBER_MISMATCH' as const, memberMismatch: mismatch, reason: `${mismatch.reason} Switch to ${mismatch.memberName}, or confirm ${h.member.nickname}.` };
    const parsed = await this.spend.parse(file, pick.card.id);
    const prior = await this.spend.priorImport(pick.card.id, file!.buffer, parsed.period ?? null);
    if (prior?.by === 'PERIOD' && !dto.force) return { imported: false, status: 'DUPLICATE' as const, duplicate: prior, reason: 'A statement for the same dates is already imported for this card.' };
    const r = await this.spend.importStatement(userId, pick.card.id, file, undefined, 'EXT');
    return {
      imported: !r.alreadyImported,
      status: r.alreadyImported ? ('DUPLICATE' as const) : ('IMPORTED' as const),
      card: CardExtensionService.view(pick.card),
      member: { id: h.member.id, name: h.member.nickname },
      period: r.period ?? null,
      rows: r.imported,
      duplicates: r.duplicates,
      benefitUpdates: r.benefitUpdates.length,
      alreadyImported: r.alreadyImported,
      validation: { status: r.validation.status, confidence: r.validation.confidence },
    };
  }

  /**
   * An issuer's benefit tracker page: credit progress items, matched to the card's benefits. With `preview`, nothing is
   * saved. Otherwise each matched credit's usage this period is topped up to what the issuer shows (only the
   * difference is recorded, source EXTENSION); usage is never lowered, so a hand entry or a statement credit stays.
   */
  async benefitSnapshot(userId: string, dto: BenefitSnapshotInput, now = new Date()) {
    const h = await this.household(userId, dto.householdMemberId);
    const issuer = issuerByCode(dto.issuerCode);
    const digits = dto.lastFour?.replace(/\D/g, '') || statementDigits(dto.text.split(/\r?\n/));
    const pick = this.pickCard(h, issuer, dto.walletCardId, digits || null);
    const mismatch = dto.confirmMember ? null : this.memberCheck(h, digits || null, null);
    const { items, diagnostics } = parseCreditPage(dto.text, { issuerCode: issuer?.code });
    const hint = creditsHint(diagnostics, items, { issuerName: issuer?.name, pageUrl: issuer?.creditsUrl, pagePath: dto.pagePath });
    const diag = { sections: diagnostics.sections, blocks: diagnostics.blocks, textLength: diagnostics.textLength, unread: diagnostics.unread, offersPage: diagnostics.offersPage, hint, page: pageFacts(dto.pageFacts) };
    const base = { member: { id: h.member.id, name: h.member.nickname }, candidates: pick.candidates, found: items.length, diagnostics: diag };
    if (mismatch) return { accepted: false, status: 'MEMBER_MISMATCH' as const, memberMismatch: mismatch, reason: `${mismatch.reason} Switch to ${mismatch.memberName}, or confirm ${h.member.nickname}.`, ...base };
    if (!pick.card) return { accepted: false, status: 'NEEDS_CARD' as const, reason: `Choose which of ${h.member.nickname}'s cards this page is for.`, ...base };
    if (!items.length) return { accepted: false, status: 'NOTHING_READ' as const, reason: hint ?? 'No credit progress was found on this page.', card: CardExtensionService.view(pick.card), ...base };
    const card = pick.card;
    const benefits = await this.prisma.userBenefit.findMany({
      where: { walletCardId: card.id, enabled: true, kind: { in: ['CREDIT', 'MEMBERSHIP'] }, amountPerPeriodCents: { gt: 0 } },
      select: { id: true, name: true, period: true, periodMonths: true, basis: true, windowStart: true, windowEnd: true, expiresOn: true, amountPerPeriodCents: true, category: { select: { slug: true } }, usages: { where: { status: 'CONFIRMED' }, select: { periodStart: true, amountCents: true } } },
    });
    const cands = benefits.map((b) => ({ ...b, categorySlug: b.category?.slug ?? null }));
    const taken = new Set<string>();
    const rows = items.map((it) => {
      const shown = { name: it.name, kind: it.kind, status: it.status, usedCents: it.usedCents, totalCents: it.totalCents, remainingCents: it.remainingCents, periodUsedCents: it.periodUsedCents, periodLabel: it.periodLabel, yearUsedCents: it.yearUsedCents, periodCapCents: it.periodCapCents, annualCapCents: it.annualCapCents, visitsLeft: it.visitsLeft ?? null, visitsTotal: it.visitsTotal ?? null, line: it.line };
      // spend trackers, lounge visits and status are shown, never saved
      const b = it.kind === 'CREDIT' ? matchUserBenefit({ name: it.name, category: '', valueCents: smallestCap(it) }, cands.filter((c) => !taken.has(c.id))) : null;
      if (!b) return { ...shown, benefit: null, recordedCents: null, addCents: 0 };
      taken.add(b.id);
      const w = periodContaining(b, card.approvedAt, now);
      const recorded = b.usages.filter((u) => u.periodStart.getTime() === w.start.getTime()).reduce((n, u) => n + u.amountCents, 0);
      const used = usedFromTracker(it, b.amountPerPeriodCents, b.period);
      return { ...shown, usedCents: used, totalCents: b.amountPerPeriodCents, benefit: { id: b.id, name: b.name, periodStart: w.start, period: b.period }, recordedCents: recorded, addCents: used != null ? Math.max(0, used - recorded) : 0, ...(used == null ? { note: `The page counts ${it.periodUnit?.toLowerCase() ?? 'a different period'}s; PointWise tracks this credit ${b.period.toLowerCase()}. Not saved.` } : {}) };
    });
    const result = { card: CardExtensionService.view(card), items: rows.map(({ line, ...r }) => (dto.preview ? { ...r, line } : r)), matched: rows.filter((r) => r.benefit).length, ...base };
    if (dto.preview) return { accepted: false, preview: true, status: 'PREVIEW' as const, ...result };
    let added = 0;
    for (const r of rows) {
      if (!r.benefit || r.addCents <= 0) continue;
      await this.prisma.benefitUsage.create({
        data: { userBenefitId: r.benefit.id, periodStart: r.benefit.periodStart, amountCents: r.addCents, usedOn: now, source: 'EXTENSION', status: 'CONFIRMED', verification: 'VERIFIED', detectionMethod: 'EXT', confidence: 85, note: `Issuer tracker (Cards extension): ${r.name}`.slice(0, 200), evidence: { pageHash: dto.pageHash ?? null, line: r.line } },
      });
      added++;
    }
    return { accepted: true, status: 'SAVED' as const, updated: added, ...result };
  }
}

export interface StatementInput {
  householdMemberId: string;
  issuerCode?: string;
  walletCardId?: string;
  confirmMember?: boolean;
  force?: boolean;
}

export interface BenefitSnapshotInput {
  householdMemberId: string;
  issuerCode?: string;
  walletCardId?: string;
  lastFour?: string;
  text: string;
  pageHash?: string;
  preview?: boolean;
  confirmMember?: boolean;
  /** the captured tab's path (no query string), for the hint */
  pagePath?: string;
  /** what the extension read: frames, shadow roots, collapsed sections (counts only) */
  pageFacts?: Record<string, number>;
}
