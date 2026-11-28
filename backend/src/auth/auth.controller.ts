import { Body, Controller, Get, Headers, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthUser, CurrentUser, MemberSafe, Public } from '../common/decorators';
import { AuthService } from './auth.service';
import { TwoFactorService } from './two-factor.service';
import { AcceptInviteDto, ConfirmEmailDto, ForgotPasswordDto, LoginMfaDto, TwoFactorCodeDto, LoginDto, OAuthExchangeDto, RefreshDto, RegisterDto, ResetPasswordDto, TokenPairDto } from './dto/auth.dto';

@ApiTags('auth')
@Public()
@Throttle({ default: { limit: Number(process.env.AUTH_RATE_LIMIT_PER_MIN ?? 10), ttl: 60_000 } })
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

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
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  request(@CurrentUser() u: AuthUser) {
    return this.auth.requestConfirmation(u.sub);
  }
}

/** The signed-in person's own two-step sign-in. Household members may use it for their own sign-in. */
@ApiTags('me')
@ApiBearerAuth()
@Controller('me/two-factor')
@Throttle({ default: { limit: 10, ttl: 60_000 } })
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
