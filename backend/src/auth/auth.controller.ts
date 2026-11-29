import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthUser, CurrentUser, MemberSafe, Public } from '../common/decorators';
import { AuthService } from './auth.service';
import { TwoFactorService } from './two-factor.service';
import { PasskeyService } from './passkey.service';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { AcceptInviteDto, ConfirmEmailDto, ForgotPasswordDto, LoginMfaDto, PasskeyLoginDto, PasskeyRegisterDto, PasskeyRenameDto, TwoFactorCodeDto, LoginDto, OAuthExchangeDto, RefreshDto, RegisterDto, ResetPasswordDto, TokenPairDto } from './dto/auth.dto';

@ApiTags('auth')
@Public()
@Throttle({ default: { limit: Number(process.env.AUTH_RATE_LIMIT_PER_MIN ?? 10), ttl: 60_000 } })
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly passkeys: PasskeyService,
  ) {}

  /** Whether this server takes sign-ups and sends email (the sign-in and sign-up pages adapt). */
  @Get('options')
  options() {
    return this.auth.options();
  }

  @Post('register')
  @ApiOkResponse({ type: TokenPairDto })
  register(@Body() dto: RegisterDto, @Headers('x-internal-secret') secret?: string) {
    return this.auth.register(dto, secret);
  }

  @Post('verify-email')
  @HttpCode(200)
  confirmEmail(@Body() dto: ConfirmEmailDto) {
    return this.auth.confirmEmail(dto.token);
  }

  @Post('login')
  @HttpCode(200)
  @ApiOkResponse({ type: TokenPairDto })
  login(@Body() dto: LoginDto) {
    return this.auth.login(dto.email, dto.password);
  }

  /** Second step of a password sign-in when two-step is on. Counted by the same per-account wait as passwords. */
  @Post('login/mfa')
  @HttpCode(200)
  @ApiOkResponse({ type: TokenPairDto })
  loginMfa(@Body() dto: LoginMfaDto) {
    return this.auth.loginMfa(dto.mfaToken, dto.code);
  }

  /** Starts a passkey sign-in: a single-use challenge (5 minutes). */
  @Post('passkey/options')
  @HttpCode(200)
  passkeyOptions() {
    return this.passkeys.authenticationOptions();
  }

  @Post('passkey')
  @HttpCode(200)
  @ApiOkResponse({ type: TokenPairDto })
  passkeyLogin(@Body() dto: PasskeyLoginDto) {
    return this.auth.loginWithPasskey(dto.challengeId, dto.response as unknown as AuthenticationResponseJSON);
  }

  @Post('refresh')
  @HttpCode(200)
  @ApiOkResponse({ type: TokenPairDto })
  refresh(@Body() dto: RefreshDto) {
    return this.auth.refresh(dto.refreshToken);
  }

  @Post('logout')
  @HttpCode(204)
  async logout(@Body() dto: RefreshDto) {
    await this.auth.logout(dto.refreshToken);
  }

  @Post('oauth')
  @HttpCode(200)
  @ApiHeader({ name: 'x-internal-secret', required: true, description: 'Shared secret between NextAuth and the API' })
  @ApiOkResponse({ type: TokenPairDto })
  oauth(@Body() dto: OAuthExchangeDto, @Headers('x-internal-secret') secret?: string) {
    return this.auth.oauthExchange(dto, secret);
  }

  @Get('invite/:token')
  inviteInfo(@Param('token') token: string) {
    return this.auth.inviteInfo(token);
  }

  @Post('accept-invite')
  @HttpCode(200)
  @ApiOkResponse({ type: TokenPairDto })
  acceptInvite(@Body() dto: AcceptInviteDto) {
    return this.auth.acceptInvite(dto);
  }

  @Post('forgot-password')
  @HttpCode(202)
  async forgot(@Body() dto: ForgotPasswordDto) {
    await this.auth.forgotPassword(dto.email);
    return { message: 'If that account exists, a reset email has been sent.' };
  }

  @Post('reset-password')
  @HttpCode(204)
  async reset(@Body() dto: ResetPasswordDto) {
    await this.auth.resetPassword(dto.token, dto.password);
  }
}

/** The signed-in person's own email confirmation. Household members may use it too: it touches only their own sign-in. */
@ApiTags('me')
@ApiBearerAuth()
@Controller('me/email')
export class EmailConfirmationController {
  constructor(private readonly auth: AuthService) {}

  @Post('confirm')
  @MemberSafe()
  @HttpCode(200)
  @Throttle({ default: { limit: Math.max(5, Number(process.env.AUTH_RATE_LIMIT_PER_MIN ?? 5) / 2), ttl: 60_000 } })
  request(@CurrentUser() u: AuthUser) {
    return this.auth.requestConfirmation(u.sub);
  }
}

/** The signed-in person's own two-step sign-in. Household members may use it for their own sign-in. */
@ApiTags('me')
@ApiBearerAuth()
@Controller('me/two-factor')
@Throttle({ default: { limit: Number(process.env.AUTH_RATE_LIMIT_PER_MIN ?? 10), ttl: 60_000 } })
export class TwoFactorController {
  constructor(private readonly twoFactor: TwoFactorService) {}

  @Get() @MemberSafe() status(@CurrentUser() u: AuthUser) {
    return this.twoFactor.status(u.sub);
  }
  @Post('setup') @MemberSafe() @HttpCode(200) setup(@CurrentUser() u: AuthUser) {
    return this.twoFactor.setup(u.sub);
  }
  @Post('cancel') @MemberSafe() @HttpCode(204) async cancel(@CurrentUser() u: AuthUser) {
    await this.twoFactor.cancelSetup(u.sub);
  }
  @Post('enable') @MemberSafe() @HttpCode(200) enable(@CurrentUser() u: AuthUser, @Body() dto: TwoFactorCodeDto) {
    return this.twoFactor.enable(u.sub, dto.code);
  }
  @Post('recovery-codes') @MemberSafe() @HttpCode(200) regenerate(@CurrentUser() u: AuthUser, @Body() dto: TwoFactorCodeDto) {
    return this.twoFactor.regenerate(u.sub, dto.code);
  }
  @Post('disable') @MemberSafe() @HttpCode(204) async disable(@CurrentUser() u: AuthUser, @Body() dto: TwoFactorCodeDto) {
    await this.twoFactor.disable(u.sub, dto.code);
  }
}

/** The signed-in person's own passkeys. Household members may add passkeys for their own sign-in. */
@ApiTags('me')
@ApiBearerAuth()
@Controller('me/passkeys')
@Throttle({ default: { limit: 2 * Number(process.env.AUTH_RATE_LIMIT_PER_MIN ?? 10), ttl: 60_000 } })
export class PasskeyController {
  constructor(private readonly passkeys: PasskeyService) {}

  @Get() @MemberSafe() list(@CurrentUser() u: AuthUser) {
    return this.passkeys.list(u.sub);
  }
  @Post('options') @MemberSafe() @HttpCode(200) options(@CurrentUser() u: AuthUser) {
    return this.passkeys.registrationOptions(u.sub);
  }
  @Post() @MemberSafe() add(@CurrentUser() u: AuthUser, @Body() dto: PasskeyRegisterDto) {
    return this.passkeys.register(u.sub, dto.challengeId, dto.response as unknown as RegistrationResponseJSON, dto.name);
  }
  @Patch(':id') @MemberSafe() @HttpCode(204) async rename(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PasskeyRenameDto) {
    await this.passkeys.rename(u.sub, id, dto.name);
  }
  @Delete(':id') @MemberSafe() @HttpCode(204) async remove(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.passkeys.remove(u.sub, id);
  }
}
