import { BadRequestException, Body, ConflictException, Controller, Get, Header, Injectable, Logger, Module, Param, ParseUUIDPipe, Post, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Prisma, Profile } from '@prisma/client';
import { IsString, IsUrl, MaxLength } from 'class-validator';
import type { Response } from 'express';
import { AuthUser, CurrentUser, Public } from '../common/decorators';
import { PrismaService } from '../common/prisma.service';
import { ImportIssue, norm, Sheet } from '../domain/import';
import {
  CASH_PROGRAMS,
  CatalogProgram,
  cashbackKey,
  alreadyTracked,
  certKey,
  classifyAccount,
  creditKey,
  duplicatesWithin,
  ExistingAccount,
  googleSheetCsvUrl,
  matchProgram,
  ownerResolver,
  parseLoyaltyWorkbook,
  ParsedCashback,
  ParsedCertificate,
  ParsedCredit,
  ParsedProgram,
  ParsedTrip,
  ParsedStatus,
  membershipKey,
  membershipKindOf,
  MembershipKind,
  programRowKey,
  RowResult,
  sheetsFromCsv,
  statusKey,
} from '../domain/loyalty-import';
import { MAX_UPLOAD_BYTES, readUpload } from '../portfolio/imports';
import { HouseholdsModule, HouseholdsService } from '../portfolio/households';
import { LoyaltyCoreModule } from './loyalty.module';
import { LoyaltyService } from './loyalty.service';
import { buildTemplateWorkbook } from './loyalty-workbook';
import { creditTerms } from '../domain/loyalty-credits';

/** What a loyalty import row stores between preview and commit. */
type Target =
  | { to: 'PROGRAM'; code: string; name: string; kind: string }
  | { to: 'CURRENCY'; code: string; name: string }
  | { to: 'CASHBACK_SITE'; code: string; name: string }
  | { to: 'CUSTOM'; name: string; kind: string };

interface TripRow {
  parsed: ParsedTrip;
}

interface ProgramRow {
  parsed: ParsedProgram;
  target: Target;
  existingId: string | null;
}
interface CertRow {
  parsed: ParsedCertificate;
  programCode: string | null;
}
interface StatusRow {
  parsed: ParsedStatus;
  programCode: string | null;
  existingId: string | null;
}
interface CreditRow {
  parsed: ParsedCredit;
  programCode: string | null;
  existingId: string | null;
}
/** A cash-back site's balance, or (no site) a card's cash back kept as a cash balance account (1 unit = 1 cent). */
interface MembershipRow {
  parsed: ParsedProgram;
  kind: MembershipKind;
  existingId: string | null;
  /** the same membership imported earlier as a points account (0 points, no registry program): removed on commit */
  moveFromAccountId: string | null;
}
interface CashRow {
  parsed: ParsedCashback;
  siteCode: string | null;
  existingId?: string | null;
}

export const LOYALTY_KINDS = ['LOYALTY', 'MEMBERSHIP', 'CERTIFICATE', 'CREDIT', 'STATUS', 'CASHBACK', 'TRIP'] as const;
/** How a row is named in messages: its sheet and spreadsheet row. */
const label = (sheet: string, row: number) => `${sheet} row ${row}`;
const money = (cents: number | null | undefined) => `$${((cents ?? 0) / 100).toFixed(2)}`;
/** said on a row whose Account Number was a sign-in e-mail */
const EMAIL_NOTE = ' · the e-mail in Account Number is not kept';
const MEMBERSHIP_LABEL: Record<MembershipKind, string> = { CLEAR: 'CLEAR', TSA_PRECHECK: 'TSA PreCheck', GLOBAL_ENTRY: 'Global Entry', NEXUS: 'NEXUS', SENTRI: 'SENTRI', PASSPORT: 'Passport', PRIORITY_PASS: 'Priority Pass', DRAGONPASS: 'DragonPass', AIRLINE_CLUB: 'Airline club', HOTEL: 'Hotel membership', OTHER: 'Other' };
const day = (d: Date | null | undefined) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const SHEET_HOSTS = /^(docs\.google\.com|[a-z0-9-]+\.googleusercontent\.com)$/;
const FETCH_TIMEOUT_MS = 10_000;

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : undefined);
const revive = <T>(v: unknown): T =>
  JSON.parse(JSON.stringify(v), (_k, x) => (typeof x === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(x) ? new Date(x) : x)) as T;

/**
 * Loyalty Membership Tracker import: Excel, CSV or a Google Sheet, previewed before anything changes, with duplicate
 * detection against what the household already tracks. Balances go through the loyalty funnel (source MANUAL: a
 * spreadsheet is what the member typed), so an imported number never silently replaces a fresher one from email.
 */
@Injectable()
export class LoyaltyImportService {
  private readonly logger = new Logger(LoyaltyImportService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly households: HouseholdsService,
    private readonly loyalty: LoyaltyService,
  ) {}

  async catalog(): Promise<CatalogProgram[]> {
    const [programs, currencies, sites] = await Promise.all([
      this.prisma.loyaltyProgram.findMany({ where: { isActive: true }, select: { id: true, code: true, name: true, kind: true } }),
      this.prisma.rewardCurrency.findMany({ where: { isCash: false }, select: { id: true, code: true, name: true } }),
      this.prisma.cashbackSite.findMany({ where: { isActive: true }, select: { id: true, code: true, name: true } }),
    ]);
    return [...programs.map((p) => ({ ...p, kind: p.kind as string })), ...currencies.map((c) => ({ ...c, kind: 'CURRENCY' })), ...sites.map((s) => ({ ...s, kind: 'CASHBACK_SITE' }))];
  }

  /** Parse a file into a PREVIEW job. */
  async previewFile(userId: string, file: { buffer: Buffer; originalname: string; size: number } | undefined) {
    if (!file) throw new BadRequestException('Attach a file in the "file" field');
    if (file.size > MAX_UPLOAD_BYTES) throw new BadRequestException('File is larger than 5 MB');
    const sheets = await readUpload(file.buffer, file.originalname);
    return this.preview(userId, sheets, file.originalname, /\.(csv|txt)$/i.test(file.originalname) ? 'CSV' : 'SPREADSHEET');
  }

  /** Read a Google Sheet through its CSV export (a link anyone can open, or "Publish to the web"). */
  async previewSheetUrl(userId: string, url: string, fetcher: typeof fetch = fetch) {
    const csvUrl = googleSheetCsvUrl(url);
    if (!csvUrl) throw new BadRequestException('Paste a Google Sheets link (https://docs.google.com/spreadsheets/…)');
    const csv = await this.fetchCsv(csvUrl, fetcher);
    return this.preview(userId, sheetsFromCsv('Google Sheet', csv), 'Google Sheet', 'CSV');
  }

  /** Follows at most three redirects, only between Google's own hosts; stops at 5 MB. The URL is never logged. */
  async fetchCsv(start: string, fetcher: typeof fetch): Promise<string> {
    let url = start;
    for (let hop = 0; hop < 4; hop++) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
      let r: globalThis.Response;
      try {
        r = await fetcher(url, { redirect: 'manual', signal: ctl.signal, headers: { accept: 'text/csv,text/plain' } });
      } catch {
        throw new BadRequestException('Could not reach Google Sheets. Check the link, or download the sheet as .xlsx and upload it.');
      } finally {
        clearTimeout(timer);
      }
      if (r.status >= 300 && r.status < 400) {
        const next = r.headers.get('location');
        const target = next ? new URL(next, url) : null;
        if (!target || target.protocol !== 'https:' || !SHEET_HOSTS.test(target.hostname)) throw new BadRequestException('Google Sheets sent the request somewhere else; download the sheet as .xlsx instead.');
        url = target.toString();
        continue;
      }
      if (r.status === 401 || r.status === 403 || r.status === 404) throw new BadRequestException('That sheet is not shared. Set it to "Anyone with the link can view" or use File → Share → Publish to the web → CSV, or download it as .xlsx.');
      if (!r.ok) throw new BadRequestException(`Google Sheets answered ${r.status}`);
      const type = r.headers.get('content-type') ?? '';
      if (/html/i.test(type)) throw new BadRequestException('That link opened a sign-in page, so the sheet is private. Publish it as CSV, share it with "anyone with the link", or download it as .xlsx.');
      const len = Number(r.headers.get('content-length') ?? 0);
      if (len > MAX_UPLOAD_BYTES) throw new BadRequestException('The sheet is larger than 5 MB');
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > MAX_UPLOAD_BYTES) throw new BadRequestException('The sheet is larger than 5 MB');
      return buf.toString('utf8');
    }
    throw new BadRequestException('Too many redirects from Google Sheets');
  }

  async preview(userId: string, sheets: Sheet[], fileName: string, source: 'CSV' | 'SPREADSHEET') {
    const [members, catalog, accounts, certs, statuses, cashback, memberships] = await Promise.all([
      this.households.members(userId),
      this.catalog(),
      this.loyalty.accounts(userId),
      this.prisma.loyaltyCertificate.findMany({ where: { userId }, select: { id: true, name: true, category: true, subtype: true, status: true, valueCents: true, expiresAt: true, restrictions: true, programName: true, program: { select: { name: true } }, profile: { select: { nickname: true } } } }),
      this.prisma.eliteStatus.findMany({ where: { userId }, select: { id: true, programName: true, level: true, expiresAt: true, profile: { select: { nickname: true } } }, orderBy: { createdAt: 'desc' } }),
      this.prisma.userCashbackAccount.findMany({ where: { userId }, select: { balanceCents: true, pendingCents: true, site: { select: { code: true, name: true } }, profile: { select: { nickname: true } } } }),
      this.prisma.membership.findMany({ where: { userId }, select: { id: true, kind: true, name: true, expiresAt: true, memberLast4: true, notes: true, profile: { select: { nickname: true } } } }),
    ]);
    const primary = members.find((m) => m.isPrimary) as Profile;
    const parsed = parseLoyaltyWorkbook(sheets, primary.nickname);
    // "Me", the primary member's name, a role word ("Spouse") and the name it stands for all resolve to one person
    const resolve = ownerResolver(
      [...parsed.programs, ...parsed.certificates, ...parsed.credits, ...parsed.statuses, ...parsed.cashback, ...parsed.trips],
      members.map((m) => ({ nickname: m.nickname, relationship: m.relationship, isPrimary: m.isPrimary })),
    );
    const own = <T extends { owner: string; relationship: ParsedProgram['relationship'] }>(r: T): T => {
      const { owner, relationship } = resolve(r.owner, r.relationship);
      return { ...r, owner, relationship };
    };
    const errors = new Map<string, ImportIssue[]>();
    for (const i of parsed.issues) errors.set(`${i.sheet}:${i.row}`, [...(errors.get(`${i.sheet}:${i.row}`) ?? []), i]);
    // "Child" in a family with several children: refused, so it never becomes a new member called "Child"
    for (const r of [...parsed.programs, ...parsed.certificates, ...parsed.credits, ...parsed.statuses, ...parsed.cashback, ...parsed.trips]) {
      const who = resolve(r.owner, r.relationship);
      if (!who.ambiguous) continue;
      const names = who.ambiguous.length > 1 ? `${who.ambiguous.slice(0, -1).join(', ')} or ${who.ambiguous[who.ambiguous.length - 1]}` : who.ambiguous[0];
      const i: ImportIssue = { sheet: r.sheet, row: r.rowNumber, severity: 'ERROR', message: `"${r.owner}" could be ${names}: write the person's name as the owner` };
      errors.set(`${r.sheet}:${r.rowNumber}`, [...(errors.get(`${r.sheet}:${r.rowNumber}`) ?? []), i]);
    }
    const errorOf = (sheet: string, row: number) => (errors.get(`${sheet}:${row}`) ?? []).filter((e) => e.severity === 'ERROR');
    const errText = (sheet: string, row: number) => errorOf(sheet, row).map((e) => e.message).join('; ');

    const existingAccounts: ExistingAccount[] = accounts.map((a) => ({ id: a.id, owner: a.member, programKey: a.programCode ?? `CUSTOM:${norm(a.programName)}`, accountLast4: a.accountLast4, balance: a.balance, statusLevel: a.statusLevel, expiresAt: a.expiresAt }));
    const rows: Prisma.ImportRowCreateManyJobInput[] = [];
    const push = (kind: (typeof LOYALTY_KINDS)[number], rowNumber: number, data: unknown, result: RowResult | 'SKIPPED', message: string, matchedId: string | null = null) =>
      rows.push({ kind, rowNumber, data: JSON.parse(JSON.stringify(data)) as Prisma.InputJsonValue, result, message: message.slice(0, 500), matchedId });
    const sameAs = (r: { sheet: string; rowNumber: number }) => `same as ${label(r.sheet, r.rowNumber)}`;

    // programs; cash-back sites listed on the programs sheet become cash-back balances
    const extraCash: ParsedCashback[] = [];
    const firstOf = new Map<string, ParsedProgram>();
    const firstMembership = new Map<string, ParsedProgram>();
    const movedAccounts = new Set<string>();
    for (const p of parsed.programs.map(own)) {
      const errs = errText(p.sheet, p.rowNumber);
      // Program Type = Membership (Global Entry, a passport, Priority Pass…): a membership, shown under Status &
      // Memberships, not a points account
      const kind = membershipKindOf(p.programName, p.type);
      if (kind) {
        const key = membershipKey({ owner: p.owner, kind, name: p.programName });
        const dupe = firstMembership.get(key);
        if (!dupe) firstMembership.set(key, p);
        const mine = memberships.filter((m) => norm(m.profile.nickname) === norm(p.owner) && m.kind === kind);
        // the same name, else the one of that kind ("U.S. Passport" for "Passport"), except for Other
        const cur = mine.find((m) => norm(m.name) === norm(p.programName)) ?? (kind !== 'OTHER' && mine.length === 1 ? mine[0] : undefined);
        // imported before as a points account (0 points, a custom program of this name): moved, not left behind
        const stray = accounts.find((a) => !a.programCode && norm(a.programName) === norm(p.programName) && norm(a.member) === norm(p.owner) && a.balance === 0 && !movedAccounts.has(a.id));
        if (stray && !dupe) movedAccounts.add(stray.id);
        const last4 = p.accountLast4 && !cur?.memberLast4 ? p.accountLast4 : null;
        const same = !!cur && (p.expiresAt == null || day(cur.expiresAt) === day(p.expiresAt)) && !last4;
        const move = stray && !dupe ? ' · moves it from Loyalty programs to Memberships' : '';
        const result: RowResult = errs ? 'ERROR' : dupe ? 'DUPLICATE' : same && !move ? 'DUPLICATE' : cur || (same && move) ? 'UPDATE' : 'NEW';
        const label = MEMBERSHIP_LABEL[kind];
        const message =
          errs ||
          (dupe
            ? sameAs(dupe)
            : cur
              ? `${same ? 'already tracked' : p.expiresAt && day(cur.expiresAt) !== day(p.expiresAt) ? `updates the expiry (${day(cur.expiresAt) ?? 'none'} → ${day(p.expiresAt)})` : 'adds the member number'} · ${label}${move}`
              : `new membership · ${label}${move}`) + (p.emailInAccount ? EMAIL_NOTE : '');
        push('MEMBERSHIP', p.rowNumber, { parsed: p, kind, existingId: cur?.id ?? null, moveFromAccountId: stray && !dupe ? stray.id : null } satisfies MembershipRow, result, message, cur?.id ?? null);
        continue;
      }
      const hit = matchProgram(p.programName, p.type, catalog);
      if (hit?.entry.kind === 'CASHBACK_SITE') {
        extraCash.push({ sheet: p.sheet, rowNumber: p.rowNumber, owner: p.owner, relationship: p.relationship, merchant: hit.entry.name, balanceCents: p.cashCents ?? p.balance * 100, pendingCents: 0, lifetimeCents: null, expiresAt: p.expiresAt, ...(p.emailInAccount && { emailInAccount: true }) });
        continue;
      }
      const target: Target = !hit
        ? { to: 'CUSTOM', name: p.programName, kind: ({ CARD_REWARDS: 'OTHER', CASHBACK: 'SHOPPING' } as Record<string, string>)[p.type] ?? p.type }
        : hit.entry.kind === 'CURRENCY'
          ? { to: 'CURRENCY', code: hit.entry.code, name: hit.entry.name }
          : { to: 'PROGRAM', code: hit.entry.code, name: hit.entry.name, kind: hit.entry.kind };
      const balance = target.to === 'PROGRAM' && CASH_PROGRAMS.has(target.code) ? p.cashCents ?? p.balance : p.balance;
      const row = { ...p, balance };
      const programKey = target.to === 'CUSTOM' ? `CUSTOM:${norm(target.name)}` : target.code;
      const cls = classifyAccount(row, programKey, existingAccounts);
      // within the file: one account per person, program (its registry code) and last 4
      const key = programRowKey(p.owner, programKey, p.accountLast4);
      const dupe = firstOf.get(key);
      if (!dupe) firstOf.set(key, p);
      const result: RowResult = errs ? 'ERROR' : dupe ? 'DUPLICATE' : cls.result;
      const where = target.to === 'CUSTOM' ? 'custom program' : target.name;
      const message = errs || (dupe ? sameAs(dupe) : `${cls.reason} · ${where}${p.emailInAccount ? EMAIL_NOTE : ''}`);
      push('LOYALTY', p.rowNumber, { parsed: row, target, existingId: cls.match?.id ?? null } satisfies ProgramRow, result, message, cls.match?.id ?? null);
    }

    // a certificate is its person, program (as the registry names it), type and expiry; two that differ only in their
    // restrictions (an anniversary night from each of two cards) are two
    const certRows = parsed.certificates.map(own);
    const certProgram = new Map(certRows.map((c) => [c, matchProgram(c.program, null, catalog)?.entry.name ?? c.program]));
    const certDupes = duplicatesWithin(certRows.filter((c) => c.quantity > 0), (c) => `${certKey({ ...c, program: certProgram.get(c) as string })}|${norm(c.restrictions ?? '')}`);
    const certHave = alreadyTracked(
      certRows.filter((c) => c.quantity > 0 && !certDupes.has(c)),
      certs,
      // one added by hand without a program matches on the rest
      (c) => [certKey({ ...c, program: certProgram.get(c) as string }), certKey(c), certKey({ ...c, program: '' })],
      (c) => certKey({ owner: c.profile.nickname, program: c.program?.name ?? c.programName ?? '', name: c.name, expiresAt: c.expiresAt }),
      (c) => norm(c.restrictions ?? ''),
      (c) => norm(c.restrictions ?? ''),
    );
    for (const c of certRows) {
      const errs = errText(c.sheet, c.rowNumber);
      const hit = matchProgram(c.program, null, catalog);
      const programCode = hit && hit.entry.kind !== 'CURRENCY' && hit.entry.kind !== 'CASHBACK_SITE' ? hit.entry.code : null;
      const dupe = certDupes.get(c);
      const have = certHave.has(c);
      if (!errs && c.quantity === 0) {
        push('CERTIFICATE', c.rowNumber, { parsed: c, programCode } satisfies CertRow, 'SKIPPED', 'quantity 0: none held yet, so nothing to track');
        continue;
      }
      const result: RowResult = errs ? 'ERROR' : dupe || have ? 'DUPLICATE' : 'NEW';
      const message = errs || (dupe ? sameAs(dupe) : have ? 'already tracked' : `new ${c.category.toLowerCase().replace('_', ' ')}`);
      push('CERTIFICATE', c.rowNumber, { parsed: c, programCode } satisfies CertRow, result, message);
    }

    // credits: travel credits with a cash value (the same record as a travel credit added by hand); the card it comes
    // from is kept as the subtype, so TravelBank cash from two cards is two credits
    const creditRows = parsed.credits.map(own);
    const creditDupes = duplicatesWithin(creditRows, creditKey);
    const creditsHave = certs.filter((c) => c.category === 'TRAVEL_CREDIT');
    for (const c of creditRows) {
      const errs = errText(c.sheet, c.rowNumber);
      const hit = matchProgram(c.program, null, catalog);
      const programCode = hit && hit.entry.kind !== 'CURRENCY' && hit.entry.kind !== 'CASHBACK_SITE' ? hit.entry.code : null;
      const progs = [norm(c.program), norm(hit?.entry.name ?? c.program)];
      const cur = creditsHave.find((x) => norm(x.profile.nickname) === norm(c.owner) && norm(x.name) === norm(c.creditType) && norm(x.subtype ?? '') === norm(c.source ?? '') && progs.includes(norm(x.program?.name ?? x.programName ?? c.program)));
      const same = !!cur && (cur.valueCents ?? 0) === (c.balanceCents ?? 0) && cur.status === c.status && (c.expiresAt == null || day(cur.expiresAt) === day(c.expiresAt));
      const dupe = creditDupes.get(c);
      const result: RowResult = errs ? 'ERROR' : dupe || same ? 'DUPLICATE' : cur ? 'UPDATE' : 'NEW';
      const message = errs || (dupe ? sameAs(dupe) : same ? 'already tracked' : cur ? `updates the balance (${money(cur.valueCents)} → ${money(c.balanceCents)})` : `new credit${c.source ? ` from ${c.source}` : ''}${c.balanceCents != null ? `, ${money(c.balanceCents)}` : ''}`);
      push('CREDIT', c.rowNumber, { parsed: c, programCode, existingId: cur && !same ? cur.id : null } satisfies CreditRow, result, message, cur?.id ?? null);
    }

    const statusRows = parsed.statuses.map(own);
    const statusDupes = duplicatesWithin(statusRows, statusKey);
    for (const s of statusRows) {
      const errs = errText(s.sheet, s.rowNumber);
      const hit = matchProgram(s.program, null, catalog);
      const programCode = hit && hit.entry.kind !== 'CURRENCY' && hit.entry.kind !== 'CASHBACK_SITE' ? hit.entry.code : null;
      const prog = hit?.entry.name ?? s.program;
      // the newest row per member and program is the current status
      const cur = statuses.find((x) => norm(x.profile.nickname) === norm(s.owner) && (norm(x.programName) === norm(prog) || norm(x.programName) === norm(s.program)));
      const same = cur && norm(cur.level) === norm(s.level) && (s.expiresAt == null || day(cur.expiresAt) === day(s.expiresAt));
      const dupe = statusDupes.get(s);
      const result: RowResult = errs ? 'ERROR' : dupe || same ? 'DUPLICATE' : cur ? 'UPDATE' : 'NEW';
      const message = errs || (dupe ? sameAs(dupe) : same ? 'already tracked' : cur ? `updates ${cur.level} → ${s.level}` : 'new status');
      push('STATUS', s.rowNumber, { parsed: { ...s, program: prog }, programCode, existingId: cur && !same ? cur.id : null } satisfies StatusRow, result, message, cur?.id ?? null);
    }

    const allCash = [...parsed.cashback.map(own), ...extraCash];
    const cashDupes = duplicatesWithin(allCash, cashbackKey);
    for (const c of allCash) {
      const errs = errText(c.sheet, c.rowNumber);
      const hit = matchProgram(c.merchant, 'CASHBACK', catalog);
      const siteCode = hit?.entry.kind === 'CASHBACK_SITE' ? hit.entry.code : null;
      const dupe = cashDupes.get(c);
      if (siteCode) {
        const cur = cashback.find((x) => x.site.code === siteCode && norm(x.profile.nickname) === norm(c.owner));
        const same = cur && cur.balanceCents === c.balanceCents && cur.pendingCents === c.pendingCents;
        const result: RowResult = errs ? 'ERROR' : dupe || same ? 'DUPLICATE' : cur ? 'UPDATE' : 'NEW';
        const message = errs || `${dupe ? sameAs(dupe) : same ? 'already tracked' : `${hit?.entry.name} balance`}${c.emailInAccount ? EMAIL_NOTE : ''}`;
        push('CASHBACK', c.rowNumber, { parsed: c, siteCode } satisfies CashRow, result, message);
        continue;
      }
      // a card's cash back (Discover it, Blue Cash Everyday): a cash balance account of that name, in cents
      const cls = classifyAccount({ owner: c.owner, accountLast4: null, balance: c.balanceCents, statusLevel: null, expiresAt: c.expiresAt }, `CUSTOM:${norm(c.merchant)}`, existingAccounts);
      const result: RowResult = errs ? 'ERROR' : dupe ? 'DUPLICATE' : cls.result;
      const message =
        errs ||
        (dupe
          ? sameAs(dupe)
          : cls.result === 'NEW'
            ? `new cash balance, ${money(c.balanceCents)}`
            : cls.result === 'DUPLICATE'
              ? 'already tracked'
              : `updates the cash balance (${money(cls.match?.balance)} → ${money(c.balanceCents)})`);
      push('CASHBACK', c.rowNumber, { parsed: c, siteCode: null, existingId: cls.match?.id ?? null } satisfies CashRow, result, message, cls.match?.id ?? null);
    }

    // trips: the same trip (owner, what, start date) already in Trips, or twice in the file, is a duplicate
    const trips = await this.prisma.itinerary.findMany({ where: { userId }, select: { title: true, startAt: true, profile: { select: { nickname: true } } } });
    const tripKey = (t: { owner: string; title: string; startAt: Date }) => `${norm(t.owner)}|${norm(t.title)}|${day(t.startAt)}`;
    const tripRows = parsed.trips.map(own);
    const tripDupes = duplicatesWithin(tripRows, tripKey);
    for (const t of tripRows) {
      const errs = errText(t.sheet, t.rowNumber);
      const dupe = tripDupes.get(t);
      const known = trips.some((x) => tripKey({ owner: x.profile?.nickname ?? t.owner, title: x.title, startAt: x.startAt }) === tripKey(t));
      const result: RowResult = errs ? 'ERROR' : dupe || known ? 'DUPLICATE' : 'NEW';
      push('TRIP', t.rowNumber, { parsed: t } satisfies TripRow, result, errs || (dupe ? sameAs(dupe) : known ? 'already in Trips' : 'new trip'));
    }

    const count = (kind: string) => {
      const of = rows.filter((r) => r.kind === kind);
      return { NEW: of.filter((r) => r.result === 'NEW').length, UPDATE: of.filter((r) => r.result === 'UPDATE').length, DUPLICATE: of.filter((r) => r.result === 'DUPLICATE').length, ERROR: of.filter((r) => r.result === 'ERROR').length, SKIPPED: of.filter((r) => r.result === 'SKIPPED').length };
    };
    // the people the import would add rows for (a refused row adds no one)
    const owners = [...new Set(rows.filter((r) => r.result !== 'ERROR').map((r) => (r.data as unknown as { parsed: { owner: string } }).parsed.owner))];
    const summary = {
      kind: 'LOYALTY',
      owners,
      newMembers: owners.filter((o) => !members.some((m) => norm(m.nickname) === norm(o))),
      sheetsRead: parsed.sheetsRead,
      programs: count('LOYALTY'),
      memberships: count('MEMBERSHIP'),
      certificates: count('CERTIFICATE'),
      credits: count('CREDIT'),
      statuses: count('STATUS'),
      cashback: count('CASHBACK'),
      trips: count('TRIP'),
    };
    const job = await this.prisma.cardImportJob.create({
      data: {
        userId,
        source,
        fileName: fileName.slice(0, 200),
        summary,
        errors: parsed.issues as unknown as Prisma.InputJsonValue,
        status: parsed.sheetsRead.length ? 'PREVIEW' : 'FAILED',
        rows: { createMany: { data: rows } },
      },
    });
    return this.get(userId, job.id);
  }

  async get(userId: string, id: string) {
    const job = await this.prisma.cardImportJob.findUnique({ where: { id }, include: { rows: { orderBy: [{ kind: 'asc' }, { rowNumber: 'asc' }] } } });
    if (!job || job.userId !== userId || (job.summary as { kind?: string }).kind !== 'LOYALTY') throw new BadRequestException('Loyalty import not found');
    return job;
  }

  /** Members for the owners named in the file (new names become household members, which needs Pro). */
  private async membersFor(userId: string, rows: Array<{ parsed: { owner: string; relationship: string | null } }>): Promise<Map<string, Profile>> {
    const members = await this.households.members(userId);
    const out = new Map<string, Profile>();
    // the relationship any of the owner's rows states ("Spouse" may be on only one sheet)
    const stated = new Map<string, string>();
    for (const r of rows) if (r.parsed.relationship && !stated.has(norm(r.parsed.owner))) stated.set(norm(r.parsed.owner), r.parsed.relationship);
    for (const r of rows) {
      const key = norm(r.parsed.owner);
      if (out.has(key)) continue;
      const relationship = stated.get(key) ?? null;
      let m = members.find((x) => norm(x.nickname) === key) ?? (relationship === 'SELF' ? members.find((x) => x.isPrimary) : undefined);
      if (!m) {
        const rel = (relationship && relationship !== 'SELF' ? relationship : 'OTHER') as Profile['relationship'];
        m = (await this.households.addMember(userId, { nickname: r.parsed.owner.slice(0, 40), relationship: rel })) as Profile;
        members.push(m);
      }
      out.set(key, m);
    }
    return out;
  }

  /** Apply a PREVIEW job. Rows are applied one by one; a row that fails is reported and the rest still go in. */
  async commit(userId: string, id: string, now = new Date()) {
    const job = await this.get(userId, id);
    if (job.status !== 'PREVIEW') throw new ConflictException(`Import is ${job.status.toLowerCase()}`);
    const claimed = await this.prisma.cardImportJob.updateMany({ where: { id, status: 'PREVIEW' }, data: { status: 'COMMITTED', committedAt: now } });
    if (claimed.count === 0) throw new ConflictException('Import was already committed');
    const todo = job.rows.filter((r) => r.result === 'NEW' || r.result === 'UPDATE').map((r) => ({ ...r, data: revive<{ parsed: { owner: string; relationship: string | null } }>(r.data) }));
    const res = { accountsCreated: 0, accountsUpdated: 0, membershipsCreated: 0, membershipsUpdated: 0, accountsMovedToMemberships: 0, certificatesCreated: 0, creditsCreated: 0, creditsUpdated: 0, statusesCreated: 0, statusesUpdated: 0, cashbackUpdated: 0, tripsCreated: 0, membersCreated: 0, failed: [] as Array<{ kind: string; row: number; message: string }> };
    const before = (await this.households.members(userId)).length;
    let memberFor: Map<string, Profile>;
    try {
      memberFor = await this.membersFor(userId, todo.map((r) => r.data));
    } catch (e) {
      await this.prisma.cardImportJob.update({ where: { id }, data: { status: 'PREVIEW', committedAt: null } });
      throw e;
    }
    res.membersCreated = (await this.households.members(userId)).length - before;

    for (const r of todo) {
      try {
        const member = memberFor.get(norm(r.data.parsed.owner)) as Profile;
        if (r.kind === 'LOYALTY') {
          const { parsed: p, target, existingId } = r.data as unknown as ProgramRow;
          // the edit form's settings, when the sheet has the columns
          const settings = {
            ...(p.archived != null && { archived: p.archived }),
            ...(p.doNotExpire != null && { doNotExpire: p.doNotExpire }),
            ...(p.updating === 'OFF' && { dontUpdate: true }),
            ...(p.updating === 'MANUAL' && { dontUpdate: false, backgroundUpdating: false }),
            ...(p.updating === 'BACKGROUND' && { dontUpdate: false, backgroundUpdating: true }),
            ...(p.goalPoints != null && { goalPoints: p.goalPoints }),
            ...(p.expiryRule && { expiryPolicyType: p.expiryRule.type as never, expiryPolicyMonths: p.expiryRule.months }),
          };
          if (existingId) {
            await this.loyalty.updateAccount(userId, existingId, {
              ...settings,
              balance: p.balance,
              ...(p.statusLevel && { statusLevel: p.statusLevel }),
              ...(p.statusExpiresAt && { statusDeadline: iso(p.statusExpiresAt) }),
              ...(p.expiresAt && { expiresAt: iso(p.expiresAt) }),
              ...(p.centsPerPoint != null && { customCentsPerPoint: p.centsPerPoint }),
              ...(p.lastActivityAt && { lastActivityAt: iso(p.lastActivityAt) }),
              ...(p.notes && { notes: p.notes }),
              active: p.active,
            });
            res.accountsUpdated++;
          } else {
            const created = await this.loyalty.createAccount(userId, {
              profileId: member.id,
              ...(target.to === 'PROGRAM' && { programCode: target.code }),
              ...(target.to === 'CURRENCY' && { currencyCode: target.code }),
              ...(target.to === 'CUSTOM' && { customName: target.name, customKind: target.kind as never }),
              ...(p.centsPerPoint != null && { customCentsPerPoint: p.centsPerPoint }),
              ...(p.accountLast4 && { accountNumber: p.accountLast4 }),
              balance: p.balance,
              statusLevel: p.statusLevel ?? undefined,
              statusDeadline: iso(p.statusExpiresAt),
              expiresAt: iso(p.expiresAt),
              ...(p.lastActivityAt && { lastActivityAt: iso(p.lastActivityAt) }),
              ...(p.notes && { notes: p.notes }),
              source: 'IMPORT',
              active: p.active,
            });
            if (Object.keys(settings).length) await this.loyalty.updateAccount(userId, created.id, settings);
            res.accountsCreated++;
          }
        } else if (r.kind === 'MEMBERSHIP') {
          const { parsed: p, kind, existingId, moveFromAccountId } = r.data as unknown as MembershipRow;
          if (existingId) {
            await this.prisma.membership.updateMany({
              where: { id: existingId, userId },
              data: { ...(p.expiresAt && { expiresAt: p.expiresAt }), ...(p.accountLast4 && { memberLast4: p.accountLast4 }), ...(p.notes && { notes: p.notes.slice(0, 1000) }) },
            });
            res.membershipsUpdated++;
          } else {
            await this.prisma.membership.create({
              data: { userId, profileId: member.id, kind, name: p.programName.slice(0, 80), expiresAt: p.expiresAt, memberLast4: p.accountLast4, notes: p.notes?.slice(0, 1000) ?? null, source: 'MANUAL', observedAt: now },
            });
            res.membershipsCreated++;
          }
          if (moveFromAccountId) {
            const gone = await this.prisma.loyaltyAccount.deleteMany({ where: { id: moveFromAccountId, userId, programId: null, currencyId: null } });
            res.accountsMovedToMemberships += gone.count;
          }
        } else if (r.kind === 'CREDIT') {
          const { parsed: c, programCode, existingId } = r.data as unknown as CreditRow;
          const restrictions = creditTerms({ resets: c.resets, annualCents: c.annualCents, notes: c.notes });
          if (existingId) {
            await this.loyalty.updateCertificate(userId, existingId, { valueCents: c.balanceCents ?? 0, status: c.status, ...(c.expiresAt && { expiresAt: iso(c.expiresAt) }), ...(restrictions && { restrictions }) });
            res.creditsUpdated++;
          } else {
            await this.loyalty.createCertificate(userId, {
              profileId: member.id,
              category: 'TRAVEL_CREDIT',
              name: c.creditType,
              ...(programCode ? { programCode } : { programName: c.program }),
              ...(c.source && { subtype: c.source }),
              expiresAt: iso(c.expiresAt),
              quantity: 1,
              valueCents: c.balanceCents ?? 0,
              ...(c.annualCents != null && { potentialValueCents: c.annualCents }),
              ...(restrictions && { restrictions }),
              status: c.status,
            });
            res.creditsCreated++;
          }
        } else if (r.kind === 'CERTIFICATE') {
          const { parsed: c, programCode } = r.data as unknown as CertRow;
          const each = c.valueCents != null ? Math.round(c.valueCents / c.quantity) : 0;
          await this.loyalty.createCertificate(userId, {
            profileId: member.id,
            category: c.category,
            name: c.name,
            ...(programCode ? { programCode } : { programName: c.program }),
            ...(c.subtype && { subtype: c.subtype }),
            issuedAt: iso(c.issuedAt),
            expiresAt: iso(c.expiresAt),
            quantity: c.quantity,
            ...(c.pointCap != null && { pointCap: c.pointCap }),
            ...(c.restrictions && { restrictions: c.restrictions }),
            ...(c.category === 'TRAVEL_CREDIT' ? { valueCents: each } : { potentialValueCents: each }),
            status: c.status,
          });
          res.certificatesCreated++;
        } else if (r.kind === 'STATUS') {
          const { parsed: s, programCode, existingId } = r.data as unknown as StatusRow;
          if (existingId) {
            await this.loyalty.updateStatus(userId, existingId, { level: s.level, lifetime: s.lifetime, ...(s.expiresAt && { expiresAt: iso(s.expiresAt) }), ...(s.required > 0 && { progress: s.progress, required: s.required }), ...(s.valueCents > 0 && { valueCents: s.valueCents }) });
            res.statusesUpdated++;
          } else {
            await this.loyalty.createStatus(userId, {
              profileId: member.id,
              programName: s.program,
              ...(programCode && { programCode }),
              kind: s.kind,
              level: s.level,
              earnedAt: iso(s.earnedAt),
              lifetime: s.lifetime,
              expiresAt: iso(s.expiresAt),
              ...(s.metric && { metric: s.metric.slice(0, 40) }),
              progress: s.progress,
              required: s.required,
              benefits: s.benefits,
              valueCents: s.valueCents,
            });
            res.statusesCreated++;
          }
        } else if (r.kind === 'TRIP') {
          const { parsed: t } = r.data as unknown as TripRow;
          await this.prisma.itinerary.create({
            data: { userId, profileId: member.id, kind: t.kind, provider: t.provider, title: t.title, startAt: new Date(t.startAt), endAt: t.endAt ? new Date(t.endAt) : null, origin: t.origin, destination: t.destination, confirmationLast4: t.confirmationLast4, pointsUsed: t.pointsUsed, cashCents: t.cashCents, notes: t.notes, source: 'MANUAL' },
          });
          res.tripsCreated++;
        } else if (r.kind === 'CASHBACK') {
          const { parsed: c, siteCode, existingId } = r.data as unknown as CashRow;
          if (!siteCode) {
            // a card's cash back: a cash balance account (1 unit = 1 cent), so it counts in the household's value
            if (existingId) await this.loyalty.updateAccount(userId, existingId, { balance: c.balanceCents, ...(c.expiresAt && { expiresAt: iso(c.expiresAt) }) });
            else await this.loyalty.createAccount(userId, { profileId: member.id, customName: c.merchant, customKind: 'OTHER' as never, customCentsPerPoint: 1, balance: c.balanceCents, expiresAt: iso(c.expiresAt), source: 'IMPORT', active: true });
            res.cashbackUpdated++;
            continue;
          }
          await this.loyalty.setCashbackBalance(userId, { profileId: member.id, siteCode, balanceCents: c.balanceCents, pendingCents: c.pendingCents, ...(c.lifetimeCents != null && { lifetimeCents: c.lifetimeCents }), ...(c.expiresAt && { expiresAt: iso(c.expiresAt) }) }, 'IMPORT', now);
          res.cashbackUpdated++;
        }
      } catch (e) {
        res.failed.push({ kind: r.kind, row: r.rowNumber, message: (e as Error).message.slice(0, 200) });
      }
    }
    await this.prisma.cardImportJob.update({ where: { id }, data: { summary: { ...(job.summary as object), result: res } as Prisma.InputJsonValue } });
    this.logger.log(`loyalty import ${id} committed: ${res.accountsCreated + res.accountsUpdated} accounts, ${res.certificatesCreated} certificates, ${res.creditsCreated + res.creditsUpdated} credits, ${res.statusesCreated + res.statusesUpdated} statuses, ${res.cashbackUpdated} cash-back, ${res.failed.length} failed`);
    return res;
  }
}

class SheetUrlDto {
  @IsString() @MaxLength(2000) @IsUrl({ protocols: ['https'], require_protocol: true }) url: string;
}

@ApiTags('imports')
@ApiBearerAuth()
@Controller('imports/loyalty')
export class LoyaltyImportController {
  constructor(private readonly svc: LoyaltyImportService) {}

  /** Public: the empty workbook (headers, drop-downs and the expiration dashboard), no user data. */
  @Public()
  @Get('template.xlsx')
  @Header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  @Header('Content-Disposition', 'attachment; filename="PointWise Loyalty Membership Tracker.xlsx"')
  async template(@Res() res: Response) {
    res.end(await buildTemplateWorkbook());
  }

  @Post()
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } } })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 5 } }))
  upload(@CurrentUser() u: AuthUser, @UploadedFile() file?: { buffer: Buffer; originalname: string; size: number }) {
    return this.svc.previewFile(u.sub, file);
  }

  @Post('sheet-url') fromSheet(@CurrentUser() u: AuthUser, @Body() dto: SheetUrlDto) {
    return this.svc.previewSheetUrl(u.sub, dto.url);
  }

  @Get(':id') get(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.get(u.sub, id);
  }

  @Post(':id/commit') commit(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.commit(u.sub, id);
  }
}

@Module({ imports: [HouseholdsModule, LoyaltyCoreModule], controllers: [LoyaltyImportController], providers: [LoyaltyImportService], exports: [LoyaltyImportService] })
export class LoyaltyImportModule {}
