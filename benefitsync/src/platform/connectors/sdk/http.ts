// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/** Outbound HTTP for connectors: a timeout, a size cap and status → SyncSignal mapping. No retries here. */
import { SyncSignalError } from '../../core/types';

export type Fetch = typeof fetch;
const MAX_BYTES = 2 * 1024 * 1024;

export function signalForStatus(status: number): SyncSignalError | null {
  if (status === 429) return new SyncSignalError('THROTTLED', 'HTTP 429');
  if (status === 401) return new SyncSignalError('SESSION_EXPIRED', 'HTTP 401');
  if (status === 403) return new SyncSignalError('ACCESS_DENIED', 'HTTP 403');
  if (status === 423) return new SyncSignalError('RESTRICTED', 'HTTP 423');
  if (status >= 500) return new SyncSignalError('UNAVAILABLE', `HTTP ${status}`);
  if (status >= 400) return new SyncSignalError('UNAVAILABLE', `HTTP ${status}`);
  return null;
}

export async function readCapped(r: Response): Promise<string> {
  const len = Number(r.headers.get('content-length') ?? 0);
  if (len > MAX_BYTES) throw new Error('Response too large');
  const text = await r.text();
  if (text.length > MAX_BYTES) throw new Error('Response too large');
  return text;
}

export async function requestJson<T>(http: Fetch, url: string, init: RequestInit = {}, timeoutMs = 15_000): Promise<T> {
  let r: Response;
  try {
    r = await http(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new SyncSignalError('UNAVAILABLE', 'network error or timeout');
  }
  const sig = signalForStatus(r.status);
  if (sig) throw sig;
  if (r.status >= 300) throw new SyncSignalError('UNAVAILABLE', `unexpected redirect (${r.status})`);
  return JSON.parse(await readCapped(r)) as T;
}
