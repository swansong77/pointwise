import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuthController, EmailConfirmationController, PasskeyController, TwoFactorController } from './auth.controller';
import { PasskeyService } from './passkey.service';
import { TwoFactorService } from './two-factor.service';
import { AuthService } from './auth.service';
import { LoginThrottleService } from './login-throttle.service';
import { OAuthVerifierService } from './oauth-verify';
import { NotificationsModule } from '../notifications/notifications.service';
import { ReferralsModule } from '../referrals/referrals.module';

@Module({
  imports: [JwtModule.register({}), NotificationsModule, ReferralsModule],
  controllers: [AuthController, EmailConfirmationController, TwoFactorController, PasskeyController],
  providers: [AuthService, LoginThrottleService, TwoFactorService, PasskeyService, OAuthVerifierService],
  exports: [AuthService, JwtModule, TwoFactorService, OAuthVerifierService],
})
export class AuthModule {}
