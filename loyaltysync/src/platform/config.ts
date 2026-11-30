// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * Platform settings, read from the environment with the service's prefix (LS_ for LoyaltySync, BS_ for BenefitSync).
 * Every secret has a dev default only outside production. A service's own config extends this one and is provided
 * under the same CONFIG token.
 */
export interface PlatformConfig {
  /** the service's name in events and pages: loyaltysync, benefitsync */
  service: string;
  /** shown on hosted pages */
  displayName: string;
  port: number;
  role: 'api' | 'worker' | 'all';
  publicUrl: string;
  masterKey: string;
  adminKey: string;
  redisUrl: string;
  vault: 'local' | 'hashicorp';
  hcv: { addr: string; token: string; mount: string };
  google: { id: string; secret: string };
  microsoft: { id: string; secret: string };
  bootstrapTenant: { name: string; apiKey: string; webhookSecret: string; webhookUrl: string };
  webhookHttpHosts: string[];
  tickMs: number;
  /** origins the hosted forms may post or redirect to besides their own (a fixture provider's OAuth page) */
  extraFormOrigins: string[];
  /** "playwright" runs recipes headless in this service (the image ships Chromium); "fetch" is plain HTTP (mock site only) */
  agentDriver: 'fetch' | 'playwright';
  /** how long a local-runner job may take (sign-in in the member's window included) */
  runnerJobMinutes: number;
  /** how long a headless browser waits, open, for the member's verification code (the live MFA wait) */
  liveMfaSeconds: number;
  /** how long a run a person started is awaited before the answer is QUEUED (it carries on either way) */
  foregroundWaitMs: number;
}

export function platformConfig(prefix: string, service: string, displayName: string, defaultPort: number): PlatformConfig {
  const env = (k: string) => process.env[`${prefix}_${k}`];
  const prod = process.env.NODE_ENV === 'production';
  const need = (k: string, dev: string) => {
    const v = env(k);
    if (v) return v;
    if (prod) throw new Error(`${prefix}_${k} must be set in production`);
    return dev;
  };
  return {
    service,
    displayName,
    port: Number(env('PORT') ?? defaultPort),
    role: (process.env.ROLE ?? 'api') as PlatformConfig['role'],
    publicUrl: (env('PUBLIC_URL') ?? `http://localhost:${defaultPort}`).replace(/\/$/, ''),
    masterKey: need('MASTER_KEY', `dev-${service}-master-key-change-me-0123456789`),
    adminKey: env('ADMIN_KEY') ?? (prod ? '' : 'lsk_devadmin_0123456789abcdef0123456789abcdef'),
    redisUrl: env('REDIS_URL') ?? '',
    vault: (env('VAULT') ?? 'local') as PlatformConfig['vault'],
    hcv: { addr: env('HCV_ADDR') ?? '', token: env('HCV_TOKEN') ?? '', mount: env('HCV_MOUNT') ?? 'secret' },
    google: { id: env('GOOGLE_CLIENT_ID') ?? '', secret: env('GOOGLE_CLIENT_SECRET') ?? '' },
    microsoft: { id: env('MICROSOFT_CLIENT_ID') ?? '', secret: env('MICROSOFT_CLIENT_SECRET') ?? '' },
    bootstrapTenant: { name: env('BOOTSTRAP_TENANT_NAME') ?? 'PointWise', apiKey: env('BOOTSTRAP_TENANT_KEY') ?? '', webhookSecret: env('BOOTSTRAP_WEBHOOK_SECRET') ?? '', webhookUrl: env('BOOTSTRAP_WEBHOOK_URL') ?? '' },
    webhookHttpHosts: (env('WEBHOOK_HTTP_HOSTS') ?? 'localhost,127.0.0.1,backend,host.docker.internal').split(',').map((s) => s.trim()).filter(Boolean),
    tickMs: Number(env('TICK_MS') ?? 60_000),
    extraFormOrigins: [],
    agentDriver: (env('AGENT_DRIVER') ?? 'fetch') === 'playwright' ? 'playwright' : 'fetch',
    runnerJobMinutes: Math.min(60, Math.max(1, Number(env('RUNNER_JOB_MINUTES') ?? 15) || 15)),
    liveMfaSeconds: Math.min(600, Math.max(5, Number(env('LIVE_MFA_SECONDS') ?? 300) || 300)),
    foregroundWaitMs: Math.min(60_000, Math.max(0, Number(env('FOREGROUND_WAIT_MS') ?? 15_000))),
  };
}

export const CONFIG = Symbol('CONFIG');
