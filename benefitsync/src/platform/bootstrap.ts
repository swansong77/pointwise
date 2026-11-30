// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
import 'reflect-metadata';
import { Logger, Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import helmet from 'helmet';
import { PlatformConfig } from './config';
import { SchedulerService } from './sync/scheduler.service';

/** ROLE=api serves HTTP and the hosted pages; ROLE=worker runs the scheduler; ROLE=all does both (development). */
export async function bootstrapService(module: Type<unknown>, cfg: PlatformConfig) {
  const app = await NestFactory.create(module, { logger: ['error', 'warn', 'log'] });
  // hosted forms post to themselves (and to a fixture provider's OAuth page); no upgrade to https on a plain-http address
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: { defaultSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"], formAction: ["'self'", 'https:', ...cfg.extraFormOrigins], frameAncestors: ["'none'"], ...(cfg.publicUrl.startsWith('https:') ? {} : { upgradeInsecureRequests: null }) },
      },
    }),
  );
  app.enableShutdownHooks();
  // connectors from recipes are registered during init: the scheduler starts after that
  await app.init();
  if (cfg.role === 'worker' || cfg.role === 'all') app.get(SchedulerService).start();
  if (cfg.role === 'api' || cfg.role === 'all') app.get(SchedulerService).attachQueue();
  if (cfg.role === 'api' || cfg.role === 'all') await app.listen(cfg.port);
  new Logger(cfg.displayName).log(`started as ${cfg.role}${cfg.role !== 'worker' ? ` on :${cfg.port}` : ''}`);
  return app;
}
