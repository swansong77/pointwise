/**
 * HTTP client for the separate BenefitSync service. Off unless BENEFITSYNC_URL, BENEFITSYNC_API_KEY and
 * BENEFITSYNC_WEBHOOK_SECRET are set. PointWise sends opaque household/member references (HMACs of its ids), a
 * display name, the cards it knows and the member's approvals — never credentials.
 */
import { BadGatewayException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { RemoteLinkHealth } from '../common/sync-link-health';
import { createHmac } from 'crypto';

export const benefitSyncConfigured = () => !!(process.env.BENEFITSYNC_URL && process.env.BENEFITSYNC_API_KEY && process.env.BENEFITSYNC_WEBHOOK_SECRET);

export interface BsLinkView extends RemoteLinkHealth {
  id: string;
  provider: string;
  tier: 'API' | 'EMAIL' | 'AGENT';
  status: string;
  permissions?: string[];
}

@Injectable()
export class BenefitSyncClient {
  private get base() {
    return (process.env.BENEFITSYNC_URL ?? '').replace(/\/$/, '');
  }

  ref(kind: 'household' | 'member' | 'card', id: string): string {
    return `${kind[0]}_${createHmac('sha256', process.env.BENEFITSYNC_WEBHOOK_SECRET ?? '').update(`${kind}:${id}`).digest('hex').slice(0, 32)}`;
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (!benefitSyncConfigured()) throw new ServiceUnavailableException('BenefitSync is not configured');
    let r: Response;
    try {
      r = await fetch(`${this.base}${path}`, { method, headers: { Authorization: `Bearer ${process.env.BENEFITSYNC_API_KEY}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
    } catch {
      throw new ServiceUnavailableException('BenefitSync is unreachable');
    }
    const text = await r.text();
    if (!r.ok) throw new BadGatewayException(`BenefitSync: ${(() => { try { return JSON.parse(text).message; } catch { return r.status; } })()}`);
    return (text ? JSON.parse(text) : null) as T;
  }

  household(userId: string, name: string) {
    return this.call<{ id: string }>('PUT', `/v1/households/${this.ref('household', userId)}`, { name });
  }
  member(householdId: string, profileId: string, displayName: string, relationship: string) {
    return this.call<{ id: string }>('POST', `/v1/households/${householdId}/members`, { displayName, relationship, externalRef: this.ref('member', profileId) });
  }
  card(memberId: string, c: { issuer: string; product: string; last4?: string; walletCardId: string }) {
    return this.call<{ card: { id: string } }>('POST', `/v1/members/${memberId}/cards`, { issuer: c.issuer, product: c.product, last4: c.last4, externalKey: this.ref('card', c.walletCardId) });
  }
  createLink(memberId: string, provider: string, tier: string) {
    return this.call<{ link: BsLinkView; connectUrl: string }>('POST', '/v1/links', { memberId, provider, tier });
  }
  link(id: string) {
    return this.call<BsLinkView>('GET', `/v1/links/${id}`);
  }
  /** when the household last used PointWise: the service slows a dormant member's syncs down, never an active one's */
  activity(memberId: string, lastActiveAt: Date) {
    return this.call<{ id: string }>('PUT', `/v1/members/${memberId}/activity`, { lastActiveAt: lastActiveAt.toISOString() });
  }
  /** override: the member confirmed a sync before the minimum gap */
  sync(id: string, override = false) {
    return this.call<{ status: string; decision: string; changed?: boolean; overridable?: boolean }>('POST', `/v1/links/${id}/sync`, override ? { override: true } : undefined);
  }
  /** event-based refresh: asks the service to read these fields soon; its governor (minimum gap, caps, backoff) still decides */
  hint(id: string, fields: string[]) {
    return this.call<{ nextRunAt: string }>('POST', '/v1/sync/hint', { linkId: id, fields });
  }
  /** the member's code for a live MFA wait, passed straight through */
  submitCode(approvalId: string, code: string) {
    return this.call<{ accepted: boolean }>('POST', `/v1/approvals/${approvalId}/code`, { code });
  }
  resume(id: string) {
    return this.call<{ status: string; decision: string }>('POST', `/v1/links/${id}/resume`);
  }
  disconnect(id: string) {
    return this.call<{ revoked: boolean }>('DELETE', `/v1/links/${id}`);
  }
  providers() {
    return this.call<{ connectors: Array<{ provider: string; tier: string; name: string; actions?: string[] }>; catalog?: Array<{ code: string; name: string; kind: string }> }>('GET', '/v1/providers');
  }
  enroll(offerIds: string[], approvedBy: string, approvedAt: Date) {
    return this.call<Array<{ offerId: string; status: string; reason?: string }>>('POST', '/v1/offers/enroll', { offerIds, approvedBy, approvedAt: approvedAt.toISOString(), approvalText: 'The member approved adding this offer in PointWise.' });
  }
  optimize(householdId: string, body: { merchant: string; category?: string | null; amountCents: number; kind?: string }) {
    return this.call<{ best: unknown; options: unknown[] }>('POST', `/v1/households/${householdId}/optimize`, body);
  }
}
