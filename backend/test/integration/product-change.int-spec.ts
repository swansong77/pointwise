import { INestApplication } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import { api, bearer, createApp, register } from "./helpers";

/**
 * A card account that changed product (a Platinum Card converted to a Green Card, same account). Credits posted while it was a
 * Platinum match the Platinum benefits; later ones match the Green benefits; current lists show only the Green ones. Synthetic data.
 */
const V = "/api/v1";
const prisma = new PrismaClient();
const DAY = 86_400_000;
let app: INestApplication;
let token: string;
let userId: string;
let platinum: string;
let green: string;
const changedOn = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 4, 1));
const iso = (d: Date) => d.toISOString().slice(0, 10);

beforeAll(async () => {
  app = await createApp();
  ({ token, userId } = await register(app));
  const t = await prisma.creditCard.findUniqueOrThrow({ where: { slug: "contoso-gold" } });
  const product = async (name: string, benefits: Array<{ name: string; kind?: "CREDIT" | "MEMBERSHIP"; period: "MONTHLY" | "ANNUAL"; periodMonths: number; amountPerPeriodCents: number }>) =>
    (
      await prisma.creditCard.create({
        data: { slug: `pc-${name.replace(/\W+/g, "-").toLowerCase()}-${Date.now()}`, name, issuerId: t.issuerId, network: t.network, currencyId: t.currencyId, ownerId: userId, benefits: { create: benefits } },
      })
    ).id;
  platinum = await product("The Platinum Card from American Express", [
    { name: "Walmart+ membership credit", kind: "MEMBERSHIP", period: "MONTHLY", periodMonths: 1, amountPerPeriodCents: 1292 },
    { name: "CLEAR+ credit", period: "ANNUAL", periodMonths: 12, amountPerPeriodCents: 20900 },
  ]);
  green = await product("American Express Green Card", [{ name: "CLEAR+ credit", period: "ANNUAL", periodMonths: 12, amountPerPeriodCents: 20900 }]);
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

async function greenAccount(lastFour: string) {
  const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId } });
  const wc = await prisma.walletCard.create({ data: { walletId: wallet.id, cardId: green, lastFour, approvedAt: new Date(Date.now() - 900 * DAY) } });
  await prisma.userBenefit.create({ data: { walletCardId: wc.id, name: "CLEAR+ credit", period: "ANNUAL", periodMonths: 12, amountPerPeriodCents: 20900 } });
  return wc.id;
}
const credit = (walletCardId: string, description: string, amountCents: number, at: Date) =>
  prisma.transaction.create({ data: { userId, walletCardId, description, amountCents, kind: "CREDIT", source: "PDF", occurredAt: at } });

it("recording 'was a Platinum until …' matches the Platinum-era credits, keeps them out of current lists, and can be undone", async () => {
  const card = await greenAccount("31001");
  const before = new Date(changedOn.getTime() - 40 * DAY);
  const w1 = await credit(card, "Platinum Walmart+ Credit", 1399, before);
  const w2 = await credit(card, "Platinum Walmart+ Credit", 1399, new Date(changedOn.getTime() - 10 * DAY));
  const clearOld = await credit(card, "AMEX CLEAR PLUS CREDIT", 20900, before);
  const clearNew = await credit(card, "AMEX CLEAR PLUS CREDIT", 20900, new Date(changedOn.getTime() + 20 * DAY));
  // without the history these match nothing (the Green Card has no Walmart+ benefit)
  await api(app).post(`${V}/spending/rescan`).set(bearer(token)).send({ walletCardId: card }).expect(200);
  expect(await prisma.benefitUsage.count({ where: { creditTransactionId: { in: [w1.id, w2.id] } } })).toBe(0);

  const res = await api(app).post(`${V}/wallet/cards/${card}/product-history`).set(bearer(token)).send({ mode: "EARLIER", cardId: platinum, changedOn: iso(changedOn) }).expect(200);
  expect(res.body.summary).toBe(`Platinum until ${iso(changedOn)}, Green since.`);
  expect(res.body.changes).toEqual([expect.objectContaining({ from: { id: platinum, name: "The Platinum Card from American Express" }, to: { id: green, name: "American Express Green Card" }, recordedAs: "EARLIER" })]);
  const names = res.body.earlierBenefits.map((b: { name: string }) => b.name).sort();
  expect(names).toEqual([`CLEAR+ credit (Platinum, until ${iso(changedOn)})`, `Walmart+ membership credit (Platinum, until ${iso(changedOn)})`]);

  const usage = async (txId: string) =>
    prisma.benefitUsage.findFirst({ where: { creditTransactionId: txId }, select: { amountCents: true, userBenefit: { select: { name: true } } } });
  expect((await usage(w1.id))?.userBenefit.name).toMatch(/^Walmart\+ membership credit \(Platinum/);
  expect((await usage(w2.id))?.amountCents).toBe(1292);
  // the same benefit name on both products: each credit goes to the product the account had that day
  expect((await usage(clearOld.id))?.userBenefit.name).toMatch(/^CLEAR\+ credit \(Platinum/);
  expect((await usage(clearNew.id))?.userBenefit.name).toBe("CLEAR+ credit");

  // current lists show the Green Card's benefits only; the audit no longer lists these credits as unmatched
  const list = (await api(app).get(`${V}/benefits`).set(bearer(token)).expect(200)).body;
  const mine = (Array.isArray(list) ? list : list.items).filter((b: { walletCardId?: string; walletCard?: { id: string } }) => (b.walletCardId ?? b.walletCard?.id) === card);
  expect(mine.map((b: { name: string }) => b.name)).toEqual(["CLEAR+ credit"]);
  const audit = (await api(app).get(`${V}/benefit-audit`).set(bearer(token)).expect(200)).body;
  for (const t of [w1, w2, clearOld, clearNew]) expect(audit.missedTransactions.map((m: { id: string }) => m.id)).not.toContain(t.id);

  // undo puts the account back as it was
  const undone = await api(app).delete(`${V}/wallet/cards/${card}/product-history/latest`).set(bearer(token)).expect(200);
  expect(undone.body.changes).toEqual([]);
  expect(undone.body.earlierBenefits).toEqual([]);
  expect(await prisma.benefitUsage.count({ where: { creditTransactionId: { in: [w1.id, w2.id] } } })).toBe(0);
  expect((await prisma.userBenefit.findFirstOrThrow({ where: { walletCardId: card, name: "CLEAR+ credit" } })).activeFrom).toBeNull();
});

it("changing the product now retires the old benefits, adds the new product's, and switches the account", async () => {
  const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId } });
  const card = (await prisma.walletCard.create({ data: { walletId: wallet.id, cardId: platinum, lastFour: "31002", approvedAt: new Date(Date.now() - 900 * DAY) } })).id;
  await api(app).post(`${V}/benefits/apply-templates/${card}`).set(bearer(token)).expect((r) => r.status < 300);
  const res = await api(app).post(`${V}/wallet/cards/${card}/product-history`).set(bearer(token)).send({ mode: "CHANGE", cardId: green, changedOn: iso(changedOn) }).expect(200);
  expect(res.body.summary).toBe(`Platinum until ${iso(changedOn)}, Green since.`);
  expect((await prisma.walletCard.findUniqueOrThrow({ where: { id: card } })).cardId).toBe(green);
  const all = await prisma.userBenefit.findMany({ where: { walletCardId: card }, orderBy: { name: "asc" } });
  expect(all.map((b) => [b.name, b.enabled])).toEqual([
    ["CLEAR+ credit", true],
    [`CLEAR+ credit (Platinum, until ${iso(changedOn)})`, false],
    [`Walmart+ membership credit (Platinum, until ${iso(changedOn)})`, false],
  ]);
  // undo restores the Platinum
  await api(app).delete(`${V}/wallet/cards/${card}/product-history/latest`).set(bearer(token)).expect(200);
  expect((await prisma.walletCard.findUniqueOrThrow({ where: { id: card } })).cardId).toBe(platinum);
  expect((await prisma.userBenefit.findMany({ where: { walletCardId: card }, orderBy: { name: "asc" } })).map((b) => [b.name, b.enabled])).toEqual([
    ["CLEAR+ credit", true],
    ["Walmart+ membership credit", true],
  ]);
});

it("refuses a future date, the same product, someone else's card and out-of-order changes", async () => {
  const card = await greenAccount("31003");
  const post = (body: object, t = token) => api(app).post(`${V}/wallet/cards/${card}/product-history`).set(bearer(t)).send(body);
  await post({ mode: "EARLIER", cardId: platinum, changedOn: iso(new Date(Date.now() + 5 * DAY)) }).expect(400);
  await post({ mode: "EARLIER", cardId: green, changedOn: iso(changedOn) }).expect(400);
  const other = await register(app);
  await post({ mode: "EARLIER", cardId: platinum, changedOn: iso(changedOn) }, other.token).expect(404);
  await post({ mode: "EARLIER", cardId: platinum, changedOn: iso(changedOn) }).expect(200);
  await post({ mode: "CHANGE", cardId: platinum, changedOn: iso(new Date(changedOn.getTime() - 30 * DAY)) }).expect(400);
});

it("a card the catalog has no benefits for: add its earlier benefit by hand, and the credit that matched nothing now matches", async () => {
  const t = await prisma.creditCard.findUniqueOrThrow({ where: { slug: "contoso-gold" } });
  const mk = (name: string) => prisma.creditCard.create({ data: { slug: `pc-${name.replace(/\W+/g, "-").toLowerCase()}-${Date.now()}`, name, issuerId: t.issuerId, network: t.network, currencyId: t.currencyId, ownerId: userId } });
  const preferred = await mk("Chase Sapphire Preferred Card"); // no catalog benefits
  const freedom = await mk("Chase Freedom");
  const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId } });
  const card = (await prisma.walletCard.create({ data: { walletId: wallet.id, cardId: freedom.id, lastFour: "41234" } })).id;
  const hotel = await credit(card, "ANNUAL HOTEL CREDIT", 5000, new Date(changedOn.getTime() - 30 * DAY));
  const url = `${V}/wallet/cards/${card}/product-history`;

  const rec = await api(app).post(url).set(bearer(token)).send({ mode: "EARLIER", cardId: preferred.id, changedOn: iso(changedOn) }).expect(200);
  expect(rec.body.catalogBenefits).toBe(0);
  expect(rec.body.earlierBenefits).toEqual([]);
  expect(await prisma.benefitUsage.count({ where: { creditTransactionId: hotel.id } })).toBe(0);
  const changeId = rec.body.changes[0].id as string;

  const add = (body: object, t = token, id = changeId) => api(app).post(`${url}/${id}/benefits`).set(bearer(t)).send(body);
  const added = await add({ name: "Annual hotel credit", amountCents: 5000, period: "ANNUAL" }).expect(200);
  expect(added.body.earlierBenefits.map((b: { name: string }) => b.name)).toEqual([`Annual hotel credit (Chase Sapphire Preferred, until ${iso(changedOn)})`]);
  expect(added.body.earlierBenefits[0].usedCents).toBe(5000);
  expect(added.body.rescan.benefitUpdates.length).toBeGreaterThanOrEqual(1);
  expect((await prisma.benefitUsage.findFirstOrThrow({ where: { creditTransactionId: hotel.id } })).status).toBe("CONFIRMED");
  // not among the card's current benefits
  const list = (await api(app).get(`${V}/benefits`).set(bearer(token)).expect(200)).body;
  const mine = (Array.isArray(list) ? list : list.items).filter((b: { walletCardId?: string; walletCard?: { id: string } }) => (b.walletCardId ?? b.walletCard?.id) === card);
  expect(mine).toEqual([]);

  // the same benefit twice, bad input, another person's card or change
  await add({ name: "Annual hotel credit", amountCents: 5000, period: "ANNUAL" }).expect(409);
  await add({ name: "x", amountCents: 5000, period: "ANNUAL" }).expect(400);
  await add({ name: "Hotel", amountCents: 0, period: "ANNUAL" }).expect(400);
  await add({ name: "Hotel", amountCents: 5000, period: "WEEKLY" }).expect(400);
  const other = await register(app);
  await add({ name: "Dining credit", amountCents: 1000, period: "MONTHLY" }, other.token).expect(404);
  await add({ name: "Dining credit", amountCents: 1000, period: "MONTHLY" }, token, "00000000-0000-4000-8000-000000000000").expect(404);

  // removing it leaves the credit unmatched again; only an earlier benefit can be removed this way
  const id = added.body.earlierBenefits[0].id as string;
  const current = await prisma.userBenefit.create({ data: { walletCardId: card, name: "Current thing", period: "ANNUAL", periodMonths: 12, amountPerPeriodCents: 100 } });
  await api(app).delete(`${url}/benefits/${current.id}`).set(bearer(token)).expect(404);
  await api(app).delete(`${url}/benefits/${id}`).set(bearer(other.token)).expect(404);
  const removed = await api(app).delete(`${url}/benefits/${id}`).set(bearer(token)).expect(200);
  expect(removed.body.earlierBenefits).toEqual([]);
  expect(await prisma.benefitUsage.count({ where: { creditTransactionId: hotel.id } })).toBe(0);
});

it("copies another account's benefits as the earlier card's, so credits from before the change match", async () => {
  const t = await prisma.creditCard.findUniqueOrThrow({ where: { slug: "contoso-gold" } });
  const mk = (name: string) => prisma.creditCard.create({ data: { slug: `pc-${name.replace(/\W+/g, "-").toLowerCase()}-${Date.now()}`, name, issuerId: t.issuerId, network: t.network, currencyId: t.currencyId, ownerId: userId } });
  const gold = await mk("Contoso Charge Card"); // no catalog benefits
  const light = await mk("Contoso Light Card");
  const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId } });
  const mkCard = (cardId: string, lastFour: string) => prisma.walletCard.create({ data: { walletId: wallet.id, cardId, lastFour, approvedAt: new Date(Date.now() - 900 * DAY) } });
  const sibling = await mkCard(gold.id, "51111"); // an account that still has the earlier card
  const converted = await mkCard(light.id, "52222");
  await prisma.userBenefit.create({ data: { walletCardId: sibling.id, name: "Saks credit", period: "SEMIANNUAL", periodMonths: 6, amountPerPeriodCents: 5000 } });
  const saks = await credit(converted.id, "CHARGE SAKS CREDIT", 5000, new Date(changedOn.getTime() - 20 * DAY));
  const url = `${V}/wallet/cards/${converted.id}/product-history`;

  const rec = await api(app).post(url).set(bearer(token)).send({ mode: "EARLIER", cardId: gold.id, changedOn: iso(changedOn) }).expect(200);
  expect(rec.body.copySources).toEqual([{ changeId: rec.body.changes[0].id, walletCardId: sibling.id, label: "Contoso Charge Card ··51111", benefits: 1 }]);
  const copy = (body: object, t = token) => api(app).post(`${url}/${rec.body.changes[0].id}/copy-benefits`).set(bearer(t)).send(body);

  const done = await copy({ sourceWalletCardId: sibling.id }).expect(200);
  expect(done.body.copied).toBe(1);
  expect(done.body.earlierBenefits.map((b: { name: string }) => b.name)).toEqual([`Saks credit (Contoso Charge, until ${iso(changedOn)})`]);
  expect((await prisma.benefitUsage.findFirstOrThrow({ where: { creditTransactionId: saks.id } })).status).toBe("CONFIRMED");
  // the source account is untouched, and copying twice adds nothing
  expect(await prisma.userBenefit.count({ where: { walletCardId: sibling.id } })).toBe(1);
  expect((await copy({ sourceWalletCardId: sibling.id }).expect(200)).body.copied).toBe(0);

  // only one of the person's own accounts of the earlier card
  await copy({ sourceWalletCardId: converted.id }).expect(400);
  await copy({ sourceWalletCardId: (await mkCard(light.id, "53333")).id }).expect(400);
  await copy({ sourceWalletCardId: "not-a-uuid" }).expect(400);
  const other = await register(app);
  await copy({ sourceWalletCardId: sibling.id }, other.token).expect(404);
});

it("a benefit the card used to have (with the day it ended) matches credits from then, stays out of current lists, and can be removed", async () => {
  const t = await prisma.creditCard.findUniqueOrThrow({ where: { slug: "contoso-gold" } });
  const product = await prisma.creditCard.create({ data: { slug: `pc-ended-${Date.now()}`, name: "Contoso Reserve Card", issuerId: t.issuerId, network: t.network, currencyId: t.currencyId, ownerId: userId } });
  const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId } });
  const card = (await prisma.walletCard.create({ data: { walletId: wallet.id, cardId: product.id, lastFour: "61111", approvedAt: new Date(Date.now() - 900 * DAY) } })).id;
  const endedOn = new Date(Date.now() - 40 * DAY);
  const shop = await credit(card, "RESERVE SHOPPING CREDIT", 5000, new Date(endedOn.getTime() - 20 * DAY));
  const url = `${V}/wallet/cards/${card}/product-history/ended-benefits`;
  const body = { name: "Shopping credit", amountCents: 5000, period: "SEMIANNUAL", endedOn: iso(endedOn) };
  const post = (b: object, tk = token) => api(app).post(url).set(bearer(tk)).send(b);

  const done = await post(body).expect(200);
  expect(done.body.earlierBenefits.map((b: { name: string }) => b.name)).toEqual([`Shopping credit (Contoso Reserve, until ${iso(endedOn)})`]);
  expect((await prisma.benefitUsage.findFirstOrThrow({ where: { creditTransactionId: shop.id } })).status).toBe("CONFIRMED");
  const list = (await api(app).get(`${V}/benefits`).set(bearer(token)).expect(200)).body;
  expect((Array.isArray(list) ? list : list.items).filter((b: { walletCardId?: string; walletCard?: { id: string } }) => (b.walletCardId ?? b.walletCard?.id) === card)).toEqual([]);

  await post(body).expect(409);
  await post({ ...body, name: "x" }).expect(400);
  await post({ ...body, endedOn: "not a date" }).expect(400);
  await post({ ...body, name: "Other", endedOn: iso(new Date(Date.now() + 5 * DAY)) }).expect(400);
  await post(body, (await register(app)).token).expect(404);

  const removed = await api(app).delete(`${V}/wallet/cards/${card}/product-history/benefits/${done.body.earlierBenefits[0].id}`).set(bearer(token)).expect(200);
  expect(removed.body.earlierBenefits).toEqual([]);
});
