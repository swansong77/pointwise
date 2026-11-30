import { Module } from '@nestjs/common';
import { config } from './config';
import { registryProvider } from './connectors/connectors.provider';
import { LOYALTY_CATALOG } from './core/providers';
import { ExpiryService } from './events/expiry.service';
import { LoyaltyController } from './gateway/loyalty.controller';
import { LoyaltyDomain } from './loyalty.domain';
import { PROVIDER_CATALOG } from './platform/core/types';
import { PLATFORM_CONTROLLERS, platformProviders } from './platform/platform.module';
import { SYNC_DOMAIN } from './platform/sync/domain';
import { WarehouseService } from './warehouse/warehouse.service';

@Module({
  controllers: [...PLATFORM_CONTROLLERS, LoyaltyController],
  providers: [...platformProviders(config), registryProvider, { provide: PROVIDER_CATALOG, useValue: LOYALTY_CATALOG }, WarehouseService, ExpiryService, LoyaltyDomain, { provide: SYNC_DOMAIN, useExisting: LoyaltyDomain }],
})
export class AppModule {}
