import { Controller, Get, HttpCode, Module, Param, ParseUUIDPipe, Post } from '@nestjs/common';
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
  @Post(':id/retry')
  @HttpCode(200)
  @ApiOperation({ summary: 'Clear the backoff and refresh now when a channel can; otherwise return what to do' })
  retry(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.sync.retry(scopeOf(u), id);
  }
}

/** The service alone, for the job worker. */
@Module({ imports: [LoyaltyAutomationCoreModule, CaptureCoreModule, MailboxCoreModule, ConnectionsModule, LoyaltySyncModule, BenefitSyncModule], providers: [SyncStatusService], exports: [SyncStatusService] })
export class SyncStatusCoreModule {}

@Module({ imports: [SyncStatusCoreModule], controllers: [SyncStatusController] })
export class SyncStatusModule {}
