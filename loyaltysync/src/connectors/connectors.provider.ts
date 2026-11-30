import { Provider } from '@nestjs/common';
import { CONFIG } from '../platform/config';
import { BrowserAgentConnector } from '../platform/connectors/agent/agent.connector';
import { FetchDriver } from '../platform/connectors/agent/driver';
import { playwrightFactory } from '../platform/connectors/agent/playwright-driver';
import { CONNECTOR_REGISTRY, ConnectorRegistry } from '../platform/connectors/sdk/registry';
import { LoyaltyConfig } from '../config';
import { MockProgramApiConnector } from './api/mock-program-api.connector';
import { mockSiteScript } from './agent/mock-site.script';
import { gmailConnector, outlookConnector } from './email/email.connector';
import { LOYALTY_RECORDS } from './standard';

/**
 * What is registered: the mailbox connectors when OAuth clients are configured, and the mock provider (API and web)
 * when LS_MOCK_PROVIDER_URL is set. No real program's API or web connector ships (docs/loyaltysync-connector-sdk.md).
 */
export function buildRegistry(cfg: LoyaltyConfig): ConnectorRegistry {
  const reg = new ConnectorRegistry();
  if (cfg.google.id) reg.register(gmailConnector(cfg.google.id, cfg.google.secret));
  if (cfg.microsoft.id) reg.register(outlookConnector(cfg.microsoft.id, cfg.microsoft.secret));
  if (cfg.mockProviderUrl) {
    reg.register(new MockProgramApiConnector(cfg.mockProviderUrl, fetch, cfg.mockProviderPublicUrl || cfg.mockProviderUrl));
    const factory = cfg.agentDriver === 'playwright' ? playwrightFactory() : async () => new FetchDriver();
    reg.register(new BrowserAgentConnector(mockSiteScript(cfg.mockProviderUrl), factory, LOYALTY_RECORDS, ['AIRLINE']));
  }
  return reg;
}

export const registryProvider: Provider = { provide: CONNECTOR_REGISTRY, inject: [CONFIG], useFactory: buildRegistry };
