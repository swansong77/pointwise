// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
import { Controller, Get } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { PlatformConfig, CONFIG } from '../config';
import { PrismaService } from '../prisma.service';
import { Public } from '../tenancy/auth.guard';

@Controller()
@Public()
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CONFIG) private readonly cfg: PlatformConfig,
  ) {}

  @Get('health')
  async health() {
    await this.prisma.$queryRaw`SELECT 1`;
    return { status: 'ok', service: this.cfg.service };
  }
}
