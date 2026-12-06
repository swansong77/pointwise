/**
 * The Cards extension's background worker. It does two things only:
 *  - the toolbar icon opens the popup (a card for the open bank tab), which opens the side panel;
 *  - while the member has armed "Watch for my statement download" in the panel (3 minutes at most), a download from
 *    that bank's own site that is a statement file (PDF, CSV, OFX, QFX) is noted for the panel, which fetches the same
 *    file again from the member's tab and shows the import preview. Downloads are never started, changed or cancelled.
 */
import { ISSUERS } from './issuers.generated.js';
import { isStatementDownload, watchActive, type Caught, type DownloadSeen, type Watch } from './statements.js';

interface DownloadItem extends DownloadSeen {
  id: number;
}
declare const chrome: {
  storage: { local: { get(k: string[]): Promise<Record<string, unknown>>; set(v: Record<string, unknown>): Promise<void> } };
  downloads?: {
    onCreated: { addListener(f: (d: DownloadItem) => void): void };
    onChanged: { addListener(f: (d: { id: number; filename?: { current?: string }; mime?: { current?: string } }) => void): void };
    search(q: { id: number }): Promise<DownloadItem[]>;
  };
  sidePanel?: { setPanelBehavior(o: { openPanelOnActionClick: boolean }): Promise<void> };
};

void chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => undefined);

/** downloads from the bank whose file name was not known yet when they started */
const waiting = new Set<number>();

async function consider(d: DownloadItem, late: boolean) {
  const s = await chrome.storage.local.get(['watch']);
  const w = s.watch as Watch | undefined;
  if (!w || !watchActive(w, Date.now())) return;
  const issuer = ISSUERS.find((i) => i.code === w.issuerCode);
  if (!issuer) return;
  if (!isStatementDownload(d, issuer)) {
    // from the bank but no name or type yet: decide when Chrome knows the file name
    if (!late && !d.filename) waiting.add(d.id);
    return;
  }
  waiting.delete(d.id);
  const caught: Caught = { memberId: w.memberId, issuerCode: w.issuerCode, tabId: w.tabId, url: d.finalUrl || d.url, filename: (d.filename ?? '').split(/[\\/]/).pop() ?? '', mime: d.mime ?? '', at: Date.now() };
  // one statement per watch: the watch ends when it catches one
  await chrome.storage.local.set({ caught, watch: null });
}

chrome.downloads?.onCreated.addListener((d) => void consider(d, false));
chrome.downloads?.onChanged.addListener((delta) => {
  if (!waiting.has(delta.id) || !delta.filename?.current) return;
  void chrome.downloads!.search({ id: delta.id }).then(([d]) => d && consider(d, true));
});
