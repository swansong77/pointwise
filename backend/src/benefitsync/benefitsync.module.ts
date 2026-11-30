import { Body, Controller, Delete, Get, Headers, HttpCode, Module, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { IsIn, IsInt, IsOptional, IsPositive, IsString, IsUUID, Length, Max } from 'class-validator';
import type { Request } from 'express';
import { AuthUser, CurrentUser, Public } from '../common/decorators';
import { NotificationsModule } from '../notifications/notifications.service';
import { OfferAutomationCoreModule } from '../offer-automation/offer-automation.module';
import { BenefitSyncClient } from './benefitsync.client';
import { BenefitSyncService } from './benefitsync.service';

class ConnectDto {
  @IsString() @Length(2, 40) provider!: string;
  @IsIn(['API', 'EMAIL', 'AGENT']) tier!: 'API' | 'EMAIL' | 'AGENT';
  @IsOptional() @IsUUID() profileId?: string;
}

class OptimizeDto {
  @IsString() @Length(1, 120) merchant!: string;
  @IsOptional() @IsString() @Length(1, 40) category?: string;
  @IsInt() @IsPositive() @Max(100_000_00) amountCents!: number;
  @IsOptional() @IsIn(['PURCHASE', 'SUBSCRIPTION', 'TRAVEL', 'EXPENSE', 'MERCHANT']) kind?: string;
}

@ApiTags('benefitsync')
@Controller('integrations/benefitsync')
export class BenefitSyncController {
  constructor(private readonly svc: BenefitSyncService) {}

  @Get() status(@CurrentUser() u: AuthUser) {
    return this.svc.status(u.sub);
  }
  @Post('links') connect(@CurrentUser() u: AuthUser, @Body() dto: ConnectDto) {
    return this.svc.connect(u.sub, dto);
  }
  @Post('cards/sync') @HttpCode(200) cards(@CurrentUser() u: AuthUser) {
    return this.svc.pushCards(u.sub);
  }
  @Post('optimize') @HttpCode(200) optimize(@CurrentUser() u: AuthUser, @Body() dto: OptimizeDto) {
    return this.svc.optimize(u.sub, dto);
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

  /** BenefitSync → PointWise events. Signature-verified; no user token. */
  @Public()
  @SkipThrottle()
  @Post('webhook')
  @HttpCode(200)
  @ApiExcludeEndpoint()
  webhook(@Req() req: Request, @Headers('x-sync-signature') sig?: string) {
    return this.svc.webhook(Buffer.isBuffer(req.body) ? req.body : Buffer.from(''), sig);
  }
}

@Module({ imports: [NotificationsModule, OfferAutomationCoreModule], controllers: [BenefitSyncController], providers: [BenefitSyncService, BenefitSyncClient] })
export class BenefitSyncModule {}
