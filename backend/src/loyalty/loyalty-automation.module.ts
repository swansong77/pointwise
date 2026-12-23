import { createHash } from 'crypto';
import { Body, Controller, Delete, Get, Headers, HttpCode, Injectable, Module, Param, ParseUUIDPipe, Post, Query, UploadedFile, UseInterceptors, BadRequestException, UnauthorizedException } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { ObservationOutcome } from '@prisma/client';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { AuthUser, CurrentUser, Public } from '../common/decorators';
import { PrismaService } from '../common/prisma.service';
import { TokensService } from '../ai/ai.controller';
import { AUTOLOGIN_SCOPE, LoyaltyCredentialsService } from './loyalty-credentials.service';
import { BenefitAuditModule, BenefitAuditService } from '../benefit-audit/benefit-audit.module';
import { MailboxCoreModule } from '../mailbox/mailbox.module';
import { MailboxService } from '../mailbox/mailbox.service';
import { NotificationsModule, NotificationsService } from '../notifications/notifications.service';
import { parseCardBalancesFromText, parseLoyaltyEmail, parseLoyaltyText, programByCode, ParsedObservation, ProgramRule } from '../domain/loyalty-email';
import { ALIASES, catalogByCode, catalogForName, genericRule, readFields, ruleFor } from '../domain/program-catalog';
import { canonicalProgramCode, programSubAccountStrategy } from '../domain/balance-reconciliation';
import { memberMismatch, memberRole } from '../domain/loyalty-member';
import { parseLoyaltyStatement } from '../domain/loyalty-statement';
import { extractPdfLines } from '../spend/pdf-extract';
import { MAX_PDF_BYTES } from '../spend/spend.service';
import { evidenceHashOf, LoyaltyIngestService } from './loyalty-ingest.service';
import { EXTENSION_SCOPE, LoyaltyAutomationService } from './loyalty-automation.service';
import { creditsFor, LoyaltyCoreModule } from './loyalty.module';

const day = (d: Date) => d.toISOString().slice(0, 10);
const week = (d: Date) => `${d.getUTCFullYear()}-W${String(Math.ceil(((d.getTime() - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86_400_000 + 1) / 7)).padStart(2, '0')}`;

/** What the member confirmed or corrected in the extension's review form (a partial or generic reading). */
export class CardCaptureDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(120) cardName: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(8) last4?: string;
  @ApiProperty() @IsInt() @Min(0) @Max(2_000_000_000) balance: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(2_000_000_000) pendingBalance?: number;
  @ApiPropertyOptional({ enum: ['ACTIVE', 'STALE', 'UNAVAILABLE', 'ARCHIVED'] }) @IsOptional() @IsIn(['ACTIVE', 'STALE', 'UNAVAILABLE', 'ARCHIVED']) status?: 'ACTIVE' | 'STALE' | 'UNAVAILABLE' | 'ARCHIVED';
  @ApiPropertyOptional({ enum: ['points', 'miles'] }) @IsOptional() @IsIn(['points', 'miles']) rewardUnit?: 'points' | 'miles';
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) rewardProgramLabel?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(40) inferredProgramCode?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) providerAccountId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) accountHolderName?: string;
}

export class ReviewFieldsDto {
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(2_000_000_000) balance?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(60) statusLevel?: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() statusDeadline?: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() expiresAt?: string;
  @ApiPropertyOptional({ description: 'kept only when the account has no number yet; last 4 characters at most' }) @IsOptional() @IsString() @MaxLength(8) accountLast4?: string;
}

export class SnapshotDto {
  @ApiProperty({ description: 'registry program code, e.g. MAR_BONVOY' }) @IsString() @MinLength(2) @MaxLength(40) program: string;
  @ApiProperty({ description: 'the visible text of the page the member captured (never stored)' }) @IsString() @MinLength(10) @MaxLength(30_000) text: string;
  @ApiPropertyOptional({ description: 'hash of the page, to make repeated captures idempotent' }) @IsOptional() @IsString() @MaxLength(64) pageHash?: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() capturedAt?: string;
  @ApiPropertyOptional({ description: 'last digits of the member number shown on the page' }) @IsOptional() @IsString() @MaxLength(8) memberDigits?: string;
  @ApiPropertyOptional({ description: 'the household member whose page this is (GET /loyalty/ingest/context lists them); their account of this program is updated' })
  @IsOptional()
  @IsUUID()
  householdMemberId?: string;
  @ApiPropertyOptional({ description: 'the role the extension showed for that member (Me, Spouse…): a hint for messages only' }) @IsOptional() @IsString() @MaxLength(30) householdMemberRole?: string;
  @ApiPropertyOptional({ description: 'a first name the page greets ("Hi, Sam"): checked against the chosen member' }) @IsOptional() @IsString() @MaxLength(60) detectedMemberName?: string;
  @ApiPropertyOptional({ description: 'save to the chosen member even though the page looks like another member\'s' }) @IsOptional() @IsBoolean() confirmMember?: boolean;
  @ApiPropertyOptional({ description: 'update this account (GET /loyalty/ingest/context lists them): a custom program, or one of several accounts' }) @IsOptional() @IsUUID() accountId?: string;
  @ApiPropertyOptional({ description: 'read the page and say what was found, without saving anything' }) @IsOptional() @IsBoolean() preview?: boolean;
  @ApiPropertyOptional({ description: 'portal-displayed aggregate program balance when separate from per-card balances' }) @IsOptional() @IsInt() @Min(0) @Max(2_000_000_000) reportedTotal?: number;
  @ApiPropertyOptional({ description: 'groups sequential switcher captures into one reconciliation pass' }) @IsOptional() @IsString() @MaxLength(80) captureSessionId?: string;
  @ApiPropertyOptional({ description: 'apply live reading when overriding a higher-reliability conflict (member confirmed)' }) @IsOptional() @IsBoolean() confirmOverride?: boolean;
  @ApiPropertyOptional({ description: 'structured per-card point balances extracted from the page', type: () => [CardCaptureDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @ValidateNested({ each: true })
  @Type(() => CardCaptureDto)
  cards?: CardCaptureDto[];
  @ApiPropertyOptional({ description: 'values the member confirmed or typed in the review form; saved as their own entry', type: () => ReviewFieldsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ReviewFieldsDto)
  fields?: ReviewFieldsDto;
}

export class EmailSampleDto {
  @ApiProperty({ description: 'sender domain, e.g. e.marriott.com' }) @IsString() @MaxLength(120) fromDomain: string;
  @ApiProperty() @IsString() @MaxLength(300) subject: string;
  @ApiProperty() @IsString() @MaxLength(30_000) text: string;
  @ApiPropertyOptional({ description: 'save the result as if the email had arrived' }) @IsOptional() @IsBoolean() apply?: boolean;
}

export class ResolveDto {
  @ApiProperty({ enum: ['ACCEPT', 'REJECT'] }) @IsIn(['ACCEPT', 'REJECT']) decision: 'ACCEPT' | 'REJECT';
}

export class TokenDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(60) name: string;
  @ApiPropertyOptional({ default: 90 }) @IsOptional() @IsInt() @Min(1) @Max(365) expiresInDays?: number;
  @ApiPropertyOptional({ description: 'also let this extension fetch stored sign-ins for accounts with Auto-login on (ADR-036)' }) @IsOptional() @IsBoolean() autoLogin?: boolean;
}

export class ObservationQuery {
  @ApiPropertyOptional({ enum: ['ACCEPTED', 'CONFIRMED', 'KEPT', 'CONFLICT', 'PENDING', 'REJECTED'] }) @IsOptional() @IsIn(['ACCEPTED', 'CONFIRMED', 'KEPT', 'CONFLICT', 'PENDING', 'REJECTED']) outcome?: ObservationOutcome;
  @ApiPropertyOptional() @IsOptional() @IsUUID() accountId?: string;
}

interface Upload {
  buffer: Buffer;
  size: number;
  originalname: string;
}

/** The review form's values as observations (the account number is not one: it is kept separately, when missing). */
function reviewObservations(f: ReviewFieldsDto | undefined, when: Date): ParsedObservation[] {
  if (!f) return [];
  const out: ParsedObservation[] = [];
  const add = (field: string, value: unknown) => out.push({ entity: 'ACCOUNT', field, value, rule: 'review.member', ruleConfidence: 100, observedAt: when });
  if (f.balance != null) add('balance', f.balance);
  if (f.statusLevel?.trim()) add('statusLevel', f.statusLevel.trim());
  if (f.statusDeadline) add('statusDeadline', new Date(f.statusDeadline));
  if (f.expiresAt) add('expiresAt', new Date(f.expiresAt));
  return out;
}

const preview = (obs: ParsedObservation[]) => obs.map((o) => ({ entity: o.entity, field: o.field, value: o.value, rule: o.rule, ruleConfidence: o.ruleConfidence }));

@ApiTags('loyalty')
@Controller('loyalty')
export class LoyaltyIngestController {
  constructor(
    private readonly ingest: LoyaltyIngestService,
    private readonly auto: LoyaltyAutomationService,
    private readonly tokens: TokensService,
    private readonly credentials: LoyaltyCredentialsService,
  ) {}

  /**
   * Auto-login (ADR-036): with a `loyalty:autologin` extension token, the stored sign-in of one account whose member
   * turned Auto-login on. The extension fills the program's own sign-in form in the member's browser; PointWise's
   * server never signs in. Every hand-out is audited.
   */
  @Public()
  @Get('ingest/credential/:accountId')
  async autoLogin(@Headers('authorization') auth: string | undefined, @Param('accountId', ParseUUIDPipe) accountId: string) {
    const token = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : undefined;
    const userId = await this.tokens.verify(token, AUTOLOGIN_SCOPE);
    if (!userId) throw new UnauthorizedException('An extension token with auto-login is required');
    return this.credentials.use(userId, accountId, 'extension');
  }

  /**
   * Called by the browser extension with a `loyalty:ingest` token. The page text is parsed with the same rules as
   * emails and then discarded; only a hash and the observations are kept (source EXTENSION).
   */
  private async extensionUser(auth: string | undefined): Promise<string> {
    const token = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : undefined;
    const userId = await this.tokens.verify(token, EXTENSION_SCOPE);
    if (!userId) throw new UnauthorizedException('A valid PointWise extension token is required');
    return userId;
  }

  /**
   * For the extension's member picker, with the same `loyalty:ingest` token: the household's members (name and role)
   * and, for the programs the extension knows, which member holds an account (last 4 characters only).
   */
  @Public()
  @Get('ingest/context')
  async context(@Headers('authorization') auth: string | undefined) {
    return this.auto.extensionContext(await this.extensionUser(auth));
  }

  /**
   * Called by the browser extension with a `loyalty:ingest` token. The page text is parsed with the same rules as
   * emails and then discarded; only a hash and the observations are kept (source EXTENSION).
   *
   * With `householdMemberId`, the chosen member's account of the program is updated, so Me and Spouse can both hold
   * Membership Rewards without a member number on the page. When the page's member number or greeting points to
   * another member, nothing is saved (`mismatch`) unless `confirmMember` is set.
   */
  @Public()
  @Post('ingest/snapshot')
  @HttpCode(200)
  async snapshot(@Headers('authorization') auth: string | undefined, @Body() dto: SnapshotDto) {
    const userId = await this.extensionUser(auth);
    // an account the extension chose (a custom program, or one of several): it must be this household's
    const target = dto.accountId ? await this.auto.accountInHousehold(userId, dto.accountId) : null;
    if (dto.accountId && !target) throw new BadRequestException('That account is not in your household. Reload the household in the extension.');
    if (target && dto.householdMemberId && target.profileId !== dto.householdMemberId) throw new BadRequestException('That account belongs to another household member. Choose that member in the extension.');
    const rule = this.ruleForCapture(dto.program, target);
    if (!rule) throw new BadRequestException(`Unknown program "${dto.program}"`);
    const when = dto.capturedAt ? new Date(dto.capturedAt) : new Date();
    const parsed = parseLoyaltyText(rule, '', dto.text, when);
    const canonicalPrimary = canonicalProgramCode(rule.programCode, ALIASES) || rule.programCode.toUpperCase();
    const textCards = parseCardBalancesFromText(dto.text);
    const mergedCards = (() => {
      const incoming = dto.cards ?? [];
      if (!incoming.length && !textCards.length) return [];
      const byLast4 = new Map<string, CardCaptureDto | (typeof textCards)[number]>();
      for (const c of textCards) {
        if (c.last4) byLast4.set(c.last4, c);
      }
      for (const c of incoming) {
        if (c.last4) byLast4.set(c.last4, c);
      }
      const noLast4 = incoming.filter((c) => !c.last4);
      return [...byLast4.values(), ...noLast4];
    })();
    const strategySupportsCards = programSubAccountStrategy(canonicalPrimary) !== 'NONE';
    const cardsInput = dto.cards?.length
      ? mergedCards
      : textCards.length > 1 || (textCards.length === 1 && (Boolean(textCards[0].inferredProgramCode) || strategySupportsCards))
        ? textCards
        : undefined;
    const digits = dto.memberDigits ?? parsed.memberDigits ?? null;
    const read = readFields(rule, parsed.observations, digits);
    const manual = reviewObservations(dto.fields, when);
    const hasCards = Boolean(cardsInput?.length);
    const detectedRewardsPage =
      hasCards ||
      dto.reportedTotal != null ||
      parsed.observations.length > 0 ||
      /\b(?:thank\s*you|aadvantage|ultimate\s+rewards|membership\s+rewards|available\s+(?:points?|miles?)|rewards?\s+(?:summary|balance)|for\s+card\s+ending\s+in)\b/i.test(dto.text);
    const base = { programName: rule.name, program: rule.programCode, parsed: read.fields, complete: read.complete || hasCards, generic: rule.generic === true, rules: parsed.rules, unverifiedParser: true, cardsDetected: cardsInput?.length ?? 0 };
    if (dto.preview) return { accepted: false, preview: true, ...base };
    if (!parsed.observations.length && !manual.length && !dto.fields?.accountLast4 && !hasCards && dto.reportedTotal == null) {
      const stage = detectedRewardsPage ? ('SELECTOR_MISMATCH' as const) : ('NOT_REWARDS_PAGE' as const);
      const reason = detectedRewardsPage
        ? 'Detected rewards page, but balance extraction failed (possible selector mismatch). Open Debug details or enter the balance and save.'
        : 'No rewards balances found on this page. Open the page that shows your balance and status, then capture again; or enter what it shows and save.';
      return {
        accepted: false,
        review: true,
        reason,
        diagnostics: {
          stage,
          detectedRewardsPage,
          cardsDiscovered: [],
          programsDiscovered: [],
          balancesExtracted: 0,
          balancesStored: 0,
          validationResults: detectedRewardsPage ? 'SELECTOR_MISMATCH' : 'NONE',
          summary: reason,
        },
        ...base,
      };
    }
    // a partial or generic reading waits for the member's review (the extension shows the form, then sends `fields`)
    if (!read.complete && !dto.fields && !hasCards && dto.reportedTotal == null) return { accepted: false, review: true, reason: `Only part of the page could be read${rule.generic ? ` (no tuned rules for ${rule.name} yet)` : ''}. Check the values and save.`, ...base };
    let member: { id: string; nickname: string } | null = null;
    const profileId = dto.householdMemberId ?? target?.profileId ?? null;
    if (profileId) {
      const ctx = await this.auto.memberAndAccounts(userId, profileId, rule.programCode);
      if (!ctx) throw new BadRequestException('That household member is not in your household. Reload the members in the extension.');
      member = ctx.member;
      const read0 = parsed.observations.find((o) => o.entity === 'ACCOUNT' && o.field === 'balance')?.value;
      const pageBalance = hasCards ? null : typeof read0 === 'number' ? read0 : null;
      const mismatch = dto.confirmMember ? null : memberMismatch({ selected: ctx.member, members: ctx.members, accounts: ctx.accounts, programName: rule.name, pageDigits: digits, detectedName: dto.detectedMemberName, pageBalance });
      if (mismatch) return { accepted: false, mismatch: { memberId: mismatch.memberId, memberName: mismatch.memberName, memberRole: memberRole(ctx.members.find((m) => m.id === mismatch.memberId)!) }, reason: `${mismatch.reason} Switch to ${mismatch.memberName}, or confirm ${ctx.member.nickname}.`, ...base };
    }
    // the member is part of the evidence: the same page text for two members (or an explicit override retry) is distinct
    const evidenceHash = evidenceHashOf('ext', rule.programCode, member?.id ?? '', target?.id ?? '', dto.captureSessionId ?? '', dto.confirmOverride ? `override:${Date.now()}` : '', dto.pageHash ?? evidenceHashOf(dto.text));
    // a field the member typed replaces what was read for it
    const typed = new Set(manual.map((o) => o.field));

    const partitioned = cardsInput?.length
      ? await this.ingest.partitionCardsByEcosystem(
          userId,
          rule.programCode,
          cardsInput.map((c) => ({
            cardName: c.cardName,
            last4: c.last4,
            balance: c.balance,
            pendingBalance: 'pendingBalance' in c ? c.pendingBalance : undefined,
            status: 'status' in c ? c.status : undefined,
            observedAt: when,
            inferredProgramCode: 'inferredProgramCode' in c ? c.inferredProgramCode : undefined,
            rewardUnit: 'rewardUnit' in c ? c.rewardUnit : undefined,
            rewardProgramLabel: 'rewardProgramLabel' in c ? c.rewardProgramLabel : undefined,
            providerAccountId: 'providerAccountId' in c ? c.providerAccountId : undefined,
            accountHolderName: 'accountHolderName' in c ? c.accountHolderName : undefined,
          })),
          member?.id ?? target?.profileId ?? null,
        )
      : null;

    const primaryCards = partitioned ? (partitioned.groups.get(canonicalPrimary) ?? []) : [];
    const secondaryGroups = partitioned
      ? [...partitioned.groups.entries()].filter(([code]) => code !== canonicalPrimary)
      : [];
    const secondaryBalances = new Set(secondaryGroups.flatMap(([, list]) => list.map((c) => c.balance)));
    // Avoid letting a secondary co-brand balance extracted from free text overwrite the primary bank program
    const observed = parsed.observations.filter((o) => {
      if (o.entity === 'ACCOUNT' && typed.has(o.field)) return false;
      if (o.entity === 'STATUS' && typed.has('statusLevel')) return false;
      if (o.entity === 'ACCOUNT' && o.field === 'balance' && secondaryGroups.length > 0 && typeof o.value === 'number' && primaryCards.length === 0 && secondaryBalances.has(o.value)) {
        return false;
      }
      return true;
    });

    const ctx = {
      userId,
      programCode: rule.programCode,
      memberDigits: digits,
      profileId: member?.id ?? null,
      accountId: target?.id,
      now: new Date(),
      force: Boolean(dto.confirmOverride),
      cards: primaryCards.length ? primaryCards : undefined,
      reportedTotal: dto.reportedTotal,
      captureSessionId: dto.captureSessionId,
    };
    const r = await this.ingest.apply({ ...ctx, sourceType: 'EXTENSION', method: 'extension', evidenceHash }, observed);

    const secondaryResults: Array<{ programCode: string; accountId: string | null; cardsUpdated: number; calculatedBalance: number | null; verificationStatus: string | null; unmatched: string | null; applied: number; confirmed: number; kept: number; conflicts: number; changes: typeof r.changes }> = [];
    for (const [secCode, secCards] of secondaryGroups) {
      const secRes = await this.ingest.apply(
        {
          userId,
          programCode: secCode,
          profileId: member?.id ?? null,
          now: new Date(),
          force: Boolean(dto.confirmOverride),
          cards: secCards,
          captureSessionId: dto.captureSessionId,
          sourceType: 'EXTENSION',
          method: 'extension',
          evidenceHash: evidenceHashOf(evidenceHash, 'ecosystem', secCode),
        },
        [],
      );
      secondaryResults.push({
        programCode: secCode,
        accountId: secRes.accountId,
        cardsUpdated: secRes.verification?.cardsUpdated ?? 0,
        calculatedBalance: secRes.verification?.calculatedBalance ?? null,
        verificationStatus: secRes.verification?.status ?? null,
        unmatched: secRes.unmatched,
        applied: secRes.applied,
        confirmed: secRes.confirmed,
        kept: secRes.kept,
        conflicts: secRes.conflicts,
        changes: secRes.changes,
      });
    }

    const accountId = r.accountId ?? target?.id ?? null;
    let reviewed: typeof r | null = null;
    if (manual.length) {
      // the member's own values: saved as their entry (force), so they stand until a newer reading
      reviewed = await this.ingest.apply({ userId, programCode: rule.programCode, memberDigits: digits, profileId: member?.id ?? null, accountId: accountId ?? undefined, now: new Date(), sourceType: 'MANUAL', method: 'extension-review', evidenceHash: evidenceHashOf(evidenceHash, 'review', JSON.stringify(dto.fields)), force: true }, manual);
    }
    const last4Kept = dto.fields?.accountLast4 && (accountId ?? reviewed?.accountId) ? await this.auto.setLast4IfEmpty(userId, (accountId ?? reviewed?.accountId)!, dto.fields.accountLast4) : false;
    const anySecSucceeded = secondaryResults.some((s) => s.applied + s.confirmed > 0);
    let unmatched = r.unmatched && (observed.length || primaryCards.length || (!anySecSucceeded && hasCards)) ? r.unmatched : (reviewed?.unmatched ?? null);
    if (unmatched && anySecSucceeded && !primaryCards.length) unmatched = null;
    if (unmatched && member && unmatched.startsWith('No ')) unmatched = `${member.nickname} has no ${rule.name} account yet. Add it in PointWise (Loyalty → Add account), then try again.`;
    if (unmatched && !member && unmatched.startsWith('More than one')) unmatched = `More than one household member has ${rule.name}, and this page does not show whose it is. Choose the household member in the extension, then capture again.`;
    const sum = (k: 'applied' | 'confirmed' | 'kept' | 'conflicts') =>
      r[k] + (reviewed?.[k] ?? 0) + secondaryResults.reduce((acc, s) => acc + s[k], 0);
    const ecosystemBreakdown = [
      ...(r.verification || primaryCards.length
        ? [{
            programCode: canonicalPrimary,
            accountId: r.accountId,
            cardsUpdated: r.verification?.cardsUpdated ?? 0,
            calculatedBalance: r.verification?.calculatedBalance ?? null,
            verificationStatus: r.verification?.status ?? null,
            unmatched: r.unmatched,
          }]
        : []),
      ...secondaryResults.map((s) => ({
        programCode: s.programCode,
        accountId: s.accountId,
        cardsUpdated: s.cardsUpdated,
        calculatedBalance: s.calculatedBalance,
        verificationStatus: s.verificationStatus,
        unmatched: s.unmatched,
      })),
    ];
    const pendingConflicts = [...r.changes, ...(reviewed?.changes ?? []), ...secondaryResults.flatMap((s) => s.changes)]
      .filter((c) => c.outcome === 'CONFLICT' || c.outcome === 'PENDING')
      .map((c) => ({ field: c.field, from: c.from, to: c.to, reason: c.reason }));

    const cardsDiscovered = [
      ...primaryCards.map((c) => ({
        cardName: c.cardName,
        ...(c.last4 ? { last4: c.last4 } : {}),
        balance: c.balance,
        programCode: canonicalPrimary,
        unit: rule.unit,
      })),
      ...secondaryGroups.flatMap(([code, list]) =>
        list.map((c) => ({
          cardName: c.cardName,
          ...(c.last4 ? { last4: c.last4 } : {}),
          balance: c.balance,
          programCode: code,
          unit: code === 'AA_AADVANTAGE' || code === 'C1_MILES' ? 'miles' : 'points',
        })),
      ),
    ];
    const programsDiscovered = [
      ...(primaryCards.length || observed.some((o) => o.field === 'balance') || r.verification ? [canonicalPrimary] : []),
      ...secondaryResults.map((s) => s.programCode),
    ];
    const balancesStored = sum('applied') + sum('confirmed');
    const validationResults = pendingConflicts.length
      ? `CONFLICT (${pendingConflicts.length})`
      : ecosystemBreakdown.length > 1
        ? ecosystemBreakdown.map((e) => `${e.programCode}:${e.verificationStatus ?? 'STORED'}`).join(', ')
        : r.verification?.status ?? (balancesStored > 0 ? 'STORED' : 'KEPT');
    const diagnostics = {
      stage: balancesStored > 0 || cardsDiscovered.length > 0 ? ('STORED' as const) : ('EXTRACTED' as const),
      detectedRewardsPage,
      cardsDiscovered,
      programsDiscovered: [...new Set(programsDiscovered)],
      balancesExtracted: cardsDiscovered.length || (observed.some((o) => o.field === 'balance') ? 1 : 0),
      balancesStored,
      validationResults,
      summary: cardsDiscovered.length
        ? `Detected ${[...new Set(programsDiscovered)].map((code) => `${cardsDiscovered.filter((c) => c.programCode === code).length} ${code}`).join(', ')}.`
        : `Captured ${rule.name} snapshot.`,
    };

    return {
      accepted: true,
      ...r,
      accountId: accountId ?? reviewed?.accountId ?? secondaryResults.find((s) => s.accountId)?.accountId ?? null,
      applied: sum('applied'),
      confirmed: sum('confirmed'),
      kept: sum('kept'),
      conflicts: sum('conflicts'),
      reviewed: manual.length,
      last4Kept,
      unmatched,
      verification: r.verification ?? reviewed?.verification ?? null,
      ecosystemBreakdown,
      pendingConflicts,
      diagnostics,
      member: member ? { id: member.id, name: member.nickname } : null,
      ...base,
    };
  }

  /** The parsing rules for a capture: the catalog program (code or alias), else the account's program, else a generic rule for a custom account. */
  private ruleForCapture(code: string, target: { customName: string | null; program: { code: string; name: string } | null; currency: { code: string; name: string } | null } | null): ProgramRule | null {
    const cat = catalogByCode(code) ?? (target ? (catalogByCode(target.program?.code ?? target.currency?.code) ?? catalogForName(target.customName)) : null);
    if (cat) return ruleFor(cat);
    const tuned = programByCode(code.toUpperCase());
    if (tuned) return tuned;
    if (!target) return null;
    const name = target.program?.name ?? target.currency?.name ?? target.customName ?? 'Custom program';
    return genericRule({ code: target.program?.code ?? target.currency?.code ?? 'CUSTOM', name, unit: /\bmiles?\b|skypass/i.test(name) ? 'miles' : 'points', domains: [], tiers: [] });
  }

  @ApiBearerAuth()
  @Post('import/email-sample')
  @HttpCode(200)
  async emailSample(@CurrentUser() u: AuthUser, @Body() dto: EmailSampleDto) {
    const parsed = parseLoyaltyEmail(dto.fromDomain, dto.subject, dto.text, new Date());
    if (!parsed.program) return { program: null, kind: 'NONE', observations: [], note: 'This sender domain is not a known loyalty program.' };
    if (!dto.apply) return { program: parsed.program.name, kind: parsed.kind, rules: parsed.rules, memberDigits: parsed.memberDigits, observations: preview(parsed.observations), unverifiedParser: true };
    const r = await this.ingest.apply({ userId: u.sub, programCode: parsed.program.programCode, sourceType: 'EMAIL', method: 'email-sample', evidenceHash: evidenceHashOf('sample', u.sub, dto.fromDomain, dto.subject, dto.text), memberDigits: parsed.memberDigits, now: new Date() }, parsed.observations);
    return { program: parsed.program.name, kind: parsed.kind, rules: parsed.rules, observations: preview(parsed.observations), result: r };
  }

  /** Reads a loyalty program statement PDF. Nothing is stored unless `apply` is true; the file itself is never stored. */
  @ApiBearerAuth()
  @Post('import/statement')
  @HttpCode(200)
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' }, apply: { type: 'string', enum: ['true', 'false'] }, profileId: { type: 'string', description: 'whose statement it is, when several members hold the program' } } } })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_PDF_BYTES, files: 1, fields: 3 } }))
  async statement(@CurrentUser() u: AuthUser, @UploadedFile() file?: Upload, @Body('apply') apply?: string, @Body('profileId') profileId?: string) {
    if (!file?.buffer?.length) throw new BadRequestException('Attach a PDF statement');
    let lines: string[];
    try {
      lines = (await extractPdfLines(file.buffer)).flat();
    } catch {
      throw new BadRequestException('The PDF could not be read');
    }
    const when = new Date();
    const st = parseLoyaltyStatement(lines, when);
    const summary = { program: st.program?.name ?? null, period: st.periodStart && st.periodEnd ? `${day(st.periodStart)} to ${day(st.periodEnd)}` : null, opening: st.opening, closing: st.closing, totals: st.totals, activity: st.activity.length, validation: st.validation, extras: preview(st.extras) };
    if (apply !== 'true') return { applied: false, ...summary, lines: st.activity.map((a) => ({ date: day(a.occurredAt), description: a.description, kind: a.kind, points: a.points })) };
    if (!st.program || st.closing == null || st.validation.status === 'FAILED') throw new BadRequestException(st.validation.reasons[0] ?? 'This statement cannot be imported');
    const observations: ParsedObservation[] = [
      { entity: 'ACCOUNT', field: 'balance', value: st.closing, rule: 'statement.closing', ruleConfidence: st.validation.status === 'PASS' ? 95 : 70, observedAt: st.periodEnd ?? when },
      ...st.activity.map((x): ParsedObservation => ({ entity: 'ACCOUNT', field: 'activity', value: { kind: x.kind, points: x.points, occurredAt: x.occurredAt, balanceAfter: x.balanceAfter, note: x.description }, rule: 'statement.line', ruleConfidence: 90, observedAt: x.occurredAt })),
      ...st.extras,
    ];
    // the same evidence as the e-mailed copy of this file (capture.service), so its lines are never logged twice
    const fileHash = createHash('sha256').update(file.buffer).digest('hex');
    const member = profileId && /^[0-9a-f-]{36}$/i.test(profileId) ? profileId : null;
    const r = await this.ingest.apply({ userId: u.sub, profileId: member, programCode: st.program.programCode, sourceType: 'STATEMENT', method: 'statement-pdf', evidenceHash: evidenceHashOf('pdf', fileHash), memberDigits: st.memberDigits, now: when }, observations);
    return { applied: true, ...summary, result: r };
  }

  @ApiBearerAuth() @Get('observations') observations(@CurrentUser() u: AuthUser, @Query() q: ObservationQuery) {
    return this.ingest.observations(u.sub, q);
  }
  @ApiBearerAuth() @Post('observations/:id/resolve') @HttpCode(200) resolve(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ResolveDto) {
    return this.ingest.resolve(u.sub, id, dto.decision);
  }

  @ApiBearerAuth() @Get('tokens') listTokens(@CurrentUser() u: AuthUser) {
    return this.auto.listTokens(u.sub);
  }
  @ApiBearerAuth() @Post('tokens') createToken(@CurrentUser() u: AuthUser, @Body() dto: TokenDto) {
    return this.auto.createToken(u.sub, dto.name, dto.expiresInDays, dto.autoLogin);
  }
  @ApiBearerAuth() @Delete('tokens/:id') @HttpCode(204) revokeToken(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.auto.revokeToken(u.sub, id);
  }
}

@ApiTags('loyalty')
@ApiBearerAuth()
@Controller('loyalty')
export class LoyaltyAutomationController {
  constructor(
    private readonly auto: LoyaltyAutomationService,
    private readonly benefits: BenefitAuditService,
    private readonly mailboxes: MailboxService,
    private readonly prisma: PrismaService,
  ) {}

  @Get('refresh-status') status(@CurrentUser() u: AuthUser) {
    return this.auto.refreshStatus(u.sub);
  }

  /** Manual refresh: syncs the member's connected mailboxes now, then reports what is still stale and what to do. */
  @Post('refresh') @HttpCode(200) async refresh(@CurrentUser() u: AuthUser) {
    return this.syncAndReport(u.sub);
  }
  @Post('accounts/:id/refresh') @HttpCode(200) async refreshAccount(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    const r = await this.syncAndReport(u.sub);
    return { ...r, account: r.status.accounts.find((a) => a.accountId === id) ?? null };
  }

  private async syncAndReport(userId: string) {
    const boxes = await this.prisma.mailbox.findMany({ where: { userId, active: true }, select: { id: true }, take: 3 });
    const synced: Array<{ processed: number; skipped: number; status: string }> = [];
    for (const b of boxes) {
      try {
        synced.push(await this.mailboxes.sync(b.id));
      } catch (e) {
        synced.push({ processed: 0, skipped: 0, status: (e as Error).message.slice(0, 120) });
      }
    }
    return { mailboxes: boxes.length, synced, status: await this.auto.refreshStatus(userId) };
  }

  @Get('health') async health(@CurrentUser() u: AuthUser) {
    return this.auto.health(u.sub, await creditsFor(this.benefits, u.sub));
  }
  @Get('audit') async audit(@CurrentUser() u: AuthUser) {
    return this.auto.audit(u.sub, await creditsFor(this.benefits, u.sub));
  }
  @Get('changes') changes(@CurrentUser() u: AuthUser, @Query('days') days?: string) {
    return this.auto.recentChanges(u.sub, Math.min(Math.max(Number(days) || 30, 1), 365));
  }
}

/** Scheduled refresh work. PointWise never logs in anywhere, so "refresh" syncs the member's mailbox and flags what stays stale. */
@Injectable()
export class LoyaltyRefreshJobs {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auto: LoyaltyAutomationService,
    private readonly notifications: NotificationsService,
  ) {}

  /** Hourly: for members with urgent due accounts, sync their mailboxes, recompute schedules, and nudge about stale data. */
  async refreshDue(now: Date, syncMailbox: (mailboxId: string) => Promise<unknown>): Promise<number> {
    let n = 0;
    for (const userId of await this.auto.dueUsers(now)) {
      for (const b of await this.prisma.mailbox.findMany({ where: { userId, active: true }, select: { id: true }, take: 3 })) await syncMailbox(b.id).catch(() => undefined);
      const st = await this.auto.refreshStatus(userId, now);
      const prefs = await this.prisma.notificationPreference.findUnique({ where: { userId }, select: { loyaltyStale: true } });
      if (prefs?.loyaltyStale === false) continue;
      for (const a of st.accounts.filter((x) => (x.priority === 'CRITICAL' || x.priority === 'HIGH') && (x.freshness === 'STALE' || x.freshness === 'NEVER'))) {
        const todo = (a.plan as Array<{ text: string; automated: boolean }>).find((p) => !p.automated)?.text ?? 'Update the balance.';
        const key = `loy:stale:${a.accountId}:${week(now)}`;
        const before = await this.prisma.notification.count({ where: { userId, dedupeKey: key } });
        await this.notifications.notify(userId, 'LOYALTY_STALE', `${a.program} data needs a refresh`, `${a.program} (${a.member}) has not been updated recently: ${(a.reasons as string[]).join('; ')}. ${todo}`, '/loyalty', key, { profileId: (await this.prisma.loyaltyAccount.findUnique({ where: { id: a.accountId }, select: { profileId: true } }))?.profileId });
        if (!before) n++;
      }
    }
    return n;
  }
}

@Module({ imports: [LoyaltyCoreModule, NotificationsModule], providers: [LoyaltyAutomationService, LoyaltyRefreshJobs, TokensService], exports: [LoyaltyAutomationService, LoyaltyRefreshJobs] })
export class LoyaltyAutomationCoreModule {}

@Module({ imports: [LoyaltyCoreModule, LoyaltyAutomationCoreModule, BenefitAuditModule, MailboxCoreModule], controllers: [LoyaltyIngestController, LoyaltyAutomationController], providers: [TokensService] })
export class LoyaltyAutomationModule {}
