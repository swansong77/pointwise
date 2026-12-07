/**
 * Talking to the PointWise browser extensions from this page (extension-common/src/bridge-protocol.ts). Each extension
 * runs a small relay on your own PointWise address only; the page posts a message to its own window and the relay
 * answers. The page sends only target ids: the extension fetches the due list from the server itself and refreshes
 * only what that list says, for the member named, in your own browser.
 */
export type ExtensionName = 'loyalty' | 'cards';

export interface ExtensionInfo {
  extension: ExtensionName;
  version: string;
  memberId: string | null;
  capabilities: string[];
}

export interface RefreshReply {
  extension: ExtensionName;
  started: string[];
  skipped: Array<{ label: string; reason: string }>;
}

const PAGE_SOURCE = 'pointwise-app';
const EXT_SOURCE = 'pointwise-extension';
const newId = () => `r${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;

/** Sends one request and collects the extensions' answers for `waitMs` (or until `enough` says so). */
function ask<T>(message: Record<string, unknown>, waitMs: number, enough?: (replies: T[]) => boolean): Promise<T[]> {
  if (typeof window === 'undefined') return Promise.resolve([]);
  const requestId = newId();
  const replies: T[] = [];
  return new Promise((resolve) => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      const d = event.data as { source?: string; requestId?: string } | null;
      if (!d || d.source !== EXT_SOURCE || d.requestId !== requestId) return;
      replies.push(d as unknown as T);
      if (enough?.(replies)) finish();
    };
    const finish = () => {
      window.removeEventListener('message', onMessage);
      clearTimeout(timer);
      resolve(replies);
    };
    const timer = setTimeout(finish, waitMs);
    window.addEventListener('message', onMessage);
    window.postMessage({ ...message, source: PAGE_SOURCE, requestId }, window.location.origin);
  });
}

/** Which PointWise extensions are installed and allowed on this address (none answer: not installed or not allowed). */
export async function detectExtensions(waitMs = 800): Promise<ExtensionInfo[]> {
  const r = await ask<ExtensionInfo & { type?: string }>({ type: 'hello' }, waitMs, (x) => x.length >= 2);
  return r.filter((x) => x.type === 'hello' && (x.extension === 'loyalty' || x.extension === 'cards'));
}

/** Asks one extension to refresh these targets for this member, in your browser. Null when it did not answer. */
export async function refreshInExtension(to: ExtensionName, memberId: string, targetIds: string[], waitMs = 8_000): Promise<RefreshReply | null> {
  const r = await ask<RefreshReply & { type?: string }>({ type: 'refresh-stale', to, memberId, targetIds }, waitMs, (x) => x.some((y) => y.extension === to));
  return r.find((x) => x.type === 'refresh-stale' && x.extension === to) ?? null;
}
