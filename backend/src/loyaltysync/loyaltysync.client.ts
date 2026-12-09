/**
 * HTTP client for the separate LoyaltySync service. Off unless LOYALTYSYNC_URL and LOYALTYSYNC_API_KEY are set.
 * What PointWise sends: opaque household/member references (HMACs of its ids), a display name, and which account to
 * connect. Never credentials — the member types those into LoyaltySync's own page.
 */
import { BadGatewayException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { RemoteLinkHealth } from '../common/sync-link-health';
import { createHmac } from 'crypto';

export interface LsLinkView extends RemoteLinkHealth {
  id: string;
  provider: string;
  tier: 'API' | 'EMAIL' | 'AGENT';
  status: string;
  lastSyncAt: string | null;
  lastSuccessAt: string | null;
  nextRunAt: string | null;
  backoffUntil: string | null;
  disabledReason: string | null;
}

export const loyaltySyncConfigured = () => !!(process.env.LOYALTYSYNC_URL && process.env.LOYALTYSYNC_API_KEY && process.env.LOYALTYSYNC_WEBHOOK_SECRET);

@Injectable()
export class LoyaltySyncClient {
  private get base() {
    return (process.env.LOYALTYSYNC_URL ?? '').replace(/\/$/, '');
  }

  /** Stable, opaque reference for a PointWise id: LoyaltySync never learns PointWise's own ids. */
  ref(kind: 'household' | 'member', id: string): string {
    return `${kind[0]}_${createHmac('sha256', process.env.LOYALTYSYNC_WEBHOOK_SECRET ?? '').update(`${kind}:${id}`).digest('hex').slice(0, 32)}`;
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (!loyaltySyncConfigured()) throw new ServiceUnavailableException('LoyaltySync is not configured');
    let r: Response;
    try {
      r = await fetch(`${this.base}${path}`, { method, headers: { Authorization: `Bearer ${process.env.LOYALTYSYNC_API_KEY}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
    } catch {
      throw new ServiceUnavailableException('LoyaltySync is unreachable');
    }
    const text = await r.text();
    if (!r.ok) throw new BadGatewayException(`LoyaltySync: ${(() => { try { return JSON.parse(text).message; } catch { return r.status; } })()}`);
    return (text ? JSON.parse(text) : null) as T;
  }

  household(userId: string, name: string) {
    return this.call<{ id: string }>('PUT', `/v1/households/${this.ref('household', userId)}`, { name });
  }
  member(householdId: string, profileId: string, displayName: string, relationship: string) {
    return this.call<{ id: string }>('POST', `/v1/households/${householdId}/members`, { displayName, relationship, externalRef: this.ref('member', profileId) });
  }
  createLink(memberId: string, provider: string, tier: string) {
    return this.call<{ link: LsLinkView; connectUrl: string }>('POST', '/v1/links', { memberId, provider, tier });
  }
  setCredential(linkId: string, username: string, password: string) {
    return this.call<{ stored: boolean }>('PUT', `/v1/links/${linkId}/credential`, { username, password });
  }
  link(id: string) {
    return this.call<LsLinkView>('GET', `/v1/links/${id}`);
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
    return this.call<{ connectors: Array<{ provider: string; tier: string; name: string; kinds: string[] }>; catalog?: Array<{ code: string; name: string; kind: string }> }>('GET', '/v1/providers');
  }
}
