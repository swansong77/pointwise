/** Starts the fictional mock issuer in-process on a free port. */
import { AddressInfo } from 'net';

interface MockState {
  mode: string;
  cards: Array<{ id: string; credits: Array<{ name: string; usedCents: number; totalCents: number }>; offers: Array<{ id: string; state: string }> }>;
  stats: { requests: number; logins: number; adds: number; tokenCalls: number };
  sessions: Set<string>;
  tokens: Map<string, number>;
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const mod = require('../../mock-site/server.js') as { server: import('http').Server; state: MockState; reset: () => void };

export async function startMockIssuer() {
  await new Promise<void>((r) => mod.server.listen(0, '127.0.0.1', () => r()));
  const port = (mod.server.address() as AddressInfo).port;
  return {
    base: `http://127.0.0.1:${port}`,
    get state() {
      return mod.state;
    },
    reset: mod.reset,
    stop: () => new Promise<void>((r) => mod.server.close(() => r())),
  };
}
