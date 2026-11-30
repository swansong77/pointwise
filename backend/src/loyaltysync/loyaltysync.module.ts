import { Body, Controller, Delete, Get, Headers, HttpCode, Module, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { IsIn, IsOptional, IsString, IsUUID, Length } from 'class-validator';
import type { Request } from 'express';
import { AuthUser, CurrentUser, Public } from '../common/decorators';
import { LoyaltyIngestModule } from '../loyalty/loyalty-ingest.service';
import { NotificationsModule } from '../notifications/notifications.service';
import { LoyaltySyncClient } from './loyaltysync.client';
import { LoyaltySyncService } from './loyaltysync.service';

class ConnectDto {
  @IsString() @Length(2, 40) provider!: string;
  @IsIn(['API', 'EMAIL', 'AGENT']) tier!: 'API' | 'EMAIL' | 'AGENT';
  @IsOptional() @IsUUID() loyaltyAccountId?: string;
  @IsOptional() @IsUUID() profileId?: string;
}

@ApiTags('loyaltysync')
@Controller('integrations/loyaltysync')
export class LoyaltySyncController {
  constructor(private readonly svc: LoyaltySyncService) {}

  @Get() status(@CurrentUser() u: AuthUser) {
    return this.svc.status(u.sub);
  }
  @Post('links') connect(@CurrentUser() u: AuthUser, @Body() dto: ConnectDto) {
    return this.svc.connect(u.sub, dto);
  }
  @Get('links/:id') refresh(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.refresh(u.sub, id);
  }
  @Post('links/:id/sync') @HttpCode(200) sync(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.syncNow(u.sub, id);
  }
  @Post('links/:id/resume') @HttpCode(200) resume(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.resume(u.sub, id);
  }
  @Delete('links/:id') disconnect(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.disconnect(u.sub, id);
  }

  /** LoyaltySync → PointWise events. Signature-verified; no user token. */
  @Public()
  @SkipThrottle()
  @Post('webhook')
  @HttpCode(200)
  @ApiExcludeEndpoint()
  webhook(@Req() req: Request, @Headers('x-sync-signature') sig?: string, @Headers('x-loyaltysync-signature') legacy?: string) {
    return this.svc.webhook(Buffer.isBuffer(req.body) ? req.body : Buffer.from(''), sig ?? legacy);
  }
}

@Module({ imports: [LoyaltyIngestModule, NotificationsModule], controllers: [LoyaltySyncController], providers: [LoyaltySyncService, LoyaltySyncClient], exports: [LoyaltySyncService] })
export class LoyaltySyncModule {}
