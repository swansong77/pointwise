/**
 * Endpoints for the member's own Cards browser extension (extension-offers/, docs/cards-extension.md). A bearer token
 * with the `cards:ingest` scope is the only credential (issued with `offers:ingest` from Offers → Automation → Browser
 * extension). Statement files and page text are parsed and discarded; only the parsed rows, a hash and the period stay.
 */
import { Body, Controller, Get, Headers, HttpCode, Module, Post, UnauthorizedException, UploadedFile, UseInterceptors } from '@nestjs/common';
import { ApiExcludeController, ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { FileInterceptor } from '@nestjs/platform-express';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsInt, IsObject, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { Public } from '../common/decorators';
import { TokensService } from '../ai/ai.controller';
import { SpendCoreModule } from '../spend/spend.module';
import { MAX_PDF_BYTES } from '../spend/spend.service';
import { CARDS_SCOPE, CardExtensionService, type Upload } from './card-extension.service';

/** multipart fields arrive as strings */
const bool = () => Transform(({ value }) => value === true || value === 'true' || value === '1');

export class StatementUploadDto {
  @ApiProperty({ description: 'whose statement this is (a household member id)' }) @IsUUID() householdMemberId: string;
  @ApiPropertyOptional({ description: 'catalog issuer code of the bank tab (issuer-catalog.ts)' }) @IsOptional() @IsString() @Matches(/^[A-Z0-9_]{2,40}$/) issuerCode?: string;
  @ApiPropertyOptional({ description: 'the card, when the member chose it' }) @IsOptional() @IsUUID() walletCardId?: string;
  @ApiPropertyOptional() @IsOptional() @bool() @IsBoolean() confirmMember?: boolean;
  @ApiPropertyOptional({ description: 'import even when a statement for the same dates is already imported' }) @IsOptional() @bool() @IsBoolean() force?: boolean;
}

export class BenefitSnapshotDto {
  @ApiProperty() @IsUUID() householdMemberId: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(/^[A-Z0-9_]{2,40}$/) issuerCode?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() walletCardId?: string;
  @ApiPropertyOptional({ description: 'last 4 or 5 digits of the card the page shows' }) @IsOptional() @Matches(/^\d{4,5}$/) lastFour?: string;
  @ApiProperty({ description: 'the visible text of the benefits page; parsed then discarded' }) @IsString() @MinLength(10) @MaxLength(60_000) text: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(64) pageHash?: string;
  @ApiPropertyOptional({ description: 'When the extension read the page (ISO time); kept when at most a day old' }) @IsOptional() @IsDateString() capturedAt?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() preview?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() confirmMember?: boolean;
  @ApiPropertyOptional({ description: "the captured tab's path, no query string" }) @IsOptional() @Matches(/^\/[^?#\s]{0,200}$/) pagePath?: string;
  @ApiPropertyOptional({ description: 'counts of what the extension read (frames, shadow roots, collapsed sections)' }) @IsOptional() @IsObject() pageFacts?: Record<string, number>;
  @ApiPropertyOptional({ description: 'item keys the member unticked in the preview; they are not saved' }) @IsOptional() @IsArray() @ArrayMaxSize(80) @IsString({ each: true }) @MaxLength(100, { each: true }) skip?: string[];
}

export class ManualCreditEntryDto {
  @ApiProperty() @IsUUID() benefitId: string;
  @ApiProperty({ description: 'used this period, in total, in cents' }) @IsInt() @Min(0) @Max(100_000_000) usedCents: number;
  @ApiPropertyOptional({ description: 'the amount came from a statement credit seen on the bank page' }) @IsOptional() @IsBoolean() fromPage?: boolean;
}

export class ManualCreditsDto {
  @ApiProperty() @IsUUID() householdMemberId: string;
  @ApiProperty() @IsUUID() walletCardId: string;
  @ApiProperty({ type: [ManualCreditEntryDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(60) @ValidateNested({ each: true }) @Type(() => ManualCreditEntryDto) entries: ManualCreditEntryDto[];
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(64) pageHash?: string;
}

const upload = () => FileInterceptor('file', { limits: { fileSize: MAX_PDF_BYTES, files: 1, fields: 8 } });

@ApiExcludeController()
@Public()
@Controller('card-extension')
export class CardExtensionController {
  constructor(
    private readonly svc: CardExtensionService,
    private readonly tokens: TokensService,
  ) {}

  private async user(auth: string | undefined): Promise<string> {
    const token = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : undefined;
    const id = await this.tokens.verify(token, CARDS_SCOPE);
    if (!id) throw new UnauthorizedException('A valid PointWise Cards extension token is required (Offers → Automation → Browser extension → New token).');
    return id;
  }

  @Get('context') async context(@Headers('authorization') auth: string | undefined) {
    return this.svc.context(await this.user(auth));
  }

  @Post('statements/preview')
  @HttpCode(200)
  @UseInterceptors(upload())
  async preview(@Headers('authorization') auth: string | undefined, @Body() dto: StatementUploadDto, @UploadedFile() file?: Upload) {
    return this.svc.previewStatement(await this.user(auth), dto, file);
  }

  @Post('statements')
  @HttpCode(200)
  @UseInterceptors(upload())
  async import(@Headers('authorization') auth: string | undefined, @Body() dto: StatementUploadDto, @UploadedFile() file?: Upload) {
    return this.svc.importStatement(await this.user(auth), dto, file);
  }

  @Post('benefits/snapshot')
  @HttpCode(200)
  async benefits(@Headers('authorization') auth: string | undefined, @Body() dto: BenefitSnapshotDto) {
    return this.svc.benefitSnapshot(await this.user(auth), dto);
  }

  /** The member's own amounts for a card's credits (banks without a tracker page: the checklist). */
  @Post('benefits/manual')
  @HttpCode(200)
  async manual(@Headers('authorization') auth: string | undefined, @Body() dto: ManualCreditsDto) {
    return this.svc.manualCredits(await this.user(auth), dto);
  }
}

@Module({ imports: [SpendCoreModule], controllers: [CardExtensionController], providers: [CardExtensionService, TokensService] })
export class CardExtensionModule {}
