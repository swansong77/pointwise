import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsEnum, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { CertificateCategory, CredentialMode, ExpirationPolicyType, LoyaltyEventKind, LoyaltyKind, LoyaltySource, MembershipKind, StatusKind } from '@prisma/client';

const str = (max: number) => [IsString(), MaxLength(max)];
void str;

export class CreateAccountDto {
  @ApiProperty() @IsUUID() profileId: string;
  @ApiPropertyOptional({ description: 'registry program code, e.g. AA_AADVANTAGE' }) @IsOptional() @IsString() @MaxLength(40) programCode?: string;
  @ApiPropertyOptional({ description: 'bank currency code, e.g. AMEX_MR' }) @IsOptional() @IsString() @MaxLength(40) currencyCode?: string;
  @ApiPropertyOptional({ description: 'a program that is not in the registry' }) @IsOptional() @IsString() @MinLength(2) @MaxLength(80) customName?: string;
  @ApiPropertyOptional({ enum: LoyaltyKind }) @IsOptional() @IsEnum(LoyaltyKind) customKind?: LoyaltyKind;
  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(0) @Max(100) customCentsPerPoint?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(60) nickname?: string;
  @ApiPropertyOptional({ description: 'stored encrypted; only the last 4 characters are shown' }) @IsOptional() @IsString() @MaxLength(40) accountNumber?: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() memberSince?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(1_000_000_000) balance?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(1_000_000_000) pendingBalance?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(2_000_000_000) lifetimePoints?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(60) statusLevel?: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() statusDeadline?: string;
  @ApiPropertyOptional({ description: 'expiry date you know from the program (overrides the prediction)' }) @IsOptional() @IsDateString() expiresAt?: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() lastActivityAt?: string;
  @ApiPropertyOptional({ enum: LoyaltySource }) @IsOptional() @IsEnum(LoyaltySource) source?: LoyaltySource;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() transferable?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) notes?: string;
  @ApiPropertyOptional({ description: 'false for an account no longer in use' }) @IsOptional() @IsBoolean() active?: boolean;
}

export class UpdateAccountDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(60) nickname?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(40) accountNumber?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(1_000_000_000) balance?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(1_000_000_000) pendingBalance?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(2_000_000_000) lifetimePoints?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(60) statusLevel?: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() statusDeadline?: string;
  @ApiPropertyOptional({ description: 'null clears the override' }) @IsOptional() @IsDateString() expiresAt?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsDateString() lastActivityAt?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() transferable?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) notes?: string;
  @ApiPropertyOptional({ description: 'your own value per point for this account; null uses the program value' }) @IsOptional() @IsNumber() @Min(0) @Max(100) customCentsPerPoint?: number | null;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() active?: boolean;
  @ApiPropertyOptional({ description: 'replace a higher-confidence stored value with this manual entry' }) @IsOptional() @IsBoolean() force?: boolean;
  // the edit form's settings
  @ApiPropertyOptional({ description: 'move the account to another household member (Account Owner)' }) @IsOptional() @IsUUID() profileId?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() archived?: boolean;
  @ApiPropertyOptional({ description: "Don't expire: no expiry prediction or alerts" }) @IsOptional() @IsBoolean() doNotExpire?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() backgroundUpdating?: boolean;
  @ApiPropertyOptional({ description: "Don't update: never refreshed; turns off Background updating, Balance Watch and Auto-login" }) @IsOptional() @IsBoolean() dontUpdate?: boolean;
  @ApiPropertyOptional({ description: 'needs a stored sign-in' }) @IsOptional() @IsBoolean() autoLogin?: boolean;
  @ApiPropertyOptional({ enum: CredentialMode, description: 'the live source: EXTENSION, SERVER_VAULT or MANUAL (none). EMAIL (from older clients) means MANUAL with e-mail updates on' }) @IsOptional() @IsEnum(CredentialMode) credentialMode?: CredentialMode;
  @ApiPropertyOptional({ description: 'program e-mails may update this account, alongside the live source' }) @IsOptional() @IsBoolean() emailUpdates?: boolean;
  @ApiPropertyOptional({ type: () => BalanceWatchDto, nullable: true, description: 'null stops watching' }) @IsOptional() @ValidateNested() @Type(() => BalanceWatchDto) balanceWatch?: BalanceWatchDto | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsInt() @Min(0) @Max(2_000_000_000) goalPoints?: number | null;
  @ApiPropertyOptional({ enum: ExpirationPolicyType, nullable: true, description: "this account's own expiry rule; null follows the program" }) @IsOptional() @IsEnum(ExpirationPolicyType) expiryPolicyType?: ExpirationPolicyType | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsInt() @Min(1) @Max(240) expiryPolicyMonths?: number | null;
}

export class ProgramPolicyDto {
  @ApiProperty({ enum: ExpirationPolicyType }) @IsEnum(ExpirationPolicyType) policyType: ExpirationPolicyType;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(240) months?: number;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) resetConditions?: string[];
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) note?: string;
  @ApiProperty({ description: 'where the rule comes from (a terms page)' }) @IsString() @MinLength(3) @MaxLength(300) source: string;
  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() verified?: boolean;
}

/** Balance Watch: an expected transfer of points into this account. */
export class BalanceWatchDto {
  @ApiPropertyOptional({ description: 'where the points come from, e.g. Amex Membership Rewards' }) @IsOptional() @IsString() @MaxLength(80) source?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(1_000_000_000) expectedPoints?: number;
  @ApiPropertyOptional() @IsOptional() @IsDateString() requestedAt?: string;
}

export class CredentialDto {
  @ApiProperty({ description: 'the program sign-in (member number, user name or e-mail)' }) @IsString() @MinLength(1) @MaxLength(120) login: string;
  @ApiPropertyOptional({ description: "the program's second sign-in field (a last name, a PIN)" }) @IsOptional() @IsString() @MaxLength(120) login2?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) login3?: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(200) password: string;
}

export class RevealDto {
  @ApiProperty({ description: 'your PointWise password' }) @IsString() @MinLength(1) @MaxLength(200) password: string;
}

export class DashboardQuery {
  @ApiPropertyOptional({ enum: ['active', 'archived'] }) @IsOptional() @IsIn(['active', 'archived']) tab?: 'active' | 'archived';
  @ApiPropertyOptional({ description: 'one household member' }) @IsOptional() @IsUUID() profileId?: string;
}

export class ConfirmChangesDto {
  @ApiPropertyOptional({ type: [String], description: 'the changes to confirm; all unconfirmed balance changes when left out' }) @IsOptional() @IsArray() @ArrayMaxSize(500) @IsUUID('4', { each: true }) ids?: string[];
}

export class CatalogQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) q?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(40) category?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
}

export class AccountEventDto {
  @ApiProperty({ enum: LoyaltyEventKind }) @IsEnum(LoyaltyEventKind) kind: LoyaltyEventKind;
  @ApiProperty({ description: 'points moved (positive); ignored for SNAPSHOT, where balance is the new balance' }) @IsInt() @Min(0) @Max(1_000_000_000) points: number;
  @ApiPropertyOptional({ description: 'SNAPSHOT / ADJUST: the balance after this event' }) @IsOptional() @IsInt() @Min(0) @Max(1_000_000_000) balance?: number;
  @ApiPropertyOptional() @IsOptional() @IsDateString() occurredAt?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) note?: string;
}

export class CertificateDto {
  @ApiProperty() @IsUUID() profileId: string;
  @ApiProperty({ enum: CertificateCategory }) @IsEnum(CertificateCategory) category: CertificateCategory;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(60) subtype?: string;
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(120) name: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(60) programCode?: string;
  @ApiPropertyOptional({ description: 'the program name, when it is not in the registry' }) @IsOptional() @IsString() @MaxLength(80) programName?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() accountId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(40) number?: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() issuedAt?: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() expiresAt?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(99) quantity?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(1_000_000) pointCap?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) restrictions?: string;
  @ApiPropertyOptional({ description: 'eligible hotels / brands or routes' }) @IsOptional() @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) @MaxLength(80, { each: true }) eligible?: string[];
  @ApiPropertyOptional({ description: 'e.g. 2026-12-18..2027-01-02; 2027-03-01..2027-03-10' }) @IsOptional() @IsString() @MaxLength(500) blackout?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) fareClasses?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() transferable?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(100_000_000) potentialValueCents?: number;
  @ApiPropertyOptional({ description: 'cash value of a travel credit' }) @IsOptional() @IsInt() @Min(0) @Max(100_000_000) valueCents?: number;
  @ApiPropertyOptional({ enum: ['AVAILABLE', 'RESERVED', 'USED', 'EXPIRED', 'CANCELLED'] }) @IsOptional() @IsIn(['AVAILABLE', 'RESERVED', 'USED', 'EXPIRED', 'CANCELLED']) status?: 'AVAILABLE' | 'RESERVED' | 'USED' | 'EXPIRED' | 'CANCELLED';
}

export class UpdateCertificateDto {
  @ApiPropertyOptional() @IsOptional() @IsDateString() expiresAt?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(99) quantity?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(100_000_000) potentialValueCents?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) restrictions?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) blackout?: string;
  @ApiPropertyOptional({ enum: ['AVAILABLE', 'RESERVED', 'USED', 'EXPIRED', 'CANCELLED'] }) @IsOptional() @IsIn(['AVAILABLE', 'RESERVED', 'USED', 'EXPIRED', 'CANCELLED']) status?: 'AVAILABLE' | 'RESERVED' | 'USED' | 'EXPIRED' | 'CANCELLED';
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) usageNote?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(100_000_000) valueCents?: number;
}

const CREDIT_STATUSES = ['AVAILABLE', 'RESERVED', 'USED', 'EXPIRED'] as const;

/** A program credit (TravelBank cash, Travel Funds, an F&B credit): kept as a travel credit of that program. */
export class ProgramCreditDto {
  @ApiProperty() @IsUUID() profileId: string;
  @ApiPropertyOptional({ description: 'registry program or bank currency code, e.g. UA_MILEAGEPLUS or C1_MILES' }) @IsOptional() @IsString() @MaxLength(40) programCode?: string;
  @ApiPropertyOptional({ description: 'the program name, when it is not in the registry' }) @IsOptional() @IsString() @MaxLength(80) programName?: string;
  @ApiProperty({ example: 'TravelBank cash' }) @IsString() @MinLength(2) @MaxLength(120) type: string;
  @ApiPropertyOptional({ description: 'available balance in cents' }) @IsOptional() @IsInt() @Min(0) @Max(100_000_000) balanceCents?: number;
  @ApiPropertyOptional({ description: 'yearly value in cents' }) @IsOptional() @IsInt() @Min(0) @Max(100_000_000) annualCents?: number;
  @ApiPropertyOptional({ example: 'Calendar year' }) @IsOptional() @IsString() @MaxLength(120) resets?: string;
  @ApiPropertyOptional({ description: 'the card or benefit it comes from', example: 'United Explorer' }) @IsOptional() @IsString() @MaxLength(60) source?: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() expiresAt?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) notes?: string;
  @ApiPropertyOptional({ enum: CREDIT_STATUSES }) @IsOptional() @IsIn(CREDIT_STATUSES) status?: (typeof CREDIT_STATUSES)[number];
}

/** What is not sent is kept; null clears the expiry date, the yearly value, the reset rule, the notes or the source. */
export class UpdateProgramCreditDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(2) @MaxLength(120) type?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(100_000_000) balanceCents?: number;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsInt() @Min(0) @Max(100_000_000) annualCents?: number | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @MaxLength(120) resets?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @MaxLength(60) source?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsDateString() expiresAt?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @MaxLength(300) notes?: string | null;
  @ApiPropertyOptional({ enum: CREDIT_STATUSES }) @IsOptional() @IsIn(CREDIT_STATUSES) status?: (typeof CREDIT_STATUSES)[number];
}

export class ProgramCreditQuery {
  @ApiPropertyOptional({ description: 'one household member only' }) @IsOptional() @IsUUID() memberId?: string;
}

export class CertificateQuery {
  @ApiPropertyOptional({ enum: CertificateCategory }) @IsOptional() @IsEnum(CertificateCategory) category?: CertificateCategory;
}

export class StayDto {
  @ApiProperty() @IsString() @MaxLength(120) hotel: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) brand?: string;
  @ApiProperty() @IsInt() @Min(0) @Max(1_000_000) pointsPerNight: number;
  @ApiProperty() @IsInt() @Min(0) @Max(100_000_000) cashRateCents: number;
  @ApiProperty() @IsDateString() checkIn: string;
}

export class RedemptionCheckDto {
  @ApiProperty({ type: [StayDto] }) @IsArray() @ArrayMaxSize(20) @Type(() => StayDto) stays: StayDto[];
}

export class CashbackBalanceDto {
  @ApiProperty() @IsUUID() profileId: string;
  @ApiProperty({ description: 'cash-back site code, e.g. rakuten' }) @IsString() @MaxLength(60) siteCode: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(100_000_000) balanceCents?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(100_000_000) pendingCents?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(1_000_000_000) lifetimeCents?: number;
  @ApiPropertyOptional({ description: 'null clears it' }) @IsOptional() @IsDateString() expiresAt?: string | null;
}

export class StatusDto {
  @ApiProperty() @IsUUID() profileId: string;
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(80) programName: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(60) programCode?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() accountId?: string;
  @ApiProperty({ enum: StatusKind }) @IsEnum(StatusKind) kind: StatusKind;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(60) level: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() earnedAt?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() lifetime?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsDateString() periodStart?: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() expiresAt?: string;
  @ApiPropertyOptional({ description: 'nights, segments, PQP, points, spend' }) @IsOptional() @IsString() @MaxLength(40) metric?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(100_000_000) progress?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(100_000_000) required?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() maintained?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) renewalRequirement?: string;
  @ApiPropertyOptional() @IsOptional() @IsArray() @ArrayMaxSize(30) @IsString({ each: true }) @MaxLength(120, { each: true }) benefits?: string[];
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(100_000_000) valueCents?: number;
}

export class UpdateStatusDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(60) level?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() lifetime?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsDateString() expiresAt?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(100_000_000) progress?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(100_000_000) required?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() maintained?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(100_000_000) valueCents?: number;
}

export class MembershipDto {
  @ApiProperty() @IsUUID() profileId: string;
  @ApiProperty({ enum: MembershipKind }) @IsEnum(MembershipKind) kind: MembershipKind;
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(100) name: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() joinedAt?: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() renewalAt?: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() expiresAt?: string;
  @ApiPropertyOptional({ description: 'stored encrypted; only the last 4 characters are shown' }) @IsOptional() @IsString() @MaxLength(40) memberNumber?: string;
  @ApiPropertyOptional() @IsOptional() @IsArray() @ArrayMaxSize(30) @IsString({ each: true }) @MaxLength(120, { each: true }) benefits?: string[];
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(10_000_000) renewalCostCents?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) renewalMethod?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() autoRenew?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsUUID() linkedWalletCardId?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(10_000_000) annualValueCents?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class UpdateMembershipDto {
  @ApiPropertyOptional() @IsOptional() @IsDateString() renewalAt?: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() expiresAt?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(10_000_000) renewalCostCents?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() autoRenew?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(10_000_000) annualValueCents?: number;
  @ApiPropertyOptional() @IsOptional() @IsUUID() linkedWalletCardId?: string;
}

export class BonusRecordDto {
  @ApiProperty() @IsString() @MaxLength(40) currency: string;
  @ApiProperty() @IsString() @MaxLength(40) program: string;
  @ApiProperty() @IsInt() @Min(1) @Max(500) bonusPercent: number;
  @ApiProperty() @IsDateString() startsAt: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() endsAt?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) source?: string;
}

export class RedemptionPlanDto {
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(120) destination: string;
  @ApiPropertyOptional({ default: 5 }) @IsOptional() @IsInt() @Min(1) @Max(30) nights?: number;
  @ApiPropertyOptional({ default: 2 }) @IsOptional() @IsInt() @Min(1) @Max(10) travelers?: number;
  @ApiPropertyOptional({ description: 'cash price of a night, to value the points' }) @IsOptional() @IsInt() @Min(1000) @Max(10_000_000) cashRateCents?: number;
  @ApiPropertyOptional({ enum: ['ECONOMY', 'PREMIUM_ECONOMY', 'BUSINESS', 'FIRST'] }) @IsOptional() @IsIn(['ECONOMY', 'PREMIUM_ECONOMY', 'BUSINESS', 'FIRST']) cabin?: 'ECONOMY' | 'PREMIUM_ECONOMY' | 'BUSINESS' | 'FIRST';
  @ApiPropertyOptional({ enum: ['BOTH', 'HOTEL', 'FLIGHT'] }) @IsOptional() @IsIn(['BOTH', 'HOTEL', 'FLIGHT']) include?: 'BOTH' | 'HOTEL' | 'FLIGHT';
  @ApiPropertyOptional() @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) @MaxLength(60, { each: true }) hotelPrefs?: string[];
  @ApiPropertyOptional() @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) @MaxLength(60, { each: true }) airlinePrefs?: string[];
}

export class AwardTripDto {
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(120) destination: string;
  @ApiProperty() @IsDateString() dateFrom: string;
  @ApiProperty() @IsDateString() dateTo: string;
  @ApiProperty({ enum: ['ECONOMY', 'PREMIUM_ECONOMY', 'BUSINESS', 'FIRST'] }) @IsIn(['ECONOMY', 'PREMIUM_ECONOMY', 'BUSINESS', 'FIRST']) cabin: 'ECONOMY' | 'PREMIUM_ECONOMY' | 'BUSINESS' | 'FIRST';
  @ApiPropertyOptional({ enum: ['DOMESTIC', 'SHORT_INTERNATIONAL', 'LONG_HAUL'] }) @IsOptional() @IsIn(['DOMESTIC', 'SHORT_INTERNATIONAL', 'LONG_HAUL']) region?: 'DOMESTIC' | 'SHORT_INTERNATIONAL' | 'LONG_HAUL';
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(9) travelers?: number;
  @ApiPropertyOptional({ description: 'exact points for the award if you know them (otherwise a coarse estimate is used)' }) @IsOptional() @IsInt() @Min(1) @Max(5_000_000) pointsNeeded?: number;
  @ApiPropertyOptional() @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) @MaxLength(60, { each: true }) airlinePrefs?: string[];
  @ApiPropertyOptional() @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) @MaxLength(60, { each: true }) hotelPrefs?: string[];
  @ApiPropertyOptional() @IsOptional() @IsUUID() bookerProfileId?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() save?: boolean;
}

export class ReconcileAccountDto {
  @ApiProperty({ enum: ['CALCULATED', 'REPORTED'] }) @IsIn(['CALCULATED', 'REPORTED']) mode: 'CALCULATED' | 'REPORTED';
}
