/**
 * Where PointWise Sync keeps its things on this computer (~/.pointwise-sync), and how it finds the sync services.
 *   config.json        the pairing with each service (a runner key, scope "runner" only); readable by you alone
 *   profiles/          one browser profile per program account: your sign-ins stay here, nowhere else
 *   recipes/recorded/  recipes you taught
 *   runner.log, runner.pid
 * The services' addresses and the operator keys `sync.sh` uses come from the repository's .env (or the defaults the
 * development stack uses).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { join, resolve } from 'path';

export const HOME = process.env.POINTWISE_SYNC_HOME || join(homedir(), '.pointwise-sync');
export const PROFILES = join(HOME, 'profiles');
export const RECORDED = join(HOME, 'recipes', 'recorded');
export const LOG = join(HOME, 'runner.log');
export const PID = join(HOME, 'runner.pid');
const CONFIG = join(HOME, 'config.json');

/** the repository root (sync-runner/dist/src → ../../..) */
export const REPO = resolve(__dirname, '..', '..', '..');

export type ServiceName = 'loyaltysync' | 'benefitsync';
export const SERVICES: ServiceName[] = ['loyaltysync', 'benefitsync'];

export interface Pairing {
  url: string;
  runnerId: string;
  token: string;
}

export interface RunnerConfig {
  name: string;
  pairings: Partial<Record<ServiceName, Pairing>>;
  /** provider → link id that owns the plain "<provider>" profile (a second account of the same program gets its own) */
  profileOwners: Record<string, string>;
}

export function ensureHome() {
  for (const d of [HOME, PROFILES, RECORDED]) mkdirSync(d, { recursive: true, mode: 0o700 });
}

export function loadConfig(): RunnerConfig {
  ensureHome();
  const fallback: RunnerConfig = { name: hostName(), pairings: {}, profileOwners: {} };
  if (!existsSync(CONFIG)) return fallback;
  try {
    return { ...fallback, ...(JSON.parse(readFileSync(CONFIG, 'utf8')) as RunnerConfig) };
  } catch {
    return fallback;
  }
}

export function saveConfig(c: RunnerConfig) {
  ensureHome();
  writeFileSync(CONFIG, JSON.stringify(c, null, 2) + '\n', { mode: 0o600 });
  chmodSync(CONFIG, 0o600);
}

function hostName(): string {
  try {
    return require('os').hostname().replace(/\.local$/, '').slice(0, 60) || 'this computer';
  } catch {
    return 'this computer';
  }
}

/** KEY=value lines of the repository's .env (no shell expansion). */
export function repoEnv(): Record<string, string> {
  const f = join(REPO, '.env');
  const out: Record<string, string> = {};
  if (!existsSync(f)) return out;
  for (const line of readFileSync(f, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

const DEV_ADMIN = 'lsk_devadmin_0123456789abcdef0123456789abcdef';

/** A service's address as this computer reaches it, and the operator key from .env (development default otherwise). */
export function serviceInfo(s: ServiceName): { url: string; adminKey: string } {
  const env = { ...repoEnv(), ...process.env } as Record<string, string | undefined>;
  const p = s === 'loyaltysync' ? 'LS' : 'BS';
  const url = (env[`${p}_RUNNER_URL`] || env[`${p}_PUBLIC_URL`] || `http://localhost:${s === 'loyaltysync' ? 4100 : 4200}`).replace(/\/$/, '');
  return { url, adminKey: env[`${p}_ADMIN_KEY`] || DEV_ADMIN };
}

/** The browser profile for one program account on this computer. */
export function profileDir(cfg: RunnerConfig, service: ServiceName, provider: string, linkId?: string): string {
  let name = provider;
  if (linkId) {
    const owner = cfg.profileOwners[`${service}:${provider}`];
    if (!owner) {
      cfg.profileOwners[`${service}:${provider}`] = linkId;
      saveConfig(cfg);
    } else if (owner !== linkId) name = `${provider}-${linkId.slice(0, 8)}`;
  }
  return join(PROFILES, service, name);
}
