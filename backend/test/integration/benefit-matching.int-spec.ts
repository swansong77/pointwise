import { INestApplication } from "@nestjs/common";
import { BenefitKind, BenefitPeriod, PrismaClient } from "@prisma/client";
import { api, bearer, createApp, register } from "./helpers";

/**
 * Statement credits that used to land in "Credits that matched no benefit" (issuer wording as printed; synthetic accounts and amounts):
 * a credit naming the card's brand next to the benefit's own word, a reimbursed membership, a credit older than the old 180-day
 * re-check window, and a credit beyond its period's limit.
 */
const V = "/api/v1";
const prisma = new PrismaClient();
const DAY = 86_400_000;
let app: INestApplication;
let token: string;
let userId: string;
let card: string;

beforeAll(async () => {
  app = await createApp();
  const u = await register(app);
  token = u.token;
  userId = u.userId;
  const template = await prisma.creditCard.findUniqueOrThrow({ where: { slug: "contoso-gold" } });
  const product = await prisma.creditCard.create({
    data: {
      slug: `aspire-test-${Date.now()}`,
      name: "Hilton Honors American Express Aspire Card",
      issuerId: template.issuerId,
      network: template.network,
      currencyId: template.currencyId,
      ownerId: userId,
    },
  });
  const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId } });
  card = (await prisma.walletCard.create({ data: { walletId: wallet.id, cardId: product.id, lastFour: "91234", approvedAt: new Date(Date.now() - 600 * DAY) } })).id;
  const benefit = (name: string, amountPerPeriodCents: number, period: BenefitPeriod, periodMonths: number, kind: BenefitKind = "CREDIT") =>
    prisma.userBenefit.create({ data: { walletCardId: card, name, kind, period, periodMonths, amountPerPeriodCents } });
  await benefit("Flight credit", 5000, "QUARTERLY", 3);
  await benefit("Hilton Resort credit", 20000, "SEMIANNUAL", 6);
  await benefit("Walmart+ membership credit", 1292, "MONTHLY", 1, "MEMBERSHIP");
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

const credit = (description: string, amountCents: number, daysAgo: number) =>
  prisma.transaction.create({
    data: { userId, walletCardId: card, description, amountCents, kind: "CREDIT", source: "PDF", occurredAt: new Date(Date.now() - daysAgo * DAY) },
  });
const audit = async () => (await api(app).get(`${V}/benefit-audit`).set(bearer(token)).expect(200)).body;

it("a re-check matches what used to be left over, reaching back past 180 days", async () => {
  // a quarter with two flight credits: the second is over the $50 limit
  const q = new Date();
  const quarterStart = new Date(Date.UTC(q.getUTCFullYear(), Math.floor(q.getUTCMonth() / 3) * 3 - 9, 5));
  const daysAgo = Math.round((Date.now() - quarterStart.getTime()) / DAY);
  const flight = await credit("AMEX Hilton Honors Aspire Flight Credit", 5000, daysAgo);
  const flightAgain = await credit("AMEX Hilton Honors Aspire Flight Credit", 5000, daysAgo - 1);
  const resort = await credit("AMEX Hilton Honors Aspire Resort Credit", 15000, 20);
  const walmart = await credit("Platinum Walmart+ Credit", 1399, 300);
  const before = await audit();
  expect(before.missedTransactions.map((t: { id: string }) => t.id)).toEqual(expect.arrayContaining([flight.id, flightAgain.id, resort.id, walmart.id]));
  expect(before.missedTransactions.find((t: { id: string }) => t.id === walmart.id).card).toBe("Hilton Honors American Express Aspire Card ··91234");

  const r = await api(app).post(`${V}/spending/rescan`).set(bearer(token)).send({ walletCardId: card }).expect(200);
  expect(r.body.scanned).toBeGreaterThanOrEqual(4);

  const after = await audit();
  const missed = after.missedTransactions.map((t: { id: string }) => t.id);
  for (const t of [flight, flightAgain, resort, walmart]) expect(missed).not.toContain(t.id);
  const byName = (n: string) => after.items.find((i: { benefitName: string }) => i.benefitName === n);
  // the brand words on every line did not pull the flight credits to the Hilton Resort credit
  expect(byName("Flight credit").detections.map((d: { transaction: { id: string } }) => d.transaction.id).sort()).toEqual([flight.id, flightAgain.id].sort());
  expect(byName("Hilton Resort credit").detections.map((d: { transaction: { id: string } }) => d.transaction.id)).toEqual([resort.id]);
  // the second flight credit is shown under its benefit, flagged, and adds nothing to the totals
  const over = byName("Flight credit").detections.find((d: { transaction: { id: string } }) => d.transaction.id === flightAgain.id);
  expect(over.rule).toContain("over this period's limit");
  const usages = await prisma.benefitUsage.findMany({ where: { userBenefit: { walletCardId: card, name: "Flight credit" } } });
  expect(usages.reduce((a, u) => a + u.amountCents, 0)).toBe(5000);
  // the reimbursed membership is matched by its credit (capped at the monthly amount)
  const w = await prisma.benefitUsage.findFirstOrThrow({ where: { creditTransactionId: walmart.id } });
  expect(w).toMatchObject({ amountCents: 1292, status: "CONFIRMED" });
});

it("a membership benefit is never matched by a purchase", async () => {
  const p = await prisma.transaction.create({
    data: { userId, walletCardId: card, description: "WALMART.COM 123456 AR", amountCents: 4500, kind: "PURCHASE", source: "PDF", occurredAt: new Date(Date.now() - 3 * DAY) },
  });
  await api(app).post(`${V}/spending/rescan`).set(bearer(token)).send({ walletCardId: card }).expect(200);
  expect(await prisma.benefitUsage.count({ where: { transactionId: p.id } })).toBe(0);
});
