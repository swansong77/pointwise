import { Body, Controller, Delete, Get, Headers, HttpCode, Module, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { IsBoolean, IsIn, IsInt, IsOptional, IsPositive, IsString, IsUUID, Length, Matches, Max } from 'class-validator';
import type { Request } from 'express';
import { AuthUser, CurrentUser, Public } from '../common/decorators';
import { NotificationsModule } from '../notifications/notifications.service';
import { OfferAutomationCoreModule } from '../offer-automation/offer-automation.module';
import { BenefitSyncClient } from './benefitsync.client';
import { BenefitSyncService } from './benefitsync.service';

/** override: the member confirms a sync before the service's minimum gap (its other limits still apply) */
class SyncNowDto {
  @IsOptional() @IsBoolean() override?: boolean;
}

class CodeDto {
  @IsString() @Matches(/^[A-Za-z0-9 ]{4,14}$/) code!: string;
}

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
  @Post('links/:id/sync') @HttpCode(200) sync(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SyncNowDto) {
    return this.svc.syncNow(u.sub, id, dto?.override === true);
  }
  @Post('links/:id/resume') @HttpCode(200) resume(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.resume(u.sub, id);
  }
  @Get('prompts') prompts(@CurrentUser() u: AuthUser) {
    return this.svc.prompts(u.sub);
  }
  /** the member's verification code for a sign-in that is waiting right now; passed through, never stored */
  @Post('prompts/:id/code') @HttpCode(202) @Throttle({ default: { limit: 5, ttl: 60_000 } }) code(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() body: CodeDto) {
    return this.svc.sendCode(u.sub, id, body.code);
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

@Module({ imports: [NotificationsModule, OfferAutomationCoreModule], controllers: [BenefitSyncController], providers: [BenefitSyncService, BenefitSyncClient], exports: [BenefitSyncService] })
export class BenefitSyncModule {}
