// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * What a service mounts. A service's AppModule:
 *   controllers: [...PLATFORM_CONTROLLERS, ...its own],
 *   providers:   [...platformProviders(configFactory), { provide: SYNC_DOMAIN, useClass: … },
 *                 { provide: PROVIDER_CATALOG, useValue: … }, { provide: CONNECTOR_REGISTRY, useFactory: … }, ...its own]
 */
import { Provider } from '@nestjs/common';
import { AuditService } from './audit/audit.service';
import { CONFIG, PlatformConfig } from './config';
import { OutboxService } from './events/outbox.service';
import { AdminController } from './gateway/admin.controller';
import { ConnectController } from './gateway/connect.controller';
import { HealthController } from './gateway/health.controller';
import { RunnerController } from './gateway/runner.controller';
import { RecipeService } from './recipes/recipe.service';
import { RunnerService } from './runner/runner.service';
import { TenantController } from './gateway/tenant.controller';
import { PrismaService } from './prisma.service';
import { CountersService } from './sync/counters.service';
import { SchedulerService } from './sync/scheduler.service';
import { SyncService } from './sync/sync.service';
import { ApiKeyGuard } from './tenancy/auth.guard';
import { TenancyService } from './tenancy/tenancy.service';
import { vaultProvider } from './vault/vault.provider';

export const PLATFORM_CONTROLLERS = [HealthController, AdminController, TenantController, ConnectController, RunnerController];

export function platformProviders(config: () => PlatformConfig): Provider[] {
  return [{ provide: CONFIG, useFactory: config }, PrismaService, AuditService, TenancyService, ApiKeyGuard, vaultProvider, OutboxService, CountersService, SyncService, SchedulerService, RunnerService, RecipeService];
}
