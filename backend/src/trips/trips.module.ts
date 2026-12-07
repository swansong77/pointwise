import { Body, Controller, Delete, Get, HttpCode, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiPropertyOptional, ApiTags, PartialType } from '@nestjs/swagger';
import { ItineraryKind, Prisma } from '@prisma/client';
import { createHash } from 'crypto';
import { IsDateString, IsEnum, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';
import { AuthUser, CurrentUser } from '../common/decorators';
import { PrismaService } from '../common/prisma.service';
import { ParsedItinerary, parseItinerary } from '../domain/itinerary-email';

export class ItineraryDto {
  @ApiProperty({ enum: ItineraryKind }) @IsEnum(ItineraryKind) kind: ItineraryKind;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(80) provider: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(160) title: string;
  @ApiProperty() @IsDateString() startAt: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() endAt?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() profileId?: string;
  @ApiPropertyOptional({ description: 'only the last 4 characters are kept' }) @IsOptional() @IsString() @MaxLength(20) confirmation?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) origin?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) destination?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(10_000_000) pointsUsed?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(100_000_000) cashCents?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) notes?: string;
}
export class UpdateItineraryDto extends PartialType(ItineraryDto) {}

export class TripEmailDto {
  @ApiProperty({ description: 'the sender domain, e.g. united.com' }) @IsString() @MinLength(1) @MaxLength(120) fromDomain: string;
  @ApiProperty() @IsString() @MaxLength(300) subject: string;
  @ApiProperty({ description: 'the e-mail text; read and discarded, never stored' }) @IsString() @MinLength(10) @MaxLength(100_000) text: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() profileId?: string;
}

export class TripQuery {
  @ApiPropertyOptional({ enum: ['upcoming', 'past', 'all'] }) @IsOptional() @IsIn(['upcoming', 'past', 'all']) when?: 'upcoming' | 'past' | 'all';
  @ApiPropertyOptional() @IsOptional() @IsUUID() profileId?: string;
}

const last4 = (s: string | null | undefined) => (s ? s.replace(/\s+/g, '').toUpperCase().slice(-4) : null);

/** Trips and bookings (AwardWallet parity, Phase 4): a timeline of flights, stays and cars, by household member. */
@Injectable()
export class TripsService {
  constructor(private readonly prisma: PrismaService) {}

  private async member(userId: string, profileId?: string | null) {
    if (!profileId) return null;
    const p = await this.prisma.profile.findFirst({ where: { id: profileId, userId }, select: { id: true } });
    if (!p) throw new NotFoundException('Household member not found');
    return p.id;
  }

  private view(r: Prisma.ItineraryGetPayload<{ include: { profile: { select: { nickname: true } } } }>, now: Date) {
    const end = r.endAt ?? r.startAt;
    return { ...r, evidenceHash: undefined, member: r.profile?.nickname ?? null, profile: undefined, state: end.getTime() < now.getTime() - 86_400_000 ? 'PAST' : r.startAt.getTime() <= now.getTime() ? 'NOW' : 'UPCOMING' };
  }

  async list(userId: string, q: TripQuery = {}, now = new Date()) {
    if (q.profileId) await this.member(userId, q.profileId);
    const day = new Date(now.getTime() - 86_400_000);
    const when = q.when ?? 'upcoming';
    const where: Prisma.ItineraryWhereInput = {
      userId,
      ...(q.profileId ? { profileId: q.profileId } : {}),
      ...(when === 'upcoming' ? { OR: [{ endAt: { gte: day } }, { endAt: null, startAt: { gte: day } }] } : when === 'past' ? { OR: [{ endAt: { lt: day } }, { endAt: null, startAt: { lt: day } }] } : {}),
    };
    const rows = await this.prisma.itinerary.findMany({ where, include: { profile: { select: { nickname: true } } }, orderBy: { startAt: when === 'past' ? 'desc' : 'asc' }, take: 500 });
    return rows.map((r) => this.view(r, now));
  }

  async create(userId: string, dto: ItineraryDto, now = new Date()) {
    const profileId = await this.member(userId, dto.profileId);
    const row = await this.prisma.itinerary.create({
      data: { userId, profileId, kind: dto.kind, provider: dto.provider, title: dto.title, startAt: new Date(dto.startAt), endAt: dto.endAt ? new Date(dto.endAt) : null, confirmationLast4: last4(dto.confirmation), origin: dto.origin ?? null, destination: dto.destination ?? null, pointsUsed: dto.pointsUsed ?? null, cashCents: dto.cashCents ?? null, notes: dto.notes ?? null, source: 'MANUAL' },
      include: { profile: { select: { nickname: true } } },
    });
    return this.view(row, now);
  }

  async update(userId: string, id: string, dto: UpdateItineraryDto, now = new Date()) {
    const r = await this.prisma.itinerary.findFirst({ where: { id, userId } });
    if (!r) throw new NotFoundException('Trip not found');
    const profileId = dto.profileId !== undefined ? await this.member(userId, dto.profileId) : undefined;
    const row = await this.prisma.itinerary.update({
      where: { id },
      data: { kind: dto.kind, provider: dto.provider, title: dto.title, startAt: dto.startAt ? new Date(dto.startAt) : undefined, endAt: dto.endAt ? new Date(dto.endAt) : undefined, confirmationLast4: dto.confirmation !== undefined ? last4(dto.confirmation) : undefined, origin: dto.origin, destination: dto.destination, pointsUsed: dto.pointsUsed, cashCents: dto.cashCents, notes: dto.notes, ...(profileId !== undefined ? { profileId } : {}) },
      include: { profile: { select: { nickname: true } } },
    });
    return this.view(row, now);
  }

  async remove(userId: string, id: string) {
    const r = await this.prisma.itinerary.deleteMany({ where: { id, userId } });
    if (!r.count) throw new NotFoundException('Trip not found');
  }

  /** Saves a parsed confirmation once (the same e-mail twice adds nothing). Returns null for a duplicate. */
  async saveParsed(userId: string, profileId: string | null, p: ParsedItinerary, evidence: string, now = new Date()) {
    const evidenceHash = createHash('sha256').update(evidence).digest('hex');
    const dup = await this.prisma.itinerary.findFirst({ where: { userId, evidenceHash }, select: { id: true } });
    if (dup) return null;
    const row = await this.prisma.itinerary.create({
      data: { userId, profileId, kind: p.kind, provider: p.provider, programCode: p.programCode, title: p.title, confirmationLast4: p.confirmationLast4, startAt: p.startAt, endAt: p.endAt, origin: p.origin, destination: p.destination, pointsUsed: p.pointsUsed, cashCents: p.cashCents, source: 'EMAIL', evidenceHash },
      include: { profile: { select: { nickname: true } } },
    });
    return this.view(row, now);
  }

  /** A pasted confirmation e-mail: parsed, saved, and the text discarded. */
  async importEmail(userId: string, dto: TripEmailDto, now = new Date()) {
    const profileId = await this.member(userId, dto.profileId);
    const p = parseItinerary(dto.fromDomain, dto.subject, dto.text, now);
    if (!p) return { saved: false, reason: 'No booking with a date was found in this e-mail.' };
    const trip = await this.saveParsed(userId, profileId, p, `${dto.fromDomain}|${dto.subject}|${p.confirmationLast4 ?? ''}|${p.startAt.toISOString()}`, now);
    return trip ? { saved: true, trip } : { saved: false, reason: 'This booking is already in your trips.' };
  }
}

@ApiTags('trips')
@ApiBearerAuth()
@Controller('trips')
export class TripsController {
  constructor(private readonly trips: TripsService) {}
  @Get() list(@CurrentUser() u: AuthUser, @Query() q: TripQuery) {
    return this.trips.list(u.sub, q);
  }
  @Post() create(@CurrentUser() u: AuthUser, @Body() dto: ItineraryDto) {
    return this.trips.create(u.sub, dto);
  }
  @Post('import/email') @HttpCode(200) importEmail(@CurrentUser() u: AuthUser, @Body() dto: TripEmailDto) {
    return this.trips.importEmail(u.sub, dto);
  }
  @Patch(':id') update(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateItineraryDto) {
    return this.trips.update(u.sub, id, dto);
  }
  @Delete(':id') @HttpCode(204) remove(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.trips.remove(u.sub, id);
  }
}

@Module({ providers: [TripsService], exports: [TripsService] })
export class TripsCoreModule {}

@Module({ imports: [TripsCoreModule], controllers: [TripsController] })
export class TripsModule {}
