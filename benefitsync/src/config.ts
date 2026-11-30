/** BenefitSync settings: the platform's (BS_ prefix) plus the fixture issuer and the browser driver. */
import { platformConfig, PlatformConfig } from './platform/config';

export interface BenefitConfig extends PlatformConfig {
  /** the fictional mock issuer (API + web) for demos and tests; empty = not registered */
  mockIssuerUrl: string;
  mockIssuerPublicUrl: string;
  agentDriver: 'fetch' | 'playwright';
}

export const config = (): BenefitConfig => {
  const base = platformConfig('BS', 'benefitsync', 'BenefitSync', 4200);
  const mockIssuerUrl = process.env.BS_MOCK_ISSUER_URL ?? '';
  const mockIssuerPublicUrl = process.env.BS_MOCK_ISSUER_PUBLIC_URL ?? '';
  const origin = mockIssuerPublicUrl || mockIssuerUrl;
  return { ...base, mockIssuerUrl, mockIssuerPublicUrl, agentDriver: (process.env.BS_AGENT_DRIVER ?? 'fetch') as BenefitConfig['agentDriver'], extraFormOrigins: origin ? [new URL(origin).origin] : [] };
};
