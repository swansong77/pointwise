import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuthController, EmailConfirmationController, TwoFactorController } from './auth.controller';
import { TwoFactorService } from './two-factor.service';
import { AuthService } from './auth.service';
import { LoginThrottleService } from './login-throttle.service';
import { NotificationsModule } from '../notifications/notifications.service';

@Module({
  imports: [JwtModule.register({}), NotificationsModule],
  controllers: [AuthController, EmailConfirmationController, TwoFactorController],
  providers: [AuthService, LoginThrottleService, TwoFactorService],
  exports: [AuthService, JwtModule, TwoFactorService],
})
export class AuthModule {}
