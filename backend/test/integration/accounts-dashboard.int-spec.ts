import { INestApplication } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import { api, bearer, createApp, register } from "./helpers";

/**
 * AwardWallet parity, Phase 3: the accounts dashboard (category → member groups, status, unconfirmed changes with OK
 * and Confirm all, sub-accounts, totals, Active / Archived, one member) and Add New Person. Synthetic data only.
 */
const V = "/api/v1";
const prisma = new PrismaClient();
const DAY = 86_400_000;
let app: INestApplication;
let token: string;
let other: string;
let userId: string;
let me: string;
let sam: string;
let air: string;
let hotel: string;
let bank: string;
let old: string;
const get = (p: string, t = token) => api(app).get(`${V}${p}`).set(bearer(t));
const post = (p: string, b: object, t = token) => api(app).post(`${V}${p}`).set(bearer(t)).send(b);
const patch = (p: string, b: object, t = token) => api(app).patch(`${V}${p}`).set(bearer(t)).send(b);
const RUN = Date.now().toString(36).toUpperCase();

const observe = (accountId: string, value: number, key: string) =>
  prisma.loyaltyObservation.create({ data: { userId, accountId, entity: "ACCOUNT", field: "balance", value, sourceType: "EMAIL", reliability: 60, observedAt: new Date(), method: "test", evidenceHash: key.padEnd(64, "0").slice(0, 64), dedupeKey: `${key}-${RUN}`, outcome: "PENDING", reason: "held for review" } });

beforeAll(async () => {
  app = await createApp();
  const a = await register(app);
  token = a.token;
  userId = (await prisma.user.findFirstOrThrow({ where: { email: a.email } })).id;
  other = (await register(app)).token;
  // the primary member registration made, renamed; Pro so Add New Person works
  me = (await prisma.profile.findFirstOrThrow({ where: { userId, isPrimary: true } })).id;
  await prisma.profile.update({ where: { id: me }, data: { nickname: "Me" } });
  await prisma.subscription.upsert({ where: { userId }, update: { plan: "PRO", status: "ACTIVE" }, create: { userId, plan: "PRO", status: "ACTIVE" } });
  sam = (await prisma.profile.create({ data: { userId, nickname: "Sam", relationship: "SPOUSE" } })).id;
  const policy = { policySource: "test", policyVerified: true };
  await prisma.loyaltyProgram.upsert({ where: { code: `D_AIR_${RUN}` }, update: {}, create: { code: `D_AIR_${RUN}`, name: `Dash Air ${RUN}`, kind: "AIRLINE", centsPerPoint: 1.2, policyType: "ACTIVITY", policyMonths: 12, ...policy } });
  await prisma.loyaltyProgram.upsert({ where: { code: `D_HOTEL_${RUN}` }, update: {}, create: { code: `D_HOTEL_${RUN}`, name: `Dash Hotel ${RUN}`, kind: "HOTEL", centsPerPoint: 0.5, policyType: "NEVER", ...policy } });
  const cur = await prisma.rewardCurrency.upsert({ where: { code: `D_BANK_${RUN}` }, update: {}, create: { code: `D_BANK_${RUN}`, name: `Dash Bank ${RUN}`, centsPerPoint: 1.5 } });
  air = (await post("/loyalty/accounts", { profileId: me, programCode: `D_AIR_${RUN}`, balance: 10_000, accountNumber: "DA000099887", lastActivityAt: new Date(Date.now() - 300 * DAY).toISOString() }).expect(201)).body.id;
  hotel = (await post("/loyalty/accounts", { profileId: sam, programCode: `D_HOTEL_${RUN}`, balance: 40_000 }).expect(201)).body.id;
  bank = (await post("/loyalty/accounts", { profileId: me, currencyCode: `D_BANK_${RUN}`, balance: 50_000 }).expect(201)).body.id;
  old = (await post("/loyalty/accounts", { profileId: sam, customName: "Old Coffee Club", customKind: "DINING", balance: 10 }).expect(201)).body.id;
  await patch(`/loyalty/accounts/${old}`, { archived: true }).expect(200);
  // sub-accounts: a free night under the hotel, the card that earns the bank's points
  await post("/loyalty/certificates", { profileId: sam, category: "FREE_NIGHT", name: "Dash free night", programCode: `D_HOTEL_${RUN}`, expiresAt: new Date(Date.now() + 60 * DAY).toISOString(), valueCents: 25_000 }).expect(201);
  const template = await prisma.creditCard.findUniqueOrThrow({ where: { slug: "contoso-gold" } });
  const card = await prisma.creditCard.create({ data: { name: `Dash Card ${RUN}`, slug: `dash-card-${RUN.toLowerCase()}`, issuerId: template.issuerId, network: template.network, currencyId: cur.id, ownerId: userId } });
  const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId } });
  await prisma.walletCard.create({ data: { walletId: wallet.id, cardId: card.id, profileId: me, lastFour: "4822" } });
  await observe(hotel, 42_500, "dash-hotel");
});
afterAll(async () => {
  await prisma.walletCard.deleteMany({ where: { card: { slug: `dash-card-${RUN.toLowerCase()}` } } });
  await prisma.creditCard.deleteMany({ where: { slug: `dash-card-${RUN.toLowerCase()}` } });
  await app.close();
  await prisma.$disconnect();
});

describe("TC-AWP3: accounts dashboard", () => {
  it("groups by category then member, with masked numbers, sub-accounts, totals and the unconfirmed change", async () => {
    const d = (await get("/loyalty/dashboard/accounts").expect(200)).body;
    expect(d.groups.map((g: { category: string }) => g.category)).toEqual(["Credit Cards", "Airlines", "Hotels"]);
    const rows = d.groups.flatMap((g: any) => g.persons.flatMap((p: any) => p.rows));
    const a = rows.find((r: any) => r.id === air);
    expect(a).toMatchObject({ last4: "9887", member: "Me", balance: 10_000, valueCents: 12_000 });
    expect(JSON.stringify(d)).not.toContain("DA000099887");
    expect(a.daysLeft).toBeGreaterThan(0);
    const h = rows.find((r: any) => r.id === hotel);
    expect(h).toMatchObject({ state: "UNCONFIRMED", unconfirmed: { from: 40_000, to: 42_500, delta: 2_500 } });
    expect(h.subAccounts).toEqual([expect.objectContaining({ kind: "CERTIFICATE", name: "Dash free night", valueCents: 25_000, expiringSoon: true })]);
    const b = rows.find((r: any) => r.id === bank);
    expect(b.subAccounts).toEqual([expect.objectContaining({ kind: "CARD", last4: "4822" })]);
    expect(d.portfolio.valueCents).toBe(12_000 + 20_000 + 75_000);
    expect(d.unconfirmed).toHaveLength(1);
    expect(d.expiringWithinYear.accounts).toBe(1);
    expect(d).toMatchObject({ activeCount: 3, archivedCount: 1 });
    expect(d.persons).toEqual([
      { id: null, name: "All", count: 3 },
      { id: me, name: "Me", count: 2 },
      { id: sam, name: "Sam", count: 1 },
    ]);
  });

  it("shows one member, and the Archived tab", async () => {
    const one = (await get(`/loyalty/dashboard/accounts?profileId=${sam}`).expect(200)).body;
    expect(one.groups.flatMap((g: any) => g.persons.map((p: any) => p.member))).toEqual(["Sam"]);
    const arch = (await get("/loyalty/dashboard/accounts?tab=archived").expect(200)).body;
    expect(arch.groups.flatMap((g: any) => g.persons.flatMap((p: any) => p.rows.map((r: any) => r.id)))).toEqual([old]);
    await get("/loyalty/dashboard/accounts?tab=nope").expect(400);
  });

  it("OK confirms one change; Confirm all the rest; the balances move", async () => {
    const first = (await prisma.loyaltyObservation.findFirstOrThrow({ where: { accountId: hotel, outcome: "PENDING" } })).id;
    expect((await post("/loyalty/changes/confirm", { ids: [first] }).expect(200)).body).toEqual({ confirmed: 1 });
    expect((await prisma.loyaltyAccount.findUniqueOrThrow({ where: { id: hotel } })).balance).toBe(42_500);
    await observe(air, 11_000, "dash-air");
    await observe(bank, 52_000, "dash-bank");
    expect((await post("/loyalty/changes/confirm", {}).expect(200)).body).toEqual({ confirmed: 2 });
    const d = (await get("/loyalty/dashboard/accounts").expect(200)).body;
    expect(d.unconfirmed).toEqual([]);
    expect(d.totals.change).toBe(0);
    const rows = d.groups.flatMap((g: any) => g.persons.flatMap((p: any) => p.rows));
    expect(rows.find((r: any) => r.id === air)).toMatchObject({ balance: 11_000, lastChange: { points: 1_000 } });
  });

  it("is the owner's only: another user sees nothing and cannot confirm or pick a member", async () => {
    await observe(air, 12_000, "dash-air-2");
    const d = (await get("/loyalty/dashboard/accounts", other).expect(200)).body;
    expect(d.groups).toEqual([]);
    expect((await post("/loyalty/changes/confirm", {}, other).expect(200)).body).toEqual({ confirmed: 0 });
    expect((await prisma.loyaltyAccount.findUniqueOrThrow({ where: { id: air } })).balance).toBe(11_000);
    await get(`/loyalty/dashboard/accounts?profileId=${sam}`, other).expect(404);
    await post("/loyalty/changes/confirm", { ids: ["not-a-uuid"] }).expect(400);
  });
});

describe("TC-AWP3: Add New Person", () => {
  it("takes a first and last name, shows the first name, and needs one of the two names", async () => {
    const p = (await post("/household/members", { firstName: "Robin", lastName: "Doe", email: "robin@example.test", relationship: "CHILD" }).expect(201)).body;
    expect(p).toMatchObject({ nickname: "Robin", firstName: "Robin", lastName: "Doe" });
    const named = (await post("/household/members", { nickname: "Grandpa", firstName: "Lee" }).expect(201)).body;
    expect(named.nickname).toBe("Grandpa");
    await post("/household/members", { lastName: "Only" }).expect(400);
    const upd = (await patch(`/household/members/${p.id}`, { lastName: "Smith" }).expect(200)).body;
    expect(upd).toMatchObject({ firstName: "Robin", lastName: "Smith" });
    const d = (await get("/loyalty/dashboard/accounts").expect(200)).body;
    expect(d.persons.find((x: any) => x.id === p.id)).toEqual({ id: p.id, name: "Robin", count: 0 });
  });
});
