import { InvItem } from '../domain/offer-snapshot-diff';
import { ConnectorContext, ConnectorError, EnrollRequest, EnrollResponse, InventoryResult, OfferConnector } from './connector';

/**
 * A mock issuer for tests and demos: an in-memory list of offers per account, read and added WITHOUT any sign-in
 * (PointWise never signs in to an issuer; real automation lives in BenefitSync). Offers change between reads like a
 * real issuer's would, so the whole inventory pipeline can be exercised without touching any bank.
 *
 * Each account has its own state (so two accounts with the same label never see each other's adds). Tests seed by the
 * account's holder label, which also picks the behaviour: "flaky" times out the first read, "enrollfail" fails every
 * add, "partial" accepts the add but does not show it as added. Anything else works.
 */
interface MockSite {
  label: string;
  offers: Array<InvItem>;
  cards: Array<{ cardKey: string; label: string; lastFour: string | null }>;
  flakyDone: boolean;
}

/** by account id */
const sites = new Map<string, MockSite>();
/** what a new account with this label starts with */
const templates = new Map<string, Pick<MockSite, 'offers' | 'cards'>>();
const day = (n: number) => new Date(Date.now() + n * 86_400_000);

/** Resets the mock world; tests call this in beforeEach. */
export function resetMock(): void {
  sites.clear();
  templates.clear();
}

/** Sets what accounts with this holder label show (existing ones and new ones). */
export function setMockOffers(label: string, offers: InvItem[], cards: MockSite['cards'] = [{ cardKey: '', label: 'Card', lastFour: null }]): void {
  templates.set(label, { offers: offers.map((o) => ({ ...o })), cards });
  for (const s of sites.values()) if (s.label === label) Object.assign(s, { offers: offers.map((o) => ({ ...o })), cards });
}

/** The current offers of the (latest) account with this label. */
export function getMockOffers(label: string): InvItem[] {
  const live = [...sites.values()].filter((s) => s.label === label);
  return live.length ? live[live.length - 1].offers : (templates.get(label)?.offers ?? []);
}

/** A small default catalogue so a fresh mock account has something to find. */
export function defaultMockOffers(cardKey = ''): InvItem[] {
  const base = { cardKey, category: null, percent: null, points: null, enrolled: false };
  return [
    { ...base, externalId: 'hilton-250', merchantText: 'Hilton', title: 'Spend $500 or more, get $250 back', offerType: 'STATEMENT_CREDIT', valueCents: 25_000, minSpendCents: 50_000, endsAt: day(30) },
    { ...base, externalId: 'coffee-2', merchantText: 'Corner Coffee', title: 'Get $2 back on $10', offerType: 'STATEMENT_CREDIT', valueCents: 200, minSpendCents: 1_000, endsAt: day(60) },
    { ...base, externalId: 'dk-50', merchantText: 'DraftKings', title: 'Spend $50, get $25 back', offerType: 'STATEMENT_CREDIT', valueCents: 2_500, minSpendCents: 5_000, endsAt: day(20) },
  ];
}

function open(ctx: ConnectorContext): MockSite {
  let s = sites.get(ctx.accountId);
  if (!s) {
    const t = templates.get(ctx.accountLabel);
    s = { label: ctx.accountLabel, offers: (t?.offers ?? defaultMockOffers()).map((o) => ({ ...o })), cards: t?.cards ?? [{ cardKey: '', label: 'Card', lastFour: null }], flakyDone: false };
    sites.set(ctx.accountId, s);
  }
  return s;
}

export class MockConnector implements OfferConnector {
  id = 'mock';
  issuers = ['mock bank'];
  verified = true;
  canEnroll = true;

  async fetchInventory(ctx: ConnectorContext): Promise<InventoryResult> {
    const site = open(ctx);
    if (ctx.accountLabel === 'flaky' && !site.flakyDone) {
      site.flakyDone = true;
      throw new ConnectorError('NETWORK', 'The issuer site timed out.');
    }
    return { items: site.offers.map((o) => ({ ...o })), cards: site.cards };
  }

  async enroll(req: EnrollRequest, ctx: ConnectorContext): Promise<EnrollResponse> {
    const base = { externalId: req.externalId, cardKey: req.cardKey };
    const offer = open(ctx).offers.find((o) => o.externalId === req.externalId && o.cardKey === req.cardKey);
    if (!offer) return { ...base, outcome: 'FAILURE', message: 'The offer is no longer shown.' };
    if (offer.enrolled) return { ...base, outcome: 'ALREADY_ADDED' };
    if (ctx.accountLabel === 'enrollfail') return { ...base, outcome: 'FAILURE', message: 'The issuer refused the request.' };
    if (ctx.accountLabel === 'partial') return { ...base, outcome: 'PARTIAL', message: 'The button was pressed but the offer is not shown as added.' };
    offer.enrolled = true;
    return { ...base, outcome: 'SUCCESS' };
  }

  async healthCheck() {
    return { ok: true, message: 'The mock issuer is up.' };
  }
}
