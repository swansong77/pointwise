import { Provider } from '@nestjs/common';
import { CONFIG } from '../platform/config';
import { BrowserAgentConnector } from '../platform/connectors/agent/agent.connector';
import { FetchDriver } from '../platform/connectors/agent/driver';
import { playwrightFactory } from '../platform/connectors/agent/playwright-driver';
import { CONNECTOR_REGISTRY, ConnectorRegistry } from '../platform/connectors/sdk/registry';
import { BenefitConfig } from '../config';
import { MockIssuerApiConnector } from './api/mock-issuer-api.connector';
import { mockIssuerScript } from './agent/issuer-scripts';
import { gmailConnector, outlookConnector } from './email/issuer-mail';
import { BENEFIT_RECORDS } from './records';

/**
 * Registered: the mailbox connectors when OAuth clients are configured, and the fictional mock issuer (API and web)
 * when BS_MOCK_ISSUER_URL is set. No real issuer's API or web script ships (see ISSUER_SCRIPT_NOTES and
 * docs/benefitsync-connector-sdk.md).
 */
export function buildRegistry(cfg: BenefitConfig): ConnectorRegistry {
  const reg = new ConnectorRegistry();
  if (cfg.google.id) reg.register(gmailConnector(cfg.google.id, cfg.google.secret));
  if (cfg.microsoft.id) reg.register(outlookConnector(cfg.microsoft.id, cfg.microsoft.secret));
  if (cfg.mockIssuerUrl) {
    reg.register(new MockIssuerApiConnector(cfg.mockIssuerUrl, fetch, cfg.mockIssuerPublicUrl || cfg.mockIssuerUrl));
    const factory = cfg.agentDriver === 'playwright' ? playwrightFactory() : async () => new FetchDriver();
    reg.register(new BrowserAgentConnector(mockIssuerScript(cfg.mockIssuerUrl), factory, BENEFIT_RECORDS, ['CARD_BENEFITS', 'MERCHANT_OFFERS']));
  }
  return reg;
}

export const registryProvider: Provider = { provide: CONNECTOR_REGISTRY, inject: [CONFIG], useFactory: buildRegistry };
