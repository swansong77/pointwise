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
