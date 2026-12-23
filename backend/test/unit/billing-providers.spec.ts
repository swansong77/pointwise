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
      subscription: { findFirst: jest.fn().mockResolvedValue(null), findUnique: jest.fn().mockResolvedValue(null), upsert: jest.fn().mockResolvedValue({}) },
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

  describe('webhooks against the plan the member already has', () => {
    const now = new Date('2026-12-09T00:05:00Z');
    const setup = (have: object | null) => {
      const prisma = {
        billingWebhookEvent: { findUnique: jest.fn().mockResolvedValue(null), create: jest.fn().mockResolvedValue({}) },
        subscription: { findFirst: jest.fn().mockResolvedValue(null), findUnique: jest.fn().mockResolvedValue(have), upsert: jest.fn().mockResolvedValue({}), updateMany: jest.fn().mockResolvedValue({}) },
        analyticsEvent: { create: jest.fn().mockResolvedValue({}) },
      };
      const svc = new SubscriptionsService(prisma as never, { get: () => 'whsec_1' } as never);
      const stripe = (type: string, object: object) => {
        const ts = Math.floor(now.getTime() / 1000);
        const raw = Buffer.from(JSON.stringify({ id: `evt_${type}`, type, data: { object: { metadata: { userId: 'u-1', interval: 'month' }, ...object } } }));
        return svc.handleStripeWebhook(raw, `t=${ts},v1=${createHmac('sha256', 'whsec_1').update(`${ts}.${raw.toString('utf8')}`).digest('hex')}`, now);
      };
      const lemon = (event_name: string, id: string, attributes: object, interval = 'month') => {
        const raw = Buffer.from(JSON.stringify({ meta: { event_name, custom_data: { userId: 'u-1', interval } }, data: { id, attributes } }));
        return svc.handleLemonSqueezyWebhook(raw, createHmac('sha256', 'whsec_1').update(raw).digest('hex'), now);
      };
      return { prisma, stripe, lemon };
    };
    const active = { plan: 'PRO', status: 'ACTIVE', provider: 'stripe', providerSubId: 'sub_new', interval: 'month', currentPeriodEnd: new Date('2099-01-01') };

    it('the end of an earlier subscription does not touch a lifetime purchase or a newer subscription', async () => {
      const life = setup({ ...active, interval: 'lifetime', providerSubId: null, currentPeriodEnd: null });
      await life.stripe('customer.subscription.deleted', { id: 'sub_old' });
      expect(life.prisma.subscription.upsert).not.toHaveBeenCalled();
      const newer = setup(active);
      await newer.stripe('customer.subscription.deleted', { id: 'sub_old' });
      expect(newer.prisma.subscription.upsert).not.toHaveBeenCalled();
      await newer.stripe('customer.subscription.deleted', { id: 'sub_new' });
      expect(newer.prisma.subscription.upsert).toHaveBeenCalledWith(expect.objectContaining({ update: expect.objectContaining({ plan: 'FREE', status: 'CANCELED' }) }));
    });

    it('reads the period end from the items (newer Stripe versions), and waits for a delayed payment', async () => {
      const s = setup(null);
      await s.stripe('customer.subscription.updated', { id: 'sub_1', status: 'active', items: { data: [{ current_period_end: 1800000000 }] } });
      expect(s.prisma.subscription.upsert.mock.calls[0][0].update.currentPeriodEnd).toEqual(new Date(1800000000 * 1000));
      await s.stripe('checkout.session.completed', { payment_status: 'unpaid' });
      expect(s.prisma.subscription.upsert).toHaveBeenCalledTimes(1);
      await s.stripe('checkout.session.async_payment_succeeded', { payment_status: 'paid' });
      expect(s.prisma.subscription.upsert).toHaveBeenCalledTimes(2);
    });

    it("LemonSqueezy: an order or an invoice never replaces the subscription's id", async () => {
      const s = setup(null);
      await s.lemon('order_created', 'order-1', { status: 'paid' });
      await s.lemon('subscription_payment_success', 'invoice-1', { status: 'paid' });
      expect(s.prisma.subscription.upsert).not.toHaveBeenCalled();
      await s.lemon('subscription_created', 'sub-1', { status: 'active' });
      expect(s.prisma.subscription.upsert.mock.calls[0][0].update).toMatchObject({ providerSubId: 'sub-1', plan: 'PRO' });
      await s.lemon('order_created', 'order-2', { status: 'paid' }, 'lifetime');
      expect(s.prisma.subscription.upsert.mock.calls[1][0].update).toMatchObject({ interval: 'lifetime', currentPeriodEnd: null });
    });
  });
});
