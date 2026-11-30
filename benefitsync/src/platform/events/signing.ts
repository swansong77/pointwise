// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * Webhook signatures: HMAC-SHA256 over "<timestamp>.<body>", sent as
 *   X-Sync-Signature: t=<unix seconds>,v1=<hex>      X-Sync-Event-Id: <id>      X-Sync-Service: <service>
 * Receivers verify with verifySignature (constant time, 5-minute tolerance) and dedupe by the event id.
 * The same algorithm is implemented in PointWise (backend/src/domain/sync-events.ts).
 */
import { createHmac, timingSafeEqual } from 'crypto';

export const SIGNATURE_HEADER = 'x-sync-signature';
export const EVENT_ID_HEADER = 'x-sync-event-id';
export const SERVICE_HEADER = 'x-sync-service';
export const TOLERANCE_SEC = 300;

export function sign(secret: string, body: string, at: Date = new Date()): string {
  const t = Math.floor(at.getTime() / 1000);
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
}

export function verifySignature(secret: string, body: string, header: string | undefined | null, now: Date = new Date()): boolean {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(',').map((p) => p.trim().split('=') as [string, string]));
  const t = Number(parts.t);
  if (!Number.isFinite(t) || !parts.v1 || Math.abs(now.getTime() / 1000 - t) > TOLERANCE_SEC) return false;
  const want = Buffer.from(createHmac('sha256', secret).update(`${t}.${body}`).digest('hex'), 'utf8');
  const got = Buffer.from(parts.v1, 'utf8');
  return want.length === got.length && timingSafeEqual(want, got);
}

/** Retry schedule for undelivered events (minutes); after the last one the event stays in the pull API only. */
export const DELIVERY_BACKOFF_MIN = [1, 5, 30, 120, 720];
export const nextDeliveryAt = (attempts: number, now: Date): Date | null => (attempts > DELIVERY_BACKOFF_MIN.length ? null : new Date(now.getTime() + DELIVERY_BACKOFF_MIN[Math.min(attempts, DELIVERY_BACKOFF_MIN.length) - 1] * 60_000));
