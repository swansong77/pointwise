/** Starts the mock loyalty site in-process on a free port. */
import { AddressInfo } from 'net';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const mod = require('../../mock-site/server.js') as { server: import('http').Server; state: { mode: string; account: Record<string, unknown>; web: Record<string, unknown>; stats: Record<string, number>; sessions: Set<string>; tokens: Map<string, number>; refresh: Map<string, boolean> } };

export async function startMockSite(): Promise<{ base: string; state: typeof mod.state; stop: () => Promise<void> }> {
  await new Promise<void>((r) => mod.server.listen(0, '127.0.0.1', () => r()));
  const port = (mod.server.address() as AddressInfo).port;
  return { base: `http://127.0.0.1:${port}`, state: mod.state, stop: () => new Promise((r) => mod.server.close(() => r())) };
}
