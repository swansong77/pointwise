import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail, IsIn, IsObject, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';
import { Transform } from 'class-transformer';

const lower = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value);

export class RegisterDto {
  @ApiProperty({ example: 'nora@example.com' })
  @Transform(lower) @IsEmail() @MaxLength(254)
  email: string;

  @ApiProperty({ minLength: 10, example: 'correct-horse-battery' })
  @IsString() @MinLength(10) @MaxLength(128)
  @Matches(/^(?=.*[A-Za-z])(?=.*[^A-Za-z]).+$/, { message: 'password must contain a letter and a non-letter' })
  password: string;

  @ApiPropertyOptional({ example: 'Nora' })
  @IsOptional() @IsString() @MaxLength(80)
  name?: string;

  @ApiPropertyOptional({ description: 'Optional friend referral code from ?ref=' })
  @IsOptional() @IsString() @MaxLength(32)
  referralCode?: string;
}

export class LoginDto {
  @ApiProperty() @Transform(lower) @IsEmail() @MaxLength(254)
  email: string;

  @ApiProperty() @IsString() @MinLength(1) @MaxLength(128)
  password: string;
}

export class RefreshDto {
  @ApiProperty() @IsString() @MinLength(20) @MaxLength(512)
  refreshToken: string;
}

export class OAuthExchangeDto {
  @ApiProperty({ enum: ['google', 'apple'] }) @IsIn(['google', 'apple'])
  provider: 'google' | 'apple';

  @ApiProperty() @IsString() @MinLength(1) @MaxLength(255)
  providerAccountId: string;

  @ApiProperty() @Transform(lower) @IsEmail() @MaxLength(254)
  email: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80)
  name?: string;

  @ApiProperty({ description: 'Signed OIDC id_token issued by Google or Apple' })
  @IsString() @MinLength(20) @MaxLength(8192)
  idToken: string;

  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(32)
  referralCode?: string;
}

export class ForgotPasswordDto {
  @ApiProperty() @Transform(lower) @IsEmail() @MaxLength(254)
  email: string;
}

export class ResetPasswordDto {
  @ApiProperty() @IsString() @MinLength(20) @MaxLength(256)
  token: string;

  @ApiProperty() @IsString() @MinLength(10) @MaxLength(128)
  @Matches(/^(?=.*[A-Za-z])(?=.*[^A-Za-z]).+$/, { message: 'password must contain a letter and a non-letter' })
  password: string;
}

export class TokenPairDto {
  @ApiProperty() accessToken: string;
  @ApiProperty() refreshToken: string;
  @ApiProperty() expiresIn: number;
  @ApiProperty() user: { id: string; email: string; name: string | null; role: string; member?: { profileId: string; nickname: string; visibility: string; household: string } };
}

export class AcceptInviteDto {
  @ApiProperty() @IsString() @MinLength(20) @MaxLength(256)
  token: string;

  @ApiProperty({ example: 'sam@example.com' })
  @Transform(lower) @IsEmail() @MaxLength(254)
  email: string;

  @ApiProperty({ minLength: 10 })
  @IsString() @MinLength(10) @MaxLength(128)
  @Matches(/^(?=.*[A-Za-z])(?=.*[^A-Za-z]).+$/, { message: 'password must contain a letter and a non-letter' })
  password: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80)
  name?: string;
}

export class ConfirmEmailDto {
  @ApiProperty() @IsString() @MinLength(20) @MaxLength(256)
  token: string;
}

export class LoginMfaDto {
  @ApiProperty() @IsString() @MinLength(20) @MaxLength(2048)
  mfaToken: string;

  @ApiProperty({ example: '123456', description: 'A 6-digit code from the authenticator app, or a recovery code' })
  @IsString() @MinLength(6) @MaxLength(20)
  code: string;
}

export class TwoFactorCodeDto {
  @ApiProperty({ example: '123456' }) @IsString() @MinLength(6) @MaxLength(20)
  code: string;
}

export class PasskeyLoginDto {
  @ApiProperty() @IsUUID()
  challengeId: string;

  @ApiProperty({ description: 'AuthenticationResponseJSON from the browser' }) @IsObject()
  response: Record<string, unknown>;
}

export class PasskeyRegisterDto {
  @ApiProperty() @IsUUID()
  challengeId: string;

  @ApiProperty({ description: 'RegistrationResponseJSON from the browser' }) @IsObject()
  response: Record<string, unknown>;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(60)
  name?: string;
}

export class PasskeyRenameDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(60)
  name: string;
}
