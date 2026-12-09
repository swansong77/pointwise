import { createHmac } from 'crypto';
import { UnauthorizedException } from '@nestjs/common';
import { SubscriptionsService } from '../../src/subscriptions/subscriptions.service';
import {
  verifyLemonSqueezySignature,
  verifyStripeSignature,
} from '../../src/subscriptions/billing-providers';

describe('Billing providers & webhooks', () => {
  it('verifies Stripe HMAC timestamps and rejects expired or tampered signatures', () => {
    const secret = 'whsec_test_123';
    const body = Buffer.from('{"id":"evt_1","type":"checkout.session.completed"}', 'utf8');
    const now = new Date('2026-12-09T00:05:00Z');
    const ts = Math.floor(now.getTime() / 1000);
    const sig = createHmac('sha256', secret).update(`${ts}.${body.toString('utf8')}`).digest('hex');

    expect(verifyStripeSignature(body, `t=${ts},v1=${sig}`, secret, 300, now)).toBe(true);
    expect(verifyStripeSignature(body, `t=${ts - 600},v1=${sig}`, secret, 300, now)).toBe(false);
    expect(verifyStripeSignature(Buffer.from('{"tampered":true}'), `t=${ts},v1=${sig}`, secret, 300, now)).toBe(false);
  });

  it('verifies LemonSqueezy X-Signature HMAC digests', () => {
    const secret = 'ls_secret_abc';
    const body = Buffer.from('{"meta":{"event_name":"subscription_created"}}', 'utf8');
    const sig = createHmac('sha256', secret).update(body).digest('hex');

    expect(verifyLemonSqueezySignature(body, sig, secret)).toBe(true);
    expect(verifyLemonSqueezySignature(body, 'deadbeef'.repeat(8), secret)).toBe(false);
  });

  it('activates PRO on valid Stripe checkout webhook and deduplicates repeats', async () => {
    const findUnique = jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'bwe-1' });
    const prisma = {
      billingWebhookEvent: { findUnique, create: jest.fn().mockResolvedValue({}) },
      subscription: { findFirst: jest.fn().mockResolvedValue(null), upsert: jest.fn().mockResolvedValue({}) },
      analyticsEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    const config = {
      get: jest.fn((k: string) => (k === 'STRIPE_WEBHOOK_SECRET' ? 'whsec_1' : 'stripe')),
    };

    const svc = new SubscriptionsService(prisma as never, config as never);
    const now = new Date('2026-12-09T00:05:00Z');
    const ts = Math.floor(now.getTime() / 1000);
    const raw = Buffer.from(
      JSON.stringify({
        id: 'evt_stripe_1',
        type: 'checkout.session.completed',
        data: { object: { customer: 'cus_1', subscription: 'sub_1', mode: 'subscription', metadata: { userId: 'u-1', interval: 'year' } } },
      }),
    );
    const sig = createHmac('sha256', 'whsec_1').update(`${ts}.${raw.toString('utf8')}`).digest('hex');

    await expect(svc.handleStripeWebhook(raw, 'bad', now)).rejects.toThrow(UnauthorizedException);

    const first = await svc.handleStripeWebhook(raw, `t=${ts},v1=${sig}`, now);
    expect(first).toEqual({ received: true });
    expect(prisma.subscription.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'u-1' },
        create: expect.objectContaining({ plan: 'PRO', status: 'TRIALING', interval: 'year', provider: 'stripe', providerCustomerId: 'cus_1', providerSubId: 'sub_1' }),
      }),
    );

    const dup = await svc.handleStripeWebhook(raw, `t=${ts},v1=${sig}`, now);
    expect(dup).toEqual({ received: true, duplicate: true });
    expect(prisma.subscription.upsert).toHaveBeenCalledTimes(1);
  });
});
