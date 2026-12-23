import {
  BadGatewayException,
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Injectable,
  Module,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import type { Request } from 'express';
import { AuthUser, CurrentUser, Public } from '../common/decorators';
import { PrismaService } from '../common/prisma.service';
import { BillingInterval, effectivePlan, limitsFor, periodEndFor, PRICES, SubscriptionStatus } from '../domain/entitlements';
import {
  mapLemonStatus,
  mapStripeStatus,
  parseInterval,
  stripePeriodEnd,
  verifyLemonSqueezySignature,
  verifyStripeSignature,
} from './billing-providers';

export class CheckoutDto {
  @ApiProperty({ enum: ['month', 'year', 'lifetime'] })
  @IsIn(['month', 'year', 'lifetime'])
  interval: BillingInterval;
}

/**
 * Billing provider abstraction. `mock` (default for dev/test/self-hosted) activates immediately.
 * `stripe` and `lemonsqueezy` create hosted Checkout / Billing Portal sessions (SAQ-A) and reconcile state
 * asynchronously via signature-verified, idempotent webhooks.
 */
@Injectable()
export class SubscriptionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  private get provider(): string {
    return (this.config.get<string>('BILLING_PROVIDER') ?? 'mock').toLowerCase();
  }

  private get appOrigin(): string {
    return (this.config.get<string>('APP_PUBLIC_URL') ?? this.config.get<string>('CORS_ORIGINS')?.split(',')[0] ?? 'http://localhost:3000').replace(/\/$/, '');
  }

  async get(userId: string) {
    const sub = await this.prisma.subscription.upsert({ where: { userId }, update: {}, create: { userId } });
    return { ...sub, effectivePlan: effectivePlan(sub), limits: limitsFor(sub), prices: PRICES };
  }

  async checkout(userId: string, interval: BillingInterval) {
    if (this.provider === 'mock') {
      const now = new Date();
      const trial = interval === 'year' ? PRICES.year.trialDays : 0;
      await this.prisma.subscription.upsert({
        where: { userId },
        update: {
          plan: 'PRO',
          status: trial ? 'TRIALING' : 'ACTIVE',
          interval,
          provider: 'mock',
          currentPeriodEnd: periodEndFor(interval, now),
          cancelAtPeriodEnd: false,
        },
        create: {
          userId,
          plan: 'PRO',
          status: trial ? 'TRIALING' : 'ACTIVE',
          interval,
          provider: 'mock',
          currentPeriodEnd: periodEndFor(interval, now),
        },
      });
      await this.prisma.analyticsEvent.create({ data: { userId, name: 'subscription_started', properties: { interval, provider: 'mock' } } });
      return this.get(userId);
    }

    if (this.provider === 'stripe') {
      const checkoutUrl = await this.createStripeCheckout(userId, interval);
      return { ...(await this.get(userId)), checkoutUrl };
    }

    if (this.provider === 'lemonsqueezy') {
      const checkoutUrl = await this.createLemonCheckout(userId, interval);
      return { ...(await this.get(userId)), checkoutUrl };
    }

    throw new BadRequestException(`Billing provider "${this.provider}" is not supported`);
  }

  async portal(userId: string): Promise<{ portalUrl: string | null; provider: string }> {
    const sub = await this.prisma.subscription.upsert({ where: { userId }, update: {}, create: { userId } });
    if (sub.provider === 'stripe' && sub.providerCustomerId) {
      const secret = this.config.get<string>('STRIPE_SECRET_KEY') ?? '';
      if (!secret) throw new BadRequestException('STRIPE_SECRET_KEY is not configured');
      const form = new URLSearchParams({
        customer: sub.providerCustomerId,
        return_url: `${this.appOrigin}/settings`,
      });
      const res = await fetch('https://api.stripe.com/v1/billing_portal/sessions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
        signal: AbortSignal.timeout(15_000),
      });
      const json = (await res.json().catch(() => ({}))) as { url?: string; error?: { message?: string } };
      if (!res.ok || !json.url) throw new BadGatewayException(json.error?.message ?? 'Stripe portal session failed');
      return { portalUrl: json.url, provider: 'stripe' };
    }
    if (sub.provider === 'lemonsqueezy' && sub.providerSubId) {
      const apiKey = this.config.get<string>('LEMONSQUEEZY_API_KEY') ?? '';
      if (!apiKey) throw new BadRequestException('LEMONSQUEEZY_API_KEY is not configured');
      const res = await fetch(`https://api.lemonsqueezy.com/v1/subscriptions/${encodeURIComponent(sub.providerSubId)}`, {
        headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/vnd.api+json' },
        signal: AbortSignal.timeout(15_000),
      });
      const json = (await res.json().catch(() => ({}))) as { data?: { attributes?: { urls?: { customer_portal?: string } } } };
      const portalUrl = json.data?.attributes?.urls?.customer_portal ?? null;
      if (!res.ok || !portalUrl) throw new BadGatewayException('LemonSqueezy customer portal lookup failed');
      return { portalUrl, provider: 'lemonsqueezy' };
    }
    return { portalUrl: null, provider: sub.provider };
  }

  /** Cancel at period end; lifetime purchases cannot be canceled. */
  async cancel(userId: string) {
    const sub = await this.prisma.subscription.findUnique({ where: { userId } });
    if (!sub || sub.plan !== 'PRO') throw new BadRequestException('No active subscription');
    if (sub.interval === 'lifetime') throw new BadRequestException('Lifetime purchases cannot be canceled');

    if (sub.provider === 'stripe' && sub.providerSubId) {
      await this.patchStripeSubscription(sub.providerSubId, true);
    } else if (sub.provider === 'lemonsqueezy' && sub.providerSubId) {
      await this.patchLemonSubscription(sub.providerSubId, true);
    }

    await this.prisma.subscription.update({ where: { userId }, data: { status: 'CANCELED', cancelAtPeriodEnd: true } });
    await this.prisma.analyticsEvent.create({ data: { userId, name: 'subscription_canceled', properties: { provider: sub.provider } } });
    return this.get(userId);
  }

  async resume(userId: string) {
    const sub = await this.prisma.subscription.findUnique({ where: { userId } });
    if (!sub || sub.status !== 'CANCELED' || !sub.currentPeriodEnd || sub.currentPeriodEnd < new Date()) {
      throw new BadRequestException('Nothing to resume');
    }
    if (sub.provider === 'stripe' && sub.providerSubId) {
      await this.patchStripeSubscription(sub.providerSubId, false);
    } else if (sub.provider === 'lemonsqueezy' && sub.providerSubId) {
      await this.patchLemonSubscription(sub.providerSubId, false);
    }
    await this.prisma.subscription.update({ where: { userId }, data: { status: 'ACTIVE', cancelAtPeriodEnd: false } });
    return this.get(userId);
  }

  async handleStripeWebhook(raw: Buffer, signature: string | undefined, now = new Date()): Promise<{ received: boolean; duplicate?: boolean }> {
    const secret = this.config.get<string>('STRIPE_WEBHOOK_SECRET') ?? '';
    if (!verifyStripeSignature(raw, signature, secret, 300, now)) {
      throw new UnauthorizedException('Invalid Stripe webhook signature');
    }
    const event = JSON.parse(raw.toString('utf8')) as {
      id?: string;
      type?: string;
      data?: { object?: Record<string, unknown> };
    };
    if (!event.id || !event.type || !event.data?.object) throw new BadRequestException('Malformed Stripe webhook event');
    if (await this.prisma.billingWebhookEvent.findUnique({ where: { eventId: `stripe:${event.id}` } })) {
      return { received: true, duplicate: true };
    }

    const obj = event.data.object;
    const meta = (obj.metadata ?? {}) as Record<string, string | undefined>;
    const customerId = typeof obj.customer === 'string' ? obj.customer : null;
    const userId = meta.userId ?? (await this.findUserByCustomer('stripe', customerId));

    if (userId) {
      if ((event.type === 'checkout.session.completed' && obj.payment_status !== 'unpaid') || event.type === 'checkout.session.async_payment_succeeded') {
        // (a delayed payment method completes the session unpaid first; the second event says the money arrived)
        const interval = parseInterval(meta.interval) ?? (obj.mode === 'payment' ? 'lifetime' : 'month');
        const subId = typeof obj.subscription === 'string' ? obj.subscription : null;
        await this.activateFromWebhook(userId, 'stripe', {
          interval,
          status: interval === 'year' ? 'TRIALING' : 'ACTIVE',
          providerCustomerId: customerId,
          providerSubId: subId,
          currentPeriodEnd: periodEndFor(interval, now),
          cancelAtPeriodEnd: false,
        });
      } else if (event.type === 'customer.subscription.created' || event.type === 'customer.subscription.updated' || event.type === 'customer.subscription.deleted') {
        const status: SubscriptionStatus = event.type === 'customer.subscription.deleted' ? 'CANCELED' : mapStripeStatus(typeof obj.status === 'string' ? obj.status : undefined);
        const subId = typeof obj.id === 'string' ? obj.id : null;
        const interval = parseInterval(meta.interval) ?? 'month';
        await this.syncFromWebhook(userId, 'stripe', {
          plan: event.type === 'customer.subscription.deleted' ? 'FREE' : 'PRO',
          status,
          interval,
          providerCustomerId: customerId,
          providerSubId: subId,
          currentPeriodEnd: stripePeriodEnd(obj) ?? periodEndFor(interval, now),
          cancelAtPeriodEnd: Boolean(obj.cancel_at_period_end) || status === 'CANCELED',
        });
      } else if (event.type === 'invoice.payment_failed') {
        await this.prisma.subscription.updateMany({
          where: { userId, provider: 'stripe', NOT: { interval: 'lifetime' } },
          data: { status: 'PAST_DUE' },
        });
      }
    }

    await this.prisma.billingWebhookEvent.create({
      data: { provider: 'stripe', eventId: `stripe:${event.id}`, eventType: event.type.slice(0, 80), userId },
    });
    return { received: true };
  }

  async handleLemonSqueezyWebhook(raw: Buffer, signature: string | undefined, now = new Date()): Promise<{ received: boolean; duplicate?: boolean }> {
    const secret = this.config.get<string>('LEMONSQUEEZY_WEBHOOK_SECRET') ?? '';
    if (!verifyLemonSqueezySignature(raw, signature, secret)) {
      throw new UnauthorizedException('Invalid LemonSqueezy webhook signature');
    }
    const payload = JSON.parse(raw.toString('utf8')) as {
      meta?: { event_name?: string; custom_data?: { userId?: string; interval?: string }; webhook_id?: string };
      data?: { id?: string; attributes?: Record<string, unknown> };
    };
    const eventName = payload.meta?.event_name;
    const objId = payload.data?.id;
    const attrs = payload.data?.attributes ?? {};
    if (!eventName || !objId) throw new BadRequestException('Malformed LemonSqueezy webhook payload');

    const dedupeId = (payload.meta?.webhook_id ? `ls:${payload.meta.webhook_id}` : `ls:${eventName}:${objId}:${String(attrs.updated_at ?? '')}`).slice(0, 120);
    if (await this.prisma.billingWebhookEvent.findUnique({ where: { eventId: dedupeId } })) {
      return { received: true, duplicate: true };
    }

    const customerId = attrs.customer_id != null ? String(attrs.customer_id) : null;
    const userId = payload.meta?.custom_data?.userId ?? (await this.findUserByCustomer('lemonsqueezy', customerId));
    if (userId) {
      const interval = parseInterval(payload.meta?.custom_data?.interval) ?? (eventName === 'order_created' ? 'lifetime' : 'month');
      // a subscription's first payment also sends order_created; only a one-time (lifetime) order is handled as an order
      if (eventName === 'subscription_payment_success') {
        // the object is an invoice: its id is not the subscription's, and it has no renewal date (subscription_updated does)
        await this.prisma.subscription.updateMany({ where: { userId, provider: 'lemonsqueezy', status: 'PAST_DUE' }, data: { status: 'ACTIVE' } });
      } else if (eventName === 'subscription_created' || (eventName === 'order_created' && interval === 'lifetime')) {
        const renewsAt = typeof attrs.renews_at === 'string' ? new Date(attrs.renews_at) : null;
        await this.activateFromWebhook(userId, 'lemonsqueezy', {
          interval,
          status: mapLemonStatus(typeof attrs.status === 'string' ? attrs.status : undefined),
          providerCustomerId: customerId,
          providerSubId: objId,
          currentPeriodEnd: renewsAt && !Number.isNaN(renewsAt.getTime()) ? renewsAt : periodEndFor(interval, now),
          cancelAtPeriodEnd: Boolean(attrs.cancelled),
        });
      } else if (eventName === 'subscription_updated' || eventName === 'subscription_cancelled' || eventName === 'subscription_expired') {
        const status: SubscriptionStatus = eventName === 'subscription_expired' ? 'CANCELED' : mapLemonStatus(typeof attrs.status === 'string' ? attrs.status : undefined);
        const endsAt = typeof attrs.ends_at === 'string' ? new Date(attrs.ends_at) : typeof attrs.renews_at === 'string' ? new Date(attrs.renews_at) : null;
        await this.syncFromWebhook(userId, 'lemonsqueezy', {
          plan: eventName === 'subscription_expired' ? 'FREE' : 'PRO',
          status,
          interval,
          providerCustomerId: customerId,
          providerSubId: objId,
          currentPeriodEnd: endsAt && !Number.isNaN(endsAt.getTime()) ? endsAt : periodEndFor(interval, now),
          cancelAtPeriodEnd: Boolean(attrs.cancelled) || status === 'CANCELED',
        });
      } else if (eventName === 'subscription_payment_failed') {
        await this.prisma.subscription.updateMany({
          where: { userId, provider: 'lemonsqueezy', NOT: { interval: 'lifetime' } },
          data: { status: 'PAST_DUE' },
        });
      }
    }

    await this.prisma.billingWebhookEvent.create({
      data: { provider: 'lemonsqueezy', eventId: dedupeId, eventType: eventName.slice(0, 80), userId },
    });
    return { received: true };
  }

  private async findUserByCustomer(provider: string, customerId: string | null): Promise<string | null> {
    if (!customerId) return null;
    const row = await this.prisma.subscription.findFirst({ where: { provider, providerCustomerId: customerId }, select: { userId: true } });
    return row?.userId ?? null;
  }

  private async activateFromWebhook(
    userId: string,
    provider: string,
    d: {
      interval: BillingInterval;
      status: SubscriptionStatus;
      providerCustomerId: string | null;
      providerSubId: string | null;
      currentPeriodEnd: Date | null;
      cancelAtPeriodEnd: boolean;
    },
  ) {
    await this.syncFromWebhook(userId, provider, { plan: 'PRO', ...d });
    await this.prisma.analyticsEvent.create({ data: { userId, name: 'subscription_started', properties: { interval: d.interval, provider } } });
  }

  private async syncFromWebhook(
    userId: string,
    provider: string,
    d: {
      plan: 'FREE' | 'PRO';
      status: SubscriptionStatus;
      interval: BillingInterval;
      providerCustomerId: string | null;
      providerSubId: string | null;
      currentPeriodEnd: Date | null;
      cancelAtPeriodEnd: boolean;
    },
  ) {
    const have = await this.prisma.subscription.findUnique({ where: { userId } });
    if (have && d.interval !== 'lifetime') {
      // a lifetime purchase is kept whatever happens to a subscription the member had before it
      if (have.plan === 'PRO' && have.interval === 'lifetime') return;
      // news about an older subscription must not end the one that replaced it
      const other = !!have.providerSubId && !!d.providerSubId && have.provider === provider && have.providerSubId !== d.providerSubId;
      if (other && (d.plan === 'FREE' || d.status === 'CANCELED') && effectivePlan(have) === 'PRO') return;
    }
    await this.prisma.subscription.upsert({
      where: { userId },
      create: { userId, ...d, provider },
      update: { ...d, provider },
    });
  }

  private async createStripeCheckout(userId: string, interval: BillingInterval): Promise<string> {
    const secret = this.config.get<string>('STRIPE_SECRET_KEY') ?? '';
    const priceKey = interval === 'month' ? 'STRIPE_PRICE_MONTH' : interval === 'year' ? 'STRIPE_PRICE_YEAR' : 'STRIPE_PRICE_LIFETIME';
    const priceId = this.config.get<string>(priceKey) ?? '';
    if (!secret || !priceId) throw new BadRequestException(`Stripe is missing ${!secret ? 'STRIPE_SECRET_KEY' : priceKey}`);

    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
    const existing = await this.prisma.subscription.findUnique({ where: { userId }, select: { providerCustomerId: true } });
    const form = new URLSearchParams({
      mode: interval === 'lifetime' ? 'payment' : 'subscription',
      'line_items[0][price]': priceId,
      'line_items[0][quantity]': '1',
      success_url: `${this.appOrigin}/settings?checkout=success`,
      cancel_url: `${this.appOrigin}/settings?checkout=cancel`,
      'metadata[userId]': userId,
      'metadata[interval]': interval,
    });
    if (existing?.providerCustomerId) form.set('customer', existing.providerCustomerId);
    else if (user?.email) form.set('customer_email', user.email);
    if (interval !== 'lifetime') {
      form.set('subscription_data[metadata][userId]', userId);
      form.set('subscription_data[metadata][interval]', interval);
      if (interval === 'year') form.set('subscription_data[trial_period_days]', String(PRICES.year.trialDays));
    }

    const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      signal: AbortSignal.timeout(15_000),
    });
    const json = (await res.json().catch(() => ({}))) as { url?: string; error?: { message?: string } };
    if (!res.ok || !json.url) throw new BadGatewayException(json.error?.message ?? 'Stripe checkout session failed');
    return json.url;
  }

  private async createLemonCheckout(userId: string, interval: BillingInterval): Promise<string> {
    const apiKey = this.config.get<string>('LEMONSQUEEZY_API_KEY') ?? '';
    const storeId = this.config.get<string>('LEMONSQUEEZY_STORE_ID') ?? '';
    const variantKey = interval === 'month' ? 'LEMONSQUEEZY_VARIANT_MONTH' : interval === 'year' ? 'LEMONSQUEEZY_VARIANT_YEAR' : 'LEMONSQUEEZY_VARIANT_LIFETIME';
    const variantId = this.config.get<string>(variantKey) ?? '';
    if (!apiKey || !storeId || !variantId) {
      throw new BadRequestException('LemonSqueezy configuration incomplete');
    }
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
    const res = await fetch('https://api.lemonsqueezy.com/v1/checkouts', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/vnd.api+json',
        'Content-Type': 'application/vnd.api+json',
      },
      body: JSON.stringify({
        data: {
          type: 'checkouts',
          attributes: {
            product_options: { redirect_url: `${this.appOrigin}/settings?checkout=success` },
            checkout_data: {
              ...(user?.email ? { email: user.email } : {}),
              custom: { userId, interval },
            },
          },
          relationships: {
            store: { data: { type: 'stores', id: storeId } },
            variant: { data: { type: 'variants', id: variantId } },
          },
        },
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const json = (await res.json().catch(() => ({}))) as { data?: { attributes?: { url?: string } } };
    const url = json.data?.attributes?.url;
    if (!res.ok || !url) throw new BadGatewayException('LemonSqueezy checkout creation failed');
    return url;
  }

  private async patchStripeSubscription(subId: string, cancelAtPeriodEnd: boolean) {
    const secret = this.config.get<string>('STRIPE_SECRET_KEY') ?? '';
    if (!secret) throw new BadRequestException('STRIPE_SECRET_KEY is not configured');
    const res = await fetch(`https://api.stripe.com/v1/subscriptions/${encodeURIComponent(subId)}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ cancel_at_period_end: String(cancelAtPeriodEnd) }).toString(),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new BadGatewayException('Failed to update Stripe subscription');
  }

  private async patchLemonSubscription(subId: string, cancelled: boolean) {
    const apiKey = this.config.get<string>('LEMONSQUEEZY_API_KEY') ?? '';
    if (!apiKey) throw new BadRequestException('LEMONSQUEEZY_API_KEY is not configured');
    const res = await fetch(`https://api.lemonsqueezy.com/v1/subscriptions/${encodeURIComponent(subId)}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/vnd.api+json',
        'Content-Type': 'application/vnd.api+json',
      },
      body: JSON.stringify({ data: { type: 'subscriptions', id: subId, attributes: { cancelled } } }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new BadGatewayException('Failed to update LemonSqueezy subscription');
  }
}

@ApiTags('subscription')
@ApiBearerAuth()
@Controller('subscription')
export class SubscriptionsController {
  constructor(private readonly subs: SubscriptionsService) {}

  @Public()
  @Get('plans')
  plans() {
    return PRICES;
  }

  @Get()
  get(@CurrentUser() u: AuthUser) {
    return this.subs.get(u.sub);
  }

  @Post('checkout')
  checkout(@CurrentUser() u: AuthUser, @Body() dto: CheckoutDto) {
    return this.subs.checkout(u.sub, dto.interval);
  }

  @Post('portal')
  portal(@CurrentUser() u: AuthUser) {
    return this.subs.portal(u.sub);
  }

  @Post('cancel')
  cancel(@CurrentUser() u: AuthUser) {
    return this.subs.cancel(u.sub);
  }

  @Post('resume')
  resume(@CurrentUser() u: AuthUser) {
    return this.subs.resume(u.sub);
  }

  @Public()
  @Post('webhook/stripe')
  @HttpCode(200)
  stripeWebhook(@Req() req: Request, @Headers('stripe-signature') sig?: string) {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {}));
    return this.subs.handleStripeWebhook(raw, sig);
  }

  @Public()
  @Post('webhook/lemonsqueezy')
  @HttpCode(200)
  lemonWebhook(@Req() req: Request, @Headers('x-signature') sig?: string) {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {}));
    return this.subs.handleLemonSqueezyWebhook(raw, sig);
  }
}

@Module({ controllers: [SubscriptionsController], providers: [SubscriptionsService], exports: [SubscriptionsService] })
export class SubscriptionsModule {}
