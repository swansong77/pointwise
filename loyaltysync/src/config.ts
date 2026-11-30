/** LoyaltySync settings: the platform's (LS_ prefix) plus the fixture provider and the browser driver. */
import { platformConfig, PlatformConfig } from './platform/config';

export interface LoyaltyConfig extends PlatformConfig {
  /** the mock provider (API + web) for demos and tests; empty = not registered */
  mockProviderUrl: string;
  /** the mock provider's address as the member's browser sees it (OAuth authorize page) */
  mockProviderPublicUrl: string;
  /** the agent tier needs playwright-core; "fetch" uses plain HTTP (only enough for the mock site) */
  agentDriver: 'fetch' | 'playwright';
}

export const config = (): LoyaltyConfig => {
  const base = platformConfig('LS', 'loyaltysync', 'LoyaltySync', 4100);
  const mockProviderUrl = process.env.LS_MOCK_PROVIDER_URL ?? '';
  const mockProviderPublicUrl = process.env.LS_MOCK_PROVIDER_PUBLIC_URL ?? '';
  const origin = mockProviderPublicUrl || mockProviderUrl;
  return { ...base, mockProviderUrl, mockProviderPublicUrl, agentDriver: (process.env.LS_AGENT_DRIVER ?? 'fetch') as LoyaltyConfig['agentDriver'], extraFormOrigins: origin ? [new URL(origin).origin] : [] };
};
