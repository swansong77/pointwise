/** When a browser extension read the page: its own time, never in the future and never more than a day old (else now). */
export function capturedAt(iso: string | null | undefined, now = new Date()): Date {
  const t = iso ? new Date(iso) : null;
  if (!t || Number.isNaN(t.getTime()) || t > now || now.getTime() - t.getTime() > 86_400_000) return now;
  return t;
}
