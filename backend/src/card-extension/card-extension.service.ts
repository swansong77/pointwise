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
import { pageDigits, statementDigits } from '../domain/email-alerts';
import { cardFromDigits, seenCredits } from '../domain/page-activity';
import { pageLines } from '../domain/page-blocks';
import { issuerByCode, issuerForName, type CatalogIssuer } from '../domain/issuer-catalog';
import { SOURCE_RELIABILITY } from '../domain/loyalty-provenance';
import { capturedAt } from '../domain/captured-at';
import { memberRole, type HouseholdMemberRef } from '../domain/loyalty-member';
import { parseCreditPage, usedFromTracker, type TrackerItem } from '../domain/benefit-tracker';
import { matchBenefit, type BenefitPeriodName } from '../domain/benefit-match';
import { creditsHint } from '../domain/capture-hints';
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
      // the bank's cards first: the same last 4 on another bank's card is not this page's card
      const hits = (atIssuer.length ? atIssuer : h.mine).filter((c) => digitsMatch(digits, lastDigits(c.lastFour)));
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
   * An issuer's benefit tracker page, item by item, with what saving would do:
   *  - a credit PointWise has: UPDATE (+ the difference this period) or UP_TO_DATE; NOT_SAVED when the page counts a
   *    different period than PointWise (quarters for a monthly credit);
   *  - a credit PointWise does not have: CREATE (a new benefit on the card, from the page's cap and period), or
   *    NOT_SAVED when the page shows no amount;
   *  - an elite status (SAVE_STATUS → Loyalty · Status, for the member; one already tracked is never changed), lounge
   *    visits (SAVE_VISITS → a lounge membership linked to the card) and a spend threshold (SAVE_SPEND → an access
   *    benefit on the card whose note holds the progress).
   * With `preview`, nothing is saved. Otherwise everything not in `skip` is saved in one transaction, and the reply
   * counts each kind. Usage is only ever topped up, never lowered.
   */
  async benefitSnapshot(userId: string, dto: BenefitSnapshotInput, at = new Date()) {
    // the page as of when the extension read it (a capture sent later is not newer than what arrived meanwhile)
    const now = capturedAt(dto.capturedAt, at);
    const h = await this.household(userId, dto.householdMemberId);
    const issuer = issuerByCode(dto.issuerCode);
    // the card: the digits sent, else the one of the member's cards the page's card numbers point to (a dashboard lists
    // several accounts: the one shown after a benefits heading), else the first number shown
    const lines = pageLines(dto.text);
    const atIssuer = issuer ? h.mine.filter((c) => CardExtensionService.issuerOf(c)?.code === issuer.code) : h.mine;
    const found = pageDigits(lines);
    const shown = cardFromDigits(atIssuer, found, lines, /benefit|credit|reward/i);
    // several of the member's cards on the page and none tied to the benefits: ask, rather than take the first
    const several = new Set(found.flatMap((f) => atIssuer.filter((c) => digitsMatch(f.digits, lastDigits(c.lastFour))).map((c) => c.id))).size > 1;
    const digits = dto.lastFour?.replace(/\D/g, '') || (shown?.lastFour ?? null) || (several ? null : statementDigits(dto.text.split(/\r?\n/)));
    const pick = this.pickCard(h, issuer, dto.walletCardId, digits || null);
    const mismatch = dto.confirmMember ? null : this.memberCheck(h, digits || null, null);
    const { items, diagnostics } = parseCreditPage(dto.text, { issuerCode: issuer?.code });
    const hint = creditsHint(diagnostics, items, { issuerName: issuer?.name, pageUrl: issuer?.creditsUrl, pagePath: dto.pagePath });
    const diag = { sections: diagnostics.sections, blocks: diagnostics.blocks, textLength: diagnostics.textLength, unread: diagnostics.unread, offersPage: diagnostics.offersPage, hint, page: pageFacts(dto.pageFacts) };
    const base = { member: { id: h.member.id, name: h.member.nickname }, candidates: pick.candidates, found: items.length, diagnostics: diag };
    if (mismatch) return { accepted: false, status: 'MEMBER_MISMATCH' as const, memberMismatch: mismatch, reason: `${mismatch.reason} Switch to ${mismatch.memberName}, or confirm ${h.member.nickname}.`, ...base };
    if (!pick.card) return { accepted: false, status: 'NEEDS_CARD' as const, reason: `Choose which of ${h.member.nickname}'s cards this page is for.`, ...base };
    // no credit progress on the page (and most banks have no tracker page at all): the card's credits as a checklist,
    // with the statement credits the page shows filled in
    if (!items.length) {
      const tracker = issuer?.creditTracker === 'TRACKER';
      const note = tracker ? hint : `${issuer?.name ?? 'This bank'} has no page that tracks each credit. Enter what you have used this period, or keep the amounts filled in from the credits seen on this page.`;
      const reason = note ?? 'No credit progress was found on this page.';
      // activity amounts are not "unread credits" here: the checklist and the credits seen say what was read
      return { accepted: false, status: 'CHECKLIST' as const, reason, ...(await this.checklist(pick.card, dto.text, now)), card: CardExtensionService.view(pick.card), ...base, diagnostics: { ...diag, unread: [], hint: reason } };
    }
    const card = pick.card;
    const plan = await this.creditPlan(userId, h.member.id, card, items, now);
    const shownItems = plan.map(({ line, op: _op, ...r }) => (dto.preview ? { ...r, line } : r));
    const result = { card: CardExtensionService.view(card), items: shownItems, matched: plan.filter((r) => r.benefit).length, ...base };
    if (dto.preview) return { accepted: false, preview: true, status: 'PREVIEW' as const, ...result };

    const skip = new Set(dto.skip ?? []);
    const counts = { created: 0, updated: 0, upToDate: 0, statuses: 0, memberships: 0, trackers: 0, notSaved: 0, skipped: 0 };
    await this.prisma.$transaction(async (tx) => {
      for (const r of plan) {
        if (skip.has(r.key) && r.action !== 'UP_TO_DATE' && r.action !== 'NOT_SAVED') {
          counts.skipped++;
          continue;
        }
        const evidence = { pageHash: dto.pageHash ?? null, line: r.line };
        const op = r.op;
        if (r.action === 'UP_TO_DATE') counts.upToDate++;
        else if (r.action === 'NOT_SAVED') counts.notSaved++;
        else if (op.t === 'usage') {
          await tx.benefitUsage.create({ data: { userBenefitId: op.benefitId, periodStart: op.periodStart, amountCents: op.cents, usedOn: now, source: 'EXTENSION', status: 'CONFIRMED', verification: 'VERIFIED', detectionMethod: 'EXT', confidence: 85, note: `Issuer tracker (Cards extension): ${r.name}`.slice(0, 200), evidence } });
          counts.updated++;
        } else if (op.t === 'create') {
          const ub = await tx.userBenefit.create({ data: { walletCardId: card.id, name: r.name.slice(0, 120), kind: 'CREDIT', period: op.period, periodMonths: op.periodMonths, basis: 'CALENDAR', amountPerPeriodCents: op.amountCents, howIssued: 'Statement credit', notes: `Added from ${issuer?.name ?? 'the issuer'}'s benefits page (Cards extension).` } });
          if (op.usedCents) {
            const w = periodContaining(ub, card.approvedAt, now);
            await tx.benefitUsage.create({ data: { userBenefitId: ub.id, periodStart: w.start, amountCents: op.usedCents, usedOn: now, source: 'EXTENSION', status: 'CONFIRMED', verification: 'VERIFIED', detectionMethod: 'EXT', confidence: 85, note: `Issuer tracker (Cards extension): ${r.name}`.slice(0, 200), evidence } });
          }
          counts.created++;
        } else if (op.t === 'status') {
          await tx.eliteStatus.create({ data: { userId, profileId: h.member.id, programId: op.programId, programName: op.program, level: op.level, kind: op.kind, maintained: true, source: 'EXTENSION', reliability: SOURCE_RELIABILITY.EXTENSION, observedAt: now, benefits: [`Through ${card.card.name}`.slice(0, 120)] } });
          counts.statuses++;
        } else if (op.t === 'membership') {
          const data = { notes: op.notes, expiresAt: op.until, observedAt: now, source: 'EXTENSION' as const, reliability: 85, linkedWalletCardId: card.id };
          if (op.id) await tx.membership.update({ where: { id: op.id }, data });
          else await tx.membership.create({ data: { userId, profileId: h.member.id, kind: 'AIRLINE_CLUB', name: r.name.slice(0, 120), ...data } });
          counts.memberships++;
        } else if (op.t === 'tracker') {
          if (op.id) await tx.userBenefit.update({ where: { id: op.id }, data: { notes: op.notes } });
          else await tx.userBenefit.create({ data: { walletCardId: card.id, name: r.name.slice(0, 120), kind: 'ACCESS', period: 'ANNUAL', basis: 'CALENDAR', amountPerPeriodCents: 0, autoTrack: false, notes: op.notes } });
          counts.trackers++;
        }
      }
    });
    return { accepted: true, status: 'SAVED' as const, ...counts, ...result };
  }

  /**
   * The card's credits, for banks without a tracker page: each with what PointWise has recorded this period, the
   * statement credits seen on the page that belong to it (matched by the statement-import rules), and a suggested
   * amount (the larger of the two, so a credit a statement already recorded is not counted twice). Reads only.
   */
  private async checklist(card: CardRow, text: string, now: Date) {
    const benefits = await this.prisma.userBenefit.findMany({
      where: { walletCardId: card.id, enabled: true, kind: { in: ['CREDIT', 'MEMBERSHIP'] }, amountPerPeriodCents: { gt: 0 } },
      select: { id: true, name: true, period: true, periodMonths: true, basis: true, windowStart: true, windowEnd: true, expiresOn: true, amountPerPeriodCents: true, usages: { where: { status: 'CONFIRMED' }, select: { periodStart: true, amountCents: true } } },
      orderBy: { name: 'asc' },
    });
    const seen = seenCredits(text);
    const matches = seen.length ? await this.spend.creditMatches(card.id, seen.map((x) => x.description)) : [];
    const seenRows = seen.map((x, i) => ({ ...x, benefit: matches[i] ? { id: matches[i]!.benefitId, name: matches[i]!.name } : null }));
    const checklist = benefits.map((b) => {
      const w = periodContaining(b, card.approvedAt, now);
      const recorded = b.usages.filter((u) => u.periodStart.getTime() === w.start.getTime()).reduce((n, u) => n + u.amountCents, 0);
      const seenCents = seenRows.filter((x) => x.benefit?.id === b.id && (!x.date || Date.parse(x.date) >= w.start.getTime())).reduce((n, x) => n + x.amountCents, 0);
      return { benefitId: b.id, name: b.name, period: b.period, amountPerPeriodCents: b.amountPerPeriodCents, periodStart: w.start, recordedCents: recorded, seenCents, suggestedCents: Math.min(b.amountPerPeriodCents, Math.max(recorded, seenCents)) };
    });
    return { checklist, seen: seenRows };
  }

  /**
   * The member's own amounts for a card's credits (the checklist): each entry is what was used this period in total;
   * only the part PointWise has not recorded yet is added (source MANUAL; verified when it came from a credit seen on
   * the bank's page). Never lowers usage. One transaction. Another member's card, or a benefit of another card, is refused.
   */
  async manualCredits(userId: string, dto: ManualCreditsInput, now = new Date()) {
    const h = await this.household(userId, dto.householdMemberId);
    const card = this.pickCard(h, undefined, dto.walletCardId, null).card!;
    const ids = dto.entries.map((e) => e.benefitId);
    const benefits = await this.prisma.userBenefit.findMany({
      where: { id: { in: ids } },
      select: { id: true, walletCardId: true, name: true, period: true, periodMonths: true, basis: true, windowStart: true, windowEnd: true, expiresOn: true, amountPerPeriodCents: true, usages: { where: { status: 'CONFIRMED' }, select: { periodStart: true, amountCents: true } } },
    });
    if (benefits.length !== new Set(ids).size || benefits.some((b) => b.walletCardId !== card.id)) throw new BadRequestException('Those credits are not all on this card. Reload the card in the extension.');
    let updated = 0;
    let upToDate = 0;
    await this.prisma.$transaction(async (tx) => {
      for (const e of dto.entries) {
        const b = benefits.find((x) => x.id === e.benefitId)!;
        const w = periodContaining(b, card.approvedAt, now);
        const recorded = b.usages.filter((u) => u.periodStart.getTime() === w.start.getTime()).reduce((n, u) => n + u.amountCents, 0);
        const want = Math.max(0, Math.min(Math.round(e.usedCents), b.amountPerPeriodCents));
        if (want <= recorded) {
          upToDate++;
          continue;
        }
        await tx.benefitUsage.create({
          data: { userBenefitId: b.id, periodStart: w.start, amountCents: want - recorded, usedOn: now, source: 'MANUAL', status: 'CONFIRMED', verification: e.fromPage ? 'VERIFIED' : 'UNVERIFIED', detectionMethod: 'EXT', confidence: e.fromPage ? 80 : 60, note: `Entered in the Cards extension${e.fromPage ? ' (credit seen on the bank page)' : ''}: ${b.name}`.slice(0, 200), evidence: { pageHash: dto.pageHash ?? null } },
        });
        updated++;
      }
    });
    return { accepted: true, status: 'SAVED' as const, updated, upToDate, card: CardExtensionService.view(card) };
  }

  /** What saving each page item would do (see benefitSnapshot). Reads only. */
  private async creditPlan(userId: string, memberId: string, card: CardRow, items: TrackerItem[], now: Date) {
    const benefits = await this.prisma.userBenefit.findMany({
      where: { walletCardId: card.id },
      select: { id: true, name: true, kind: true, enabled: true, period: true, periodMonths: true, basis: true, windowStart: true, windowEnd: true, expiresOn: true, amountPerPeriodCents: true, notes: true, usages: { where: { status: 'CONFIRMED' }, select: { periodStart: true, amountCents: true } } },
    });
    const credits = benefits.filter((b) => b.enabled && (b.kind === 'CREDIT' || b.kind === 'MEMBERSHIP') && b.amountPerPeriodCents > 0);
    const statuses = await this.prisma.eliteStatus.findMany({ where: { userId, profileId: memberId }, select: { programName: true, level: true } });
    const clubs = await this.prisma.membership.findMany({ where: { userId, profileId: memberId, kind: 'AIRLINE_CLUB' }, select: { id: true, name: true, notes: true, expiresAt: true } });
    const taken = new Set<string>();
    const money = (c: number) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
    const keyOf = (it: TrackerItem) => `${it.kind}:${it.name.toLowerCase().replace(/[^a-z0-9+]+/g, '-')}`.slice(0, 100);
    type Op =
      | { t: 'none' }
      | { t: 'usage'; benefitId: string; periodStart: Date; cents: number }
      | { t: 'create'; period: BenefitPeriodName; periodMonths: number; amountCents: number; usedCents: number }
      | { t: 'status'; program: string; programId: string | null; level: string; kind: 'AIRLINE' | 'HOTEL' | 'RENTAL_CAR' | 'CRUISE' | 'CARD' }
      | { t: 'membership'; id: string | null; notes: string; until: Date | null }
      | { t: 'tracker'; id: string | null; notes: string };
    type Action = 'UPDATE' | 'UP_TO_DATE' | 'CREATE' | 'NOT_SAVED' | 'SAVE_STATUS' | 'SAVE_VISITS' | 'SAVE_SPEND';
    const out: Array<ReturnType<typeof shown> & { key: string; action: Action; note: string | null; target: string | null; benefit: { id: string; name: string; periodStart?: Date; period?: string } | null; recordedCents: number | null; addCents: number; op: Op }> = [];
    function shown(it: TrackerItem) {
      return { name: it.name, kind: it.kind, status: it.status, usedCents: it.usedCents, totalCents: it.totalCents, remainingCents: it.remainingCents, periodUsedCents: it.periodUsedCents, periodLabel: it.periodLabel, yearUsedCents: it.yearUsedCents, periodCapCents: it.periodCapCents, annualCapCents: it.annualCapCents, visitsLeft: it.visitsLeft ?? null, visitsTotal: it.visitsTotal ?? null, untilDate: it.untilDate ?? null, statusProgram: it.statusProgram ?? null, statusLevel: it.statusLevel ?? null, line: it.line };
    }
    const push = (it: TrackerItem, action: Action, op: Op, extra: Partial<{ note: string | null; target: string | null; benefit: { id: string; name: string; periodStart?: Date; period?: string } | null; recordedCents: number | null; addCents: number; usedCents: number | null; totalCents: number | null }> = {}) =>
      out.push({ ...shown(it), key: keyOf(it), action, op, note: null, target: null, benefit: null, recordedCents: null, addCents: 0, ...extra });

    for (const it of items) {
      if (it.kind === 'STATUS') {
        if (!it.statusProgram || !it.statusLevel) {
          push(it, 'NOT_SAVED', { t: 'none' }, { note: 'The program and level could not be told apart.' });
          continue;
        }
        const first = it.statusProgram.split(/\s+/)[0].toLowerCase();
        const have = statuses.find((x) => x.programName.toLowerCase().includes(first));
        if (have) {
          push(it, 'UP_TO_DATE', { t: 'none' }, { note: `Already tracked in Loyalty · Status: ${have.programName} ${have.level}.`, target: 'Loyalty · Status' });
          continue;
        }
        const program = await this.prisma.loyaltyProgram.findFirst({ where: { name: { contains: it.statusProgram.split(/\s+/)[0], mode: 'insensitive' } }, select: { id: true, name: true, kind: true } });
        const kind = statusKind(program?.kind ?? null, it.statusProgram);
        push(it, 'SAVE_STATUS', { t: 'status', program: program?.name ?? it.statusProgram, programId: program?.id ?? null, level: it.statusLevel, kind }, { target: 'Loyalty · Status', note: `${program?.name ?? it.statusProgram} ${it.statusLevel}` });
        continue;
      }
      if (it.kind === 'VISITS') {
        const notes = `${it.visitsLeft ?? '?'} of ${it.visitsTotal ?? '?'} visits left${it.untilDate ? ` through ${it.untilDate}` : ''} (from the card's benefits page)`;
        const until = it.untilDate ? new Date(`${it.untilDate}T00:00:00Z`) : null;
        const have = clubs.find((c) => c.name.toLowerCase() === it.name.toLowerCase());
        if (have && have.notes === notes && (have.expiresAt?.getTime() ?? null) === (until?.getTime() ?? null)) push(it, 'UP_TO_DATE', { t: 'none' }, { target: 'Memberships · Lounge', note: notes });
        else push(it, 'SAVE_VISITS', { t: 'membership', id: have?.id ?? null, notes, until }, { target: 'Memberships · Lounge', note: notes });
        continue;
      }
      if (it.kind === 'SPEND_THRESHOLD') {
        const notes = `Spend progress: ${money(it.usedCents ?? 0)} of ${it.spendTargetCents != null ? money(it.spendTargetCents) : '?'} spent${it.untilDate ? ` by ${it.untilDate}` : ''} (from the card's benefits page)`;
        const have = benefits.find((b) => b.name.toLowerCase() === it.name.toLowerCase());
        if (have && have.notes === notes) push(it, 'UP_TO_DATE', { t: 'none' }, { target: 'Card benefit', note: notes });
        else push(it, 'SAVE_SPEND', { t: 'tracker', id: have?.id ?? null, notes }, { target: 'Card benefit', note: notes });
        continue;
      }
      // a credit
      const b = matchBenefit(it, credits.filter((c) => !taken.has(c.id)));
      if (b) {
        taken.add(b.id);
        const w = periodContaining(b, card.approvedAt, now);
        const recorded = b.usages.filter((u) => u.periodStart.getTime() === w.start.getTime()).reduce((n, u) => n + u.amountCents, 0);
        const used = usedFromTracker(it, b.amountPerPeriodCents, b.period);
        const benefit = { id: b.id, name: b.name, periodStart: w.start, period: b.period };
        if (used == null) push(it, 'NOT_SAVED', { t: 'none' }, { benefit, usedCents: null, totalCents: b.amountPerPeriodCents, recordedCents: recorded, note: `The page counts ${it.periodUnit ? `${it.periodUnit.toLowerCase()}s` : 'a different period'}; PointWise tracks this credit ${b.period.toLowerCase()}.` });
        else if (used > recorded) push(it, 'UPDATE', { t: 'usage', benefitId: b.id, periodStart: w.start, cents: used - recorded }, { benefit, usedCents: used, totalCents: b.amountPerPeriodCents, recordedCents: recorded, addCents: used - recorded });
        else push(it, 'UP_TO_DATE', { t: 'none' }, { benefit, usedCents: used, totalCents: b.amountPerPeriodCents, recordedCents: recorded });
        continue;
      }
      // not in PointWise: a new benefit from the page's cap and period
      const sameName = benefits.find((x) => x.name.toLowerCase() === it.name.toLowerCase());
      if (sameName) {
        push(it, 'NOT_SAVED', { t: 'none' }, { note: `${sameName.name} is turned off for this card in PointWise.` });
        continue;
      }
      const unit = it.periodCapCents && it.periodUnit && it.periodUnit !== 'YEAR' ? it.periodUnit : null;
      const period: BenefitPeriodName | null = unit ? ({ MONTH: 'MONTHLY', QUARTER: 'QUARTERLY', HALF: 'SEMIANNUAL' } as const)[unit] : it.annualCapCents ? 'ANNUAL' : null;
      const amountCents = unit ? it.periodCapCents! : (it.annualCapCents ?? 0);
      if (!period || !amountCents) {
        push(it, 'NOT_SAVED', { t: 'none' }, { note: 'The page shows no amount for this credit, so it cannot be added.' });
        continue;
      }
      const usedNow = usedFromTracker(it, amountCents, period) ?? 0;
      push(it, 'CREATE', { t: 'create', period, periodMonths: { MONTHLY: 1, QUARTERLY: 3, SEMIANNUAL: 6, ANNUAL: 12 }[period as 'MONTHLY'] ?? 12, amountCents, usedCents: usedNow }, { note: `New benefit: ${money(amountCents)} ${period.toLowerCase()}`, target: 'Card benefit', usedCents: usedNow, totalCents: amountCents, addCents: usedNow });
    }
    return out;
  }
}

/** The kind of an elite status: the loyalty program's kind, else from its name. */
function statusKind(kind: string | null, program: string): 'AIRLINE' | 'HOTEL' | 'RENTAL_CAR' | 'CRUISE' | 'CARD' {
  if (kind === 'HOTEL' || kind === 'AIRLINE' || kind === 'RENTAL_CAR' || kind === 'CRUISE') return kind;
  const p = program.toLowerCase();
  if (/marriott|bonvoy|hilton|hyatt|ihg|wyndham|choice|accor|radisson|best western|leaders club/.test(p)) return 'HOTEL';
  if (/hertz|avis|national|enterprise|sixt|budget|alamo/.test(p)) return 'RENTAL_CAR';
  if (/delta|united|american airlines|aadvantage|alaska|southwest|jetblue|air canada|british airways|flying blue|skymiles/.test(p)) return 'AIRLINE';
  if (/cruise|carnival|royal caribbean|norwegian/.test(p)) return 'CRUISE';
  return 'CARD';
}

export interface ManualCreditsInput {
  householdMemberId: string;
  walletCardId: string;
  /** used this period, in total, per credit */
  entries: Array<{ benefitId: string; usedCents: number; fromPage?: boolean }>;
  pageHash?: string;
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
  /** when the extension read the page (ISO) */
  capturedAt?: string;
  preview?: boolean;
  confirmMember?: boolean;
  /** the captured tab's path (no query string), for the hint */
  pagePath?: string;
  /** what the extension read: frames, shadow roots, collapsed sections (counts only) */
  pageFacts?: Record<string, number>;
  /** item keys the member unticked in the preview: not saved */
  skip?: string[];
}
