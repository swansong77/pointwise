import { Body, Controller, Get, Headers, HttpCode, Module, Param, ParseUUIDPipe, Post, UnauthorizedException } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { PrismaService } from '../common/prisma.service';
import { channelScope } from '../common/channel-scope';
import { Public } from '../common/decorators';
import { TokensService } from '../ai/ai.controller';
import { EXTENSION_SCOPE as LOYALTY_SCOPE } from '../loyalty/loyalty-automation.service';
import { CARDS_SCOPE } from '../card-extension/card-extension.service';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, MemberSafe } from '../common/decorators';
import { CaptureCoreModule } from '../capture/capture.module';
import { LoyaltyAutomationCoreModule } from '../loyalty/loyalty-automation.module';
import { MailboxCoreModule } from '../mailbox/mailbox.module';
import { ConnectionsModule } from '../portfolio/connections';
import { LoyaltySyncModule } from '../loyaltysync/loyaltysync.module';
import { BenefitSyncModule } from '../benefitsync/benefitsync.module';
import { Scope, SyncStatusService } from './sync-status.service';

/** The owner sees the household; a member's own sign-in sees only their own targets. */
const scopeOf = (u: AuthUser): Scope => (u.member ? { ownerId: u.member.ownerId, profileId: u.member.profileId } : { ownerId: u.sub, profileId: null });

@ApiTags('sync-status')
@ApiBearerAuth()
@Controller('sync-status')
export class SyncStatusController {
  constructor(private readonly sync: SyncStatusService) {}

  @MemberSafe()
  @Get()
  @ApiOperation({ summary: 'Every loyalty account, card credits, offers account and card statement: last synced, source, next sync, status, action' })
  view(@CurrentUser() u: AuthUser) {
    return this.sync.view(scopeOf(u));
  }

  @MemberSafe()
  @Post('refresh-stale')
  @HttpCode(200)
  @ApiOperation({ summary: 'Dispatch every due target a connected channel can refresh; list what needs the browser extension' })
  refreshStale(@CurrentUser() u: AuthUser) {
    return this.sync.refreshStale(scopeOf(u));
  }

  @MemberSafe()
  @Post('loyalty/:accountId/retry')
  @HttpCode(200)
  @ApiOperation({ summary: "Refresh one loyalty account now through its own channel, or return what to do (the Accounts page's per-row Refresh)" })
  retryAccount(@CurrentUser() u: AuthUser, @Param('accountId', ParseUUIDPipe) accountId: string) {
    return this.sync.retryAccount(scopeOf(u), accountId);
  }

  @MemberSafe()
  @Post(':id/retry')
  @HttpCode(200)
  @ApiOperation({ summary: 'Clear the backoff and refresh now when a channel can; otherwise return what to do' })
  retry(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.sync.retry(scopeOf(u), id);
  }
}

export class ExtensionProgressDto {
  @IsUUID() targetId: string;
  @IsOptional() @IsUUID() householdMemberId?: string;
  @IsIn(['RUNNING', 'DONE', 'SIGN_IN', 'REFUSED', 'MISMATCH', 'SKIPPED', 'FAILED']) state: string;
  @IsOptional() @IsString() @MaxLength(300) message?: string;
}

/**
 * The browser extensions' side (their own tokens): which targets are due, so a supported site can be badged and a
 * guided refresh offered, and each step of that refresh. The loyalty extension sees loyalty accounts; the Cards
 * extension sees card credits, offers and statements.
 */
@ApiExcludeController()
@Public()
@Controller('sync-status/extension')
export class SyncStatusExtensionController {
  constructor(
    private readonly sync: SyncStatusService,
    private readonly tokens: TokensService,
    private readonly prisma: PrismaService,
  ) {}

  private async scope(auth: string | undefined): Promise<{ scope: Scope; kinds: Array<'LOYALTY_ACCOUNT' | 'CARD_CREDITS' | 'CARD_OFFERS' | 'CARD_STATEMENT'> }> {
    const token = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : undefined;
    const loyalty = await this.tokens.verify(token, LOYALTY_SCOPE);
    const cards = loyalty ? null : await this.tokens.verify(token, CARDS_SCOPE);
    const id = loyalty ?? cards;
    if (!id) throw new UnauthorizedException('A valid PointWise extension token is required.');
    const s = await channelScope(this.prisma, id);
    return { scope: { ownerId: s.ownerId, profileId: s.profileId }, kinds: loyalty ? ['LOYALTY_ACCOUNT'] : ['CARD_CREDITS', 'CARD_OFFERS', 'CARD_STATEMENT'] };
  }

  @Get()
  async list(@Headers('authorization') auth: string | undefined) {
    const { scope, kinds } = await this.scope(auth);
    return this.sync.forExtension(scope, kinds);
  }

  @Post('progress')
  @HttpCode(200)
  async progress(@Headers('authorization') auth: string | undefined, @Body() dto: ExtensionProgressDto) {
    const { scope } = await this.scope(auth);
    return this.sync.extensionProgress(scope, dto);
  }
}

/** The service alone, for the job worker. */
@Module({ imports: [LoyaltyAutomationCoreModule, CaptureCoreModule, MailboxCoreModule, ConnectionsModule, LoyaltySyncModule, BenefitSyncModule], providers: [SyncStatusService], exports: [SyncStatusService] })
export class SyncStatusCoreModule {}

@Module({ imports: [SyncStatusCoreModule], controllers: [SyncStatusController, SyncStatusExtensionController], providers: [TokensService] })
export class SyncStatusModule {}
