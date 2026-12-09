import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Injectable,
  Module,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';
import { createHash, randomBytes } from 'crypto';
import type { Request } from 'express';
import { CashbackCoreModule } from '../cashback/cashback.module';
import { CashbackService } from '../cashback/cashback.service';
import { AuthUser, CurrentUser, Public } from '../common/decorators';
import { PrismaService } from '../common/prisma.service';
import { RecommendationsService } from '../recommendations/recommendations.service';

export const COMPANION_SCOPE = 'companion:recommend';
const ACCEPTED_SCOPES = [COMPANION_SCOPE, 'offers:ingest', 'cards:ingest', 'loyalty:ingest'];
const PAT_PREFIX = 'pw_pat_';
const MAX_TOKENS = 10;
const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');

export class CreateCompanionTokenDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(60) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() includeAutologin?: boolean;
}

export function normalizeHost(raw: string): string {
  return raw.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0].split(':')[0].replace(/^www\./, '');
}

@Injectable()
export class CompanionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly recommendations: RecommendationsService,
    private readonly cashback: CashbackService,
  ) {}

  async verifyToken(rawAuth: string | undefined): Promise<string | null> {
    const token = rawAuth?.startsWith('Bearer ') ? rawAuth.slice(7).trim() : undefined;
    if (!token || !token.startsWith(PAT_PREFIX) || token.length > 200) return null;
    const row = await this.prisma.personalAccessToken.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { user: { select: { deletedAt: true } } },
    });
    if (!row || row.revokedAt || (row.expiresAt && row.expiresAt < new Date()) || row.user.deletedAt) return null;
    if (!row.scopes.some((s) => ACCEPTED_SCOPES.includes(s))) return null;
    if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 60_000) {
      await this.prisma.personalAccessToken.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } }).catch(() => undefined);
    }
    return row.userId;
  }

  async createToken(userId: string, dto: CreateCompanionTokenDto = {}) {
    const count = await this.prisma.personalAccessToken.count({
      where: { userId, revokedAt: null, scopes: { has: COMPANION_SCOPE } },
    });
    if (count >= MAX_TOKENS) throw new BadRequestException(`Maximum of ${MAX_TOKENS} active companion tokens`);
    const token = PAT_PREFIX + randomBytes(32).toString('base64url');
    const scopes = [
      'loyalty:ingest',
      'offers:ingest',
      'cards:ingest',
      COMPANION_SCOPE,
      ...(dto.includeAutologin ? ['loyalty:autologin'] : []),
    ];
    const row = await this.prisma.personalAccessToken.create({
      data: {
        userId,
        name: (dto.name ?? 'PointWise Companion').slice(0, 60),
        prefix: token.slice(0, PAT_PREFIX.length + 6),
        tokenHash: hashToken(token),
        scopes,
        expiresAt: new Date(Date.now() + 90 * 86_400_000),
      },
    });
    return { id: row.id, name: row.name, token, scopes: row.scopes, expiresAt: row.expiresAt };
  }

  listTokens(userId: string) {
    return this.prisma.personalAccessToken.findMany({
      where: { userId, revokedAt: null, scopes: { has: COMPANION_SCOPE } },
      select: { id: true, name: true, prefix: true, scopes: true, lastUsedAt: true, expiresAt: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  async revokeToken(userId: string, id: string) {
    const r = await this.prisma.personalAccessToken.updateMany({
      where: { id, userId, revokedAt: null, scopes: { has: COMPANION_SCOPE } },
      data: { revokedAt: new Date() },
    });
    if (!r.count) throw new NotFoundException('Token not found');
  }

  /** Recommends Best Card, active Offers, Best Portal & Expected Total Stack Value for a merchant host. */
  async recommendForHost(userId: string, rawHost: string, amountCents = 10_000) {
    const host = normalizeHost(rawHost);
    if (!host) return { matched: false, merchant: null };
    const candidates = [host, `www.${host}`];
    const parts = host.split('.');
    if (parts.length > 2) candidates.push(parts.slice(-2).join('.'));
    const merchant = await this.prisma.merchant.findFirst({
      where: { hosts: { hasSome: [...new Set(candidates)] } },
      select: { id: true, slug: true, name: true, hosts: true },
    });
    if (!merchant) return { matched: false, merchant: null };

    const amount = Number.isFinite(amountCents) && amountCents > 0 ? Math.min(amountCents, 10_000_000) : 10_000;
    const rec = await this.recommendations.forMerchant(userId, merchant.id);
    const best = rec.ranked[0] ?? null;
    const cb = await this.cashback.recommendFor(userId, merchant.slug, amount, best?.name ?? null).catch(() => null);
    const bestPortal = cb?.pick
      ? {
          site: cb.pick.site,
          name: cb.pick.name,
          label: cb.pick.label,
          expectedCents: cb.pick.expectedCents,
          portalClickPath: cb.boostBySite?.[cb.pick.site]?.path ?? null,
          boostShareBps: cb.boostBySite?.[cb.pick.site]?.boostShareBps ?? 0,
        }
      : null;

    const earnCents = best ? Math.round((amount * best.centsPerDollar) / 100) : 0;
    const activeOffers = rec.offers.map((o) => ({
      id: o.id,
      title: o.offer.title,
      cardName: o.walletCard.card.name,
      valueCents: o.offer.valueCents,
      endsAt: o.offer.endsAt,
      activated: o.activationStatus === 'ACTIVATED' || o.activationStatus === 'NOT_REQUIRED',
    }));
    const offerBestCents = activeOffers.reduce((m, o) => Math.max(m, o.valueCents), 0);
    const expectedStackCents = earnCents + offerBestCents + (bestPortal?.expectedCents ?? 0);

    return {
      matched: true,
      merchant,
      amountCents: amount,
      bestCard: best
        ? {
            walletCardId: best.walletCardId,
            cardName: best.name,
            centsPerDollar: best.centsPerDollar,
            rateLabel: `${best.multiplier}x · ${best.centsPerDollar.toFixed(1)}¢/$`,
            reason: best.reason,
            isPinned: best.pinned,
            estimatedEarnCents: earnCents,
          }
        : null,
      activeOffers,
      bestPortal,
      expectedStackCents,
      plannerPath: `/offers/plan?merchant=${encodeURIComponent(merchant.slug)}`,
    };
  }
}

@ApiTags('companion')
@Controller('companion')
export class CompanionController {
  constructor(private readonly svc: CompanionService) {}

  @ApiBearerAuth()
  @Get('tokens')
  tokens(@CurrentUser() u: AuthUser) {
    return this.svc.listTokens(u.sub);
  }

  @ApiBearerAuth()
  @Post('tokens')
  create(@CurrentUser() u: AuthUser, @Body() dto: CreateCompanionTokenDto) {
    return this.svc.createToken(u.sub, dto);
  }

  @ApiBearerAuth()
  @Delete('tokens/:id')
  @HttpCode(204)
  revoke(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.revokeToken(u.sub, id);
  }

  @Public()
  @Get('recommend')
  async recommend(
    @Req() req: Request,
    @Query('host') host: string,
    @Query('amountCents') amountCents?: string,
  ) {
    const userId = await this.svc.verifyToken(req.headers.authorization);
    if (!userId) throw new UnauthorizedException('A valid PointWise Companion token is required');
    if (!host) throw new BadRequestException('host query parameter is required');
    return this.svc.recommendForHost(userId, host, amountCents ? Number(amountCents) : 10_000);
  }
}

@Module({
  imports: [CashbackCoreModule],
  controllers: [CompanionController],
  providers: [CompanionService],
  exports: [CompanionService],
})
export class CompanionModule {}
