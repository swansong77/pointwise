/** Statements shared to PointWise from another app (Android share sheet): public/sw.js keeps them here until Spending takes them. */
export const SHARE_CACHE = 'pw-share-v1';
/** an unclaimed shared file is dropped after this long */
export const SHARE_MAX_AGE_MS = 15 * 60_000;

export interface SharedFiles {
  files: File[];
  /** files dropped because they waited too long */
  expired: number;
}

/**
 * Takes the shared files off the device: each is removed as it is read, and anything older than 15 minutes is dropped unread.
 * Best effort: without storage there is nothing to take.
 */
export async function takeSharedFiles(now = Date.now()): Promise<SharedFiles> {
  const out: SharedFiles = { files: [], expired: 0 };
  if (typeof window === 'undefined' || !('caches' in window)) return out;
  try {
    const cache = await caches.open(SHARE_CACHE);
    for (const req of await cache.keys()) {
      const res = await cache.match(req);
      await cache.delete(req);
      if (!res) continue;
      const at = Number(res.headers.get('X-Shared-At') ?? 0);
      if (!at || now - at > SHARE_MAX_AGE_MS) {
        out.expired++;
        continue;
      }
      const name = decodeURIComponent(res.headers.get('X-File-Name') ?? 'statement');
      out.files.push(new File([await res.arrayBuffer()], name, { type: res.headers.get('Content-Type') ?? '' }));
    }
  } catch {
    /* storage unavailable */
  }
  return out;
}

/** Drops shared files that waited too long (the sign-in page calls this; a share made seconds ago survives signing in). */
export async function dropStaleShares(now = Date.now()): Promise<void> {
  if (typeof window === 'undefined' || !('caches' in window)) return;
  try {
    // opening would create it: nothing to drop when there is none
    if (!(await caches.has(SHARE_CACHE))) return;
    const cache = await caches.open(SHARE_CACHE);
    for (const req of await cache.keys()) {
      const res = await cache.match(req);
      const at = Number(res?.headers.get('X-Shared-At') ?? 0);
      if (!at || now - at > SHARE_MAX_AGE_MS) await cache.delete(req);
    }
  } catch {
    /* nothing to drop */
  }
}
