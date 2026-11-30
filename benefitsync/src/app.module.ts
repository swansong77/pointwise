import { Module } from '@nestjs/common';
import { BenefitDomain } from './benefit.domain';
import { config } from './config';
import { registryProvider } from './connectors/connectors.provider';
import { BENEFIT_CATALOG } from './core/catalog';
import { EnrollmentService } from './enroll/enrollment.service';
import { ScanService } from './events/scan.service';
import { BenefitController } from './gateway/benefit.controller';
import { PROVIDER_CATALOG } from './platform/core/types';
import { PLATFORM_CONTROLLERS, platformProviders } from './platform/platform.module';
import { SYNC_DOMAIN } from './platform/sync/domain';
import { BenefitWarehouse } from './warehouse/benefit-warehouse.service';

@Module({
  controllers: [...PLATFORM_CONTROLLERS, BenefitController],
  providers: [...platformProviders(config), registryProvider, { provide: PROVIDER_CATALOG, useValue: BENEFIT_CATALOG }, BenefitWarehouse, EnrollmentService, ScanService, BenefitDomain, { provide: SYNC_DOMAIN, useExisting: BenefitDomain }],
})
export class AppModule {}
