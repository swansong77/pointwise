import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuthController, EmailConfirmationController } from './auth.controller';
import { AuthService } from './auth.service';
import { LoginThrottleService } from './login-throttle.service';
import { NotificationsModule } from '../notifications/notifications.service';

@Module({
  imports: [JwtModule.register({}), NotificationsModule],
  controllers: [AuthController, EmailConfirmationController],
  providers: [AuthService, LoginThrottleService],
  exports: [AuthService, JwtModule],
})
export class AuthModule {}
