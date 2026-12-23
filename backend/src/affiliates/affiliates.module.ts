import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { randomBytes } from 'crypto';
import type { Response } from 'express';
import { AuthUser, CurrentUser, Public, Roles } from '../common/decorators';
import { RolesGuard } from '../common/guards';
import { PrismaService } from '../common/prisma.service';

export function assertSafeHttpsUrl(raw: string | null | undefined): string {
  if (!raw) throw new NotFoundException('Destination link not configured');
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new BadRequestException('Invalid destination URL');
  }
  if (u.protocol !== 'https:') throw new BadRequestException('Only HTTPS destinations are permitted');
  return u.toString();
}

export function buildPortalTarget(
  template: string | null | undefined,
  homeUrl: string,
  params: { slug: string; host?: string | null; subId: string; merchantUrl?: string | null },
): string {
  if (!template) return assertSafeHttpsUrl(homeUrl);
  const resolved = template
    .replace(/\{slug\}/g, encodeURIComponent(params.slug))
    .replace(/\{host\}/g, encodeURIComponent(params.host ?? params.slug))
    .replace(/\{subId\}/g, encodeURIComponent(params.subId))
    .replace(/\{url\}/g, encodeURIComponent(params.merchantUrl ?? (params.host ? `https://${params.host}` : homeUrl)));
  return assertSafeHttpsUrl(resolved);
}

export class RecordBoostDto {
  @ApiProperty() @IsString() @MaxLength(64) subId!: string;
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1) @Max(10_000_000) grossCommissionCents!: number;
  @ApiPropertyOptional({ enum: ['PENDING', 'CONFIRMED', 'PAID'] })
  @IsOptional()
  @IsIn(['PENDING', 'CONFIRMED', 'PAID'])
  status?: 'PENDING' | 'CONFIRMED' | 'PAID';
}

@Injectable()
export class AffiliatesService {
  constructor(private readonly prisma: PrismaService) {}

  async cardRedirect(cardSlug: string, userId: string | null, sourcePage = 'next-card') {
    const card = await this.prisma.creditCard.findFirst({
      where: { slug: cardSlug, ownerId: null, isActive: true },
      select: { slug: true, applyUrl: true, affiliateUrl: true },
    });
    if (!card) throw new NotFoundException('Card not found');
    const url = assertSafeHttpsUrl(card.affiliateUrl ?? card.applyUrl);
    const subId = `pwc_${randomBytes(10).toString('hex')}`;
    await this.prisma.affiliateClick.create({
      data: {
        userId,
        kind: 'CARD',
        targetSlug: card.slug,
        subId,
        sourcePage: sourcePage.slice(0, 80),
        targetUrl: url,
      },
    });
    return { url, subId };
  }

  async portalRedirect(siteCode: string, merchantSlug: string, userId: string | null, sourcePage = 'cashback') {
    const [site, merchant] = await Promise.all([
      this.prisma.cashbackSite.findFirst({ where: { code: siteCode, isActive: true } }),
      this.prisma.merchant.findFirst({ where: { slug: merchantSlug.toLowerCase() }, select: { slug: true, hosts: true } }),
    ]);
    if (!site) throw new NotFoundException('Cash-back site not found');
    const subId = `pwp_${randomBytes(10).toString('hex')}`;
    const host = merchant?.hosts?.[0] ?? null;
    const url = buildPortalTarget(site.affiliateUrlTemplate ?? site.storeUrlTemplate, site.homeUrl, {
      slug: merchant?.slug ?? merchantSlug.toLowerCase(),
      host,
      subId,
      merchantUrl: host ? `https://${host}` : null,
    });
    await this.prisma.affiliateClick.create({
      data: {
        userId,
        kind: 'PORTAL',
        targetSlug: merchantSlug.toLowerCase().slice(0, 120),
        portalCode: site.code,
        subId,
        sourcePage: sourcePage.slice(0, 80),
        targetUrl: url,
      },
    });
    return { url, subId, boostShareBps: site.boostShareBps };
  }

  async recordBoostCommission(dto: RecordBoostDto, now = new Date()) {
    const click = await this.prisma.affiliateClick.findUnique({ where: { subId: dto.subId } });
    if (!click || click.kind !== 'PORTAL' || !click.portalCode || !click.userId) {
      throw new NotFoundException('Portal affiliate click for subId not found or unattributed');
    }
    const site = await this.prisma.cashbackSite.findUnique({ where: { code: click.portalCode } });
    if (!site) throw new NotFoundException('Cash-back site not found');
    const status = dto.status ?? 'CONFIRMED';
    const userShareCents = Math.round((dto.grossCommissionCents * site.boostShareBps) / 10_000);
    const settled = status === 'CONFIRMED' || status === 'PAID';
    return this.prisma.$transaction(async (tx) => {
      // one commission per click; the lock makes a repeated report wait for the first one instead of paying twice
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${click.subId}))`;
      const before = await tx.boostEarning.findFirst({ where: { subId: click.subId } });
      const wasSettled = before?.status === 'CONFIRMED' || before?.status === 'PAID';
      if (before && wasSettled) {
        // already on the member's balance: only the step to PAID is still open
        if (status !== 'PAID' || before.status === 'PAID') return before;
        return tx.boostEarning.update({ where: { id: before.id }, data: { status } });
      }
      const data = { grossCommissionCents: dto.grossCommissionCents, userShareCents, status, confirmedAt: settled ? now : null };
      const earning = before
        ? await tx.boostEarning.update({ where: { id: before.id }, data })
        : await tx.boostEarning.create({ data: { userId: click.userId!, siteId: site.id, clickId: click.id, subId: click.subId, ...data } });
      if (settled && userShareCents > 0) {
        const acct = await tx.userCashbackAccount.findFirst({ where: { userId: click.userId!, siteId: site.id }, orderBy: { createdAt: 'asc' } });
        if (acct) {
          await tx.userCashbackAccount.update({
            where: { id: acct.id },
            data: { balanceCents: { increment: userShareCents }, lifetimeCents: { increment: userShareCents }, balanceUpdatedAt: now },
          });
        }
      }
      return earning;
    });
  }

  async userBoostSummary(userId: string) {
    const rows = await this.prisma.boostEarning.findMany({
      where: { userId },
      include: { site: { select: { code: true, name: true, boostShareBps: true } } },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return {
      totals: {
        pendingCents: rows.filter((r) => r.status === 'PENDING').reduce((s, r) => s + r.userShareCents, 0),
        confirmedCents: rows.filter((r) => r.status === 'CONFIRMED').reduce((s, r) => s + r.userShareCents, 0),
        paidCents: rows.filter((r) => r.status === 'PAID').reduce((s, r) => s + r.userShareCents, 0),
      },
      earnings: rows,
    };
  }
}

@ApiTags('affiliates')
@ApiBearerAuth()
@Controller('affiliates')
export class AffiliatesController {
  constructor(private readonly svc: AffiliatesService) {}

  @Get('boost')
  boost(@CurrentUser() u: AuthUser) {
    return this.svc.userBoostSummary(u.sub);
  }

  @Get('card/:slug')
  cardUrl(@CurrentUser() u: AuthUser, @Param('slug') slug: string, @Query('source') source?: string) {
    return this.svc.cardRedirect(slug, u.sub, source);
  }

  @Get('portal/:siteCode/:merchantSlug')
  portalUrl(
    @CurrentUser() u: AuthUser,
    @Param('siteCode') siteCode: string,
    @Param('merchantSlug') merchantSlug: string,
    @Query('source') source?: string,
  ) {
    return this.svc.portalRedirect(siteCode, merchantSlug, u.sub, source);
  }
}

@ApiTags('affiliates')
@Public()
@Controller('go')
export class GoController {
  constructor(private readonly svc: AffiliatesService) {}

  @Get('card/:slug')
  async goCard(@Param('slug') slug: string, @Query('source') source: string | undefined, @Res() res: Response) {
    const { url } = await this.svc.cardRedirect(slug, null, source);
    return res.redirect(302, url);
  }

  @Get('portal/:siteCode/:merchantSlug')
  async goPortal(
    @Param('siteCode') siteCode: string,
    @Param('merchantSlug') merchantSlug: string,
    @Query('source') source: string | undefined,
    @Res() res: Response,
  ) {
    const { url } = await this.svc.portalRedirect(siteCode, merchantSlug, null, source);
    return res.redirect(302, url);
  }
}

@ApiTags('admin-affiliates')
@ApiBearerAuth()
@UseGuards(RolesGuard)
@Roles('ADMIN')
@Controller('admin/affiliates')
export class AffiliatesAdminController {
  constructor(private readonly svc: AffiliatesService) {}

  @Post('boost')
  recordBoost(@Body() dto: RecordBoostDto) {
    return this.svc.recordBoostCommission(dto);
  }
}

@Module({
  controllers: [AffiliatesController, GoController, AffiliatesAdminController],
  providers: [AffiliatesService],
  exports: [AffiliatesService],
})
export class AffiliatesModule {}
