/**
 * The relay content script (bridge-protocol.ts explains why it exists). Registered by the extension on your own
 * PointWise addresses only. It passes the page's messages to the extension and the extension's answers back, and does
 * nothing else: it reads nothing on the page and runs on no other site. A plain script (no imports): content scripts
 * cannot be modules.
 */
(() => {
  const PAGE_SOURCE = 'pointwise-app';
  const EXT_SOURCE = 'pointwise-extension';
  const runtime = (globalThis as unknown as { chrome: { runtime: { sendMessage(m: unknown): Promise<unknown>; id?: string } } }).chrome.runtime;
  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const data = event.data as { source?: unknown } | null;
    if (!data || data.source !== PAGE_SOURCE) return;
    void runtime
      .sendMessage({ type: 'pw-bridge', data })
      .then((reply) => {
        if (reply) window.postMessage({ ...(reply as object), source: EXT_SOURCE }, window.location.origin);
      })
      .catch(() => undefined);
  });
  // tell the page an extension is listening (it then says hello to learn which)
  window.postMessage({ source: EXT_SOURCE, type: 'present' }, window.location.origin);
})();
