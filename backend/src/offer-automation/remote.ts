/**
 * Offer accounts connected through BenefitSync (the separate sync service). PointWise never reads or adds offers on an
 * issuer site itself; for these accounts a "sync" is a request to BenefitSync and an approval is forwarded to it with
 * who approved and when. Results come back as signed events (backend/src/benefitsync).
 */
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../common/prisma.service';
import { BenefitSyncClient, benefitSyncConfigured } from '../benefitsync/benefitsync.client';

export interface RemoteOffers {
  configured(): boolean;
  /** override: the member confirmed a sync before BenefitSync's minimum gap (its other limits still apply) */
  requestSync(accountId: string, override?: boolean): Promise<{ status: string; decision: string; overridable?: boolean }>;
  /** the member approved these items (one approval each); BenefitSync adds them on its next governed run */
  enroll(accountId: string, items: Array<{ externalId: string }>, approvedBy: string, approvedAt: Date): Promise<Array<{ offerId: string; status: string; reason?: string }>>;
}

export const OFFER_REMOTE = Symbol('OFFER_REMOTE');

@Injectable()
export class BenefitSyncRemote implements RemoteOffers {
  constructor(
    private readonly prisma: PrismaService,
    private readonly client: BenefitSyncClient,
  ) {}

  configured() {
    return benefitSyncConfigured();
  }

  private async link(accountId: string) {
    const l = await this.prisma.benefitSyncLink.findFirst({ where: { offerAccountId: accountId } });
    if (!l) throw new Error('This account is not connected through BenefitSync');
    return l;
  }

  async requestSync(accountId: string, override = false) {
    return this.client.sync((await this.link(accountId)).remoteLinkId, override);
  }

  async enroll(accountId: string, items: Array<{ externalId: string }>, approvedBy: string, approvedAt: Date) {
    await this.link(accountId);
    // for BenefitSync accounts the item's externalId is BenefitSync's offer id
    return this.client.enroll(items.map((i) => i.externalId), approvedBy, approvedAt);
  }
}
