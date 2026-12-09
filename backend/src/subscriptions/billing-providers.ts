import { createHmac, timingSafeEqual } from 'crypto';
import type { BillingInterval, SubscriptionStatus } from '../domain/entitlements';

function safeHexEqual(a: string, b: string): boolean {
  try {
    const ba = Buffer.from(a, 'hex');
    const bb = Buffer.from(b, 'hex');
    return ba.length > 0 && ba.length === bb.length && timingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}

/** Verifies Stripe's `Stripe-Signature: t=...,v1=...` header over the raw request body bytes. */
export function verifyStripeSignature(
  rawBody: Buffer,
  header: string | undefined,
  secret: string,
  toleranceSec = 300,
  now = new Date(),
): boolean {
  if (!header || !secret) return false;
  const parts = header.split(',').map((s) => s.trim());
  const timestampStr = parts.find((p) => p.startsWith('t='))?.slice(2);
  const sigs = parts.filter((p) => p.startsWith('v1=')).map((p) => p.slice(3));
  if (!timestampStr || !sigs.length) return false;
  const ts = Number(timestampStr);
  if (!Number.isFinite(ts) || Math.abs(Math.floor(now.getTime() / 1000) - ts) > toleranceSec) return false;
  const expected = createHmac('sha256', secret).update(`${timestampStr}.${rawBody.toString('utf8')}`).digest('hex');
  return sigs.some((s) => safeHexEqual(s, expected));
}

/** Verifies LemonSqueezy's `X-Signature` hex HMAC-SHA256 digest over the raw request body bytes. */
export function verifyLemonSqueezySignature(rawBody: Buffer, header: string | undefined, secret: string): boolean {
  if (!header || !secret) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
  return safeHexEqual(header.trim(), expected);
}

export function mapStripeStatus(status: string | undefined): SubscriptionStatus {
  if (status === 'trialing') return 'TRIALING';
  if (status === 'past_due' || status === 'unpaid' || status === 'incomplete') return 'PAST_DUE';
  if (status === 'canceled' || status === 'incomplete_expired') return 'CANCELED';
  return 'ACTIVE';
}

export function mapLemonStatus(status: string | undefined): SubscriptionStatus {
  if (status === 'on_trial') return 'TRIALING';
  if (status === 'past_due' || status === 'unpaid') return 'PAST_DUE';
  if (status === 'cancelled' || status === 'expired') return 'CANCELED';
  return 'ACTIVE';
}

export function parseInterval(raw: unknown): BillingInterval | null {
  return raw === 'month' || raw === 'year' || raw === 'lifetime' ? raw : null;
}
