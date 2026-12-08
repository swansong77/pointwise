import { INestApplication } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import { LoyaltyCatalogService } from "../../src/loyalty/loyalty-catalog.service";
import { api, bearer, createApp, register } from "./helpers";

/**
 * AwardWallet parity, Phase 2: the catalog import (ADR-035), the "Add a program" search, published point values,
 * the account edit form's settings, and stored program sign-ins (ADR-036). Synthetic data only.
 */
const V = "/api/v1";
const prisma = new PrismaClient();
let app: INestApplication;
let catalog: LoyaltyCatalogService;
let token: string;
let other: string;
let userId: string;
let me: string;
let sam: string;
let strangerProfile: string;
const PASSWORD = "integration-pass-1";
const get = (p: string, t = token) => api(app).get(`${V}${p}`).set(bearer(t));
const post = (p: string, b: object, t = token) => api(app).post(`${V}${p}`).set(bearer(t)).send(b);
const put = (p: string, b: object, t = token) => api(app).put(`${V}${p}`).set(bearer(t)).send(b);
const patch = (p: string, b: object, t = token) => api(app).patch(`${V}${p}`).set(bearer(t)).send(b);
const del = (p: string, t = token) => api(app).delete(`${V}${p}`).set(bearer(t));

// codes unique to this suite so reruns and other suites do not collide
const RUN = `t${Date.now().toString(36)}`;
const AW = [
  { awId: 900001, code: `${RUN}rail`, name: "Test Rail", shortName: "Test Rail", programName: "Guest Points", displayName: "Test Rail (Guest Points)", category: "Trains", keywords: `testrail.example, rail points, ${RUN}rail.example`, popularity: 80, updates: { server: true, extension: true } },
  { awId: 900002, code: `${RUN}cafe`, name: "Test Cafe", displayName: "Test Cafe (Stars)", category: "Dining", keywords: "cafe stars", popularity: 60, updates: { extension: true } },
  { awId: 900003, code: `${RUN}air`, name: "Catalog Air", displayName: "Catalog Air (Miles)", category: "Airlines", keywords: "", popularity: 0, updates: {} },
];
const RAIL = `AW_${RUN.toUpperCase()}RAIL`;
const CAFE = `AW_${RUN.toUpperCase()}CAFE`;

beforeAll(async () => {
  process.env.CREDENTIAL_ENC_KEY = "integration-credential-key-0123456789abcdef";
  app = await createApp();
  catalog = app.get(LoyaltyCatalogService);
  const a = await register(app);
  token = a.token;
  userId = (await prisma.user.findFirstOrThrow({ where: { email: a.email } })).id;
  const b = await register(app);
  other = b.token;
  const otherId = (await prisma.user.findFirstOrThrow({ where: { email: b.email } })).id;
  me = (await prisma.profile.create({ data: { userId, nickname: "Me", relationship: "SELF", isPrimary: true } })).id;
  sam = (await prisma.profile.create({ data: { userId, nickname: "Sam", relationship: "SPOUSE" } })).id;
  strangerProfile = (await prisma.profile.create({ data: { userId: otherId, nickname: "Stranger", relationship: "SELF", isPrimary: true } })).id;
  // a hand-typed account named like a catalog program, to be linked by map-accounts
  await prisma.rewardCurrency.upsert({ where: { code: "CHASE_UR" }, update: {}, create: { code: "CHASE_UR", name: "Chase Ultimate Rewards", centsPerPoint: 1.5 } });
});
afterAll(async () => {
  await prisma.loyaltyProgram.deleteMany({ where: { code: { in: [RAIL, CAFE, `AW_${RUN.toUpperCase()}AIR`] } } });
  await app.close();
  await prisma.$disconnect();
});

describe("TC-AWP2: catalog import", () => {
  it("previews without writing, then adds the programs with their categories, other names and sites", async () => {
    const preview = await catalog.importCatalog(AW, false);
    expect(preview).toMatchObject({ catalog: 3, created: 3, applied: false });
    expect(await prisma.loyaltyProgram.count({ where: { code: RAIL } })).toBe(0);
    const done = await catalog.importCatalog(AW, true);
    expect(done.applied).toBe(true);
    const rail = await prisma.loyaltyProgram.findUniqueOrThrow({ where: { code: RAIL } });
    expect(rail).toMatchObject({ kind: "TRAIN", origin: "AWARDWALLET", awCode: `${RUN}rail`, displayName: "Test Rail (Guest Points)", policyType: "UNKNOWN" });
    expect(rail.domains).toEqual(["testrail.example", `${RUN}rail.example`]);
    expect(rail.aliases).toEqual(expect.arrayContaining(["rail points", "Guest Points"]));
    expect(rail.syncModes).toEqual(["server", "extension"]);
  });

  it("is idempotent: a second import links the same rows", async () => {
    const again = await catalog.importCatalog(AW, true);
    expect(again.created).toBe(0);
    expect(again.linkedPrograms).toBe(3);
    expect(await prisma.loyaltyProgram.count({ where: { awCode: `${RUN}rail` } })).toBe(1);
  });
});

describe("TC-AWP2: Add a program search", () => {
  it("searches names, other names and sites, by category, with counts and the attribution", async () => {
    const byName = await get(`/loyalty/catalog?q=${RUN}rail`).expect(200);
    expect(byName.body.results[0]).toMatchObject({ code: RAIL, type: "program", category: "Trains", kind: "TRAIN" });
    expect(byName.body.attribution.text).toBe("Point and mile values are calculated and managed by AwardWallet.");
    const byAlias = await get("/loyalty/catalog?q=cafe%20stars&category=Dining").expect(200);
    expect(byAlias.body.results.map((r: { code: string }) => r.code)).toContain(CAFE);
    const trains = await get("/loyalty/catalog?category=Trains&limit=200").expect(200);
    expect(trains.body.results.every((r: { category: string }) => r.category === "Trains")).toBe(true);
    expect(trains.body.categories.find((c: { category: string }) => c.category === "Trains").count).toBeGreaterThanOrEqual(1);
    expect(trains.body.popular.length).toBeGreaterThan(0);
    // bank points appear under Credit Cards as currencies
    const cards = await get("/loyalty/catalog?category=Credit%20Cards&q=chase").expect(200);
    expect(cards.body.results[0]).toMatchObject({ type: "currency", code: "CHASE_UR" });
  });

  it("needs a sign-in and rejects a bad limit", async () => {
    await api(app).get(`${V}/loyalty/catalog`).expect(401);
    await get("/loyalty/catalog?limit=5000").expect(400);
  });
});

describe("TC-AWP2: point values", () => {
  it("stores AwardWallet's published value and accounts use it unless they have their own", async () => {
    const out = await catalog.applyValues({ providers: [{ provider: "Test Rail (Guest Points)", average_value: "1.75" }, { provider: "Unknown Program", average_value: "1" }] });
    expect(out).toMatchObject({ providers: 2, matched: 1, missing: ["Unknown Program"] });
    const acct = await post("/loyalty/accounts", { profileId: me, programCode: RAIL, balance: 10_000 }).expect(201);
    expect(acct.body).toMatchObject({ centsPerPoint: 1.75, valueSource: "AWARDWALLET", valueCents: 17_500, catalogCode: `${RUN}rail` });
    const own = await patch(`/loyalty/accounts/${acct.body.id}`, { customCentsPerPoint: 2 }).expect(200);
    expect(own.body).toMatchObject({ centsPerPoint: 2, valueSource: "ACCOUNT" });
    await del(`/loyalty/accounts/${acct.body.id}`).expect(204);
  });

  it("refreshValues fetches the feed and survives a failure", async () => {
    const ok = (async () => ({ ok: true, json: async () => ({ providers: [{ provider: "Test Cafe (Stars)", average_value: "0.4" }] }) })) as unknown as typeof fetch;
    expect(await catalog.refreshValues(new Date(), ok)).toBe(1);
    expect(Number((await prisma.loyaltyProgram.findUniqueOrThrow({ where: { code: CAFE } })).awValueCents)).toBe(0.4);
    const bad = (async () => ({ ok: false, status: 503 })) as unknown as typeof fetch;
    expect(await catalog.refreshValues(new Date(), bad)).toBe(0);
    process.env.AW_VALUES_DISABLED = "true";
    expect(await catalog.refreshValues(new Date(), ok)).toBe(0);
    delete process.env.AW_VALUES_DISABLED;
  });
});

describe("TC-AWP2: hand-typed accounts mapped to the catalog", () => {
  it("previews, then links by name without touching balances", async () => {
    const typed = await post("/loyalty/accounts", { profileId: me, customName: "Test Rail", balance: 321 }).expect(201);
    const preview = await catalog.mapAccounts(false, userId);
    expect(preview.matches).toEqual([{ accountId: typed.body.id, to: RAIL }]);
    expect((await prisma.loyaltyAccount.findUniqueOrThrow({ where: { id: typed.body.id } })).programId).toBeNull();
    await catalog.mapAccounts(true, userId);
    const row = await prisma.loyaltyAccount.findUniqueOrThrow({ where: { id: typed.body.id }, include: { program: true } });
    expect(row).toMatchObject({ customName: null, balance: 321 });
    expect(row.program?.code).toBe(RAIL);
    await del(`/loyalty/accounts/${typed.body.id}`).expect(204);
  });
});

describe("TC-AWP2: the account edit form", () => {
  let id: string;
  beforeAll(async () => {
    id = (await post("/loyalty/accounts", { profileId: me, programCode: RAIL, balance: 5000, expiresAt: new Date(Date.now() + 40 * 86_400_000).toISOString() }).expect(201)).body.id;
  });

  it("changes the owner within the household only", async () => {
    const moved = await patch(`/loyalty/accounts/${id}`, { profileId: sam }).expect(200);
    expect(moved.body).toMatchObject({ profileId: sam, member: "Sam" });
    await patch(`/loyalty/accounts/${id}`, { profileId: strangerProfile }).expect(404);
  });

  it("Don't expire clears the expiry; Archived leaves the totals; both come back", async () => {
    const before = await get("/loyalty/accounts").expect(200);
    expect(before.body.find((a: { id: string }) => a.id === id).prediction.expiresAt).toBeTruthy();
    const ne = await patch(`/loyalty/accounts/${id}`, { doNotExpire: true }).expect(200);
    expect(ne.body.doNotExpire).toBe(true);
    expect(ne.body.prediction.expiresAt).toBeNull();
    const arch = await patch(`/loyalty/accounts/${id}`, { archived: true }).expect(200);
    expect(arch.body).toMatchObject({ archived: true, active: false });
    const back = await patch(`/loyalty/accounts/${id}`, { archived: false, doNotExpire: false }).expect(200);
    expect(back.body).toMatchObject({ archived: false, active: true, doNotExpire: false });
  });

  it("Balance Watch records an expected transfer; Don't update turns off watching and updating", async () => {
    const w = await patch(`/loyalty/accounts/${id}`, { balanceWatch: { source: "Test Bank Points", expectedPoints: 20000, requestedAt: "2026-12-01" } }).expect(200);
    expect(w.body.balanceWatch).toMatchObject({ source: "Test Bank Points", expectedPoints: 20000 });
    expect(w.body.balanceWatch.startedAt).toBeTruthy();
    const off = await patch(`/loyalty/accounts/${id}`, { dontUpdate: true }).expect(200);
    expect(off.body).toMatchObject({ dontUpdate: true, backgroundUpdating: false, balanceWatch: null, autoLogin: false });
    await patch(`/loyalty/accounts/${id}`, { balanceWatch: { expectedPoints: 1 } }).expect(400);
    const on = await patch(`/loyalty/accounts/${id}`, { dontUpdate: false, backgroundUpdating: true, goalPoints: 50000 }).expect(200);
    expect(on.body).toMatchObject({ dontUpdate: false, backgroundUpdating: true, goalPoints: 50000 });
    await patch(`/loyalty/accounts/${id}`, { balanceWatch: null }).expect(200);
  });

  it("Auto-login and the server vault need a stored sign-in", async () => {
    await patch(`/loyalty/accounts/${id}`, { autoLogin: true }).expect(400);
    await patch(`/loyalty/accounts/${id}`, { credentialMode: "SERVER_VAULT" }).expect(400);
    // an older client's "Program e-mails" is no live source with e-mails on
    const email = await patch(`/loyalty/accounts/${id}`, { credentialMode: "EMAIL", emailUpdates: false }).expect(200);
    expect([email.body.credentialMode, email.body.emailUpdates]).toEqual(["MANUAL", false]);
    const back = await patch(`/loyalty/accounts/${id}`, { credentialMode: "EMAIL" }).expect(200);
    expect([back.body.credentialMode, back.body.emailUpdates]).toEqual(["MANUAL", true]);
    // the live source and e-mails are set independently
    const both = await patch(`/loyalty/accounts/${id}`, { credentialMode: "EXTENSION", emailUpdates: true }).expect(200);
    expect([both.body.credentialMode, both.body.emailUpdates]).toEqual(["EXTENSION", true]);
  });

  it("another user cannot edit or read it", async () => {
    await patch(`/loyalty/accounts/${id}`, { archived: true }, other).expect(404);
    await get(`/loyalty/accounts/${id}/credential`, other).expect(404);
  });

  describe("stored sign-ins", () => {
    it("saves encrypted and shows only a masked login", async () => {
      const saved = await put(`/loyalty/accounts/${id}/credential`, { login: "RAIL123456789", password: "s3cret-pass" }).expect(200);
      expect(saved.body).toMatchObject({ stored: true, loginMasked: "••••••••6789", hasLogin2: false });
      expect(JSON.stringify(saved.body)).not.toContain("s3cret");
      const row = await prisma.programCredential.findUniqueOrThrow({ where: { accountId: id } });
      expect(row.passwordEnc).not.toContain("s3cret");
      expect(row.loginEnc).not.toContain("RAIL123456789");
      const list = await get("/loyalty/accounts").expect(200);
      const a = list.body.find((x: { id: string }) => x.id === id);
      expect(a).toMatchObject({ credentialStored: true, credentialMode: "SERVER_VAULT", loginMasked: "••••••••6789" });
      expect(JSON.stringify(list.body)).not.toContain("s3cret");
    });

    it("reveals only after the PointWise password, and audits every try", async () => {
      await post(`/loyalty/accounts/${id}/credential/reveal`, { password: "wrong-password" }).expect(403);
      const ok = await post(`/loyalty/accounts/${id}/credential/reveal`, { password: PASSWORD }).expect(200);
      expect(ok.body).toMatchObject({ login: "RAIL123456789", password: "s3cret-pass", login2: null });
      await post(`/loyalty/accounts/${id}/credential/reveal`, { password: PASSWORD }, other).expect(404);
      const audit = await get(`/loyalty/accounts/${id}/credential/audit`).expect(200);
      expect(audit.body.map((x: { action: string }) => x.action)).toEqual(["REVEAL", "REVEAL_DENIED", "SAVE"]);
    });

    it("locks reveal after 5 wrong passwords in 15 minutes", async () => {
      for (let i = 0; i < 4; i++) await post(`/loyalty/accounts/${id}/credential/reveal`, { password: "nope" }).expect(403);
      await post(`/loyalty/accounts/${id}/credential/reveal`, { password: PASSWORD }).expect(429);
      await prisma.credentialAudit.deleteMany({ where: { accountId: id, action: "REVEAL_DENIED" } });
    });

    it("hands the sign-in to the extension only with an auto-login token and Auto-login on", async () => {
      const plain = (await post("/loyalty/tokens", { name: "ext" }).expect(201)).body.token;
      const auto = (await post("/loyalty/tokens", { name: "ext-auto", autoLogin: true }).expect(201)).body;
      expect(auto.scopes).toEqual(["loyalty:ingest", "loyalty:autologin"]);
      const fetchCred = (t: string) => api(app).get(`${V}/loyalty/ingest/credential/${id}`).set("Authorization", `Bearer ${t}`);
      await fetchCred(plain).expect(401);
      await fetchCred(auto.token).expect(403);
      await patch(`/loyalty/accounts/${id}`, { autoLogin: true }).expect(200);
      const got = await fetchCred(auto.token).expect(200);
      expect(got.body).toMatchObject({ login: "RAIL123456789", password: "s3cret-pass", site: "testrail.example" });
      await patch(`/loyalty/accounts/${id}`, { archived: true }).expect(200);
      await fetchCred(auto.token).expect(403);
      await patch(`/loyalty/accounts/${id}`, { archived: false }).expect(200);
      const audit = await get(`/loyalty/accounts/${id}/credential/audit`).expect(200);
      expect(audit.body[0]).toMatchObject({ action: "AUTOLOGIN_USE", actor: "extension" });
      // another user's token cannot reach this account
      const strangerAuto = (await post("/loyalty/tokens", { name: "x", autoLogin: true }, other).expect(201)).body.token;
      await fetchCred(strangerAuto).expect(404);
    });

    it("removal deletes the sign-in and turns off Auto-login", async () => {
      await del(`/loyalty/accounts/${id}/credential`).expect(204);
      expect(await prisma.programCredential.count({ where: { accountId: id } })).toBe(0);
      const a = (await get("/loyalty/accounts").expect(200)).body.find((x: { id: string }) => x.id === id);
      expect(a).toMatchObject({ credentialStored: false, autoLogin: false, credentialMode: "EXTENSION" });
      await post(`/loyalty/accounts/${id}/credential/reveal`, { password: PASSWORD }).expect(404);
    });

    it("never stores a Chase or Capital One sign-in", async () => {
      const chase = (await post("/loyalty/accounts", { profileId: me, currencyCode: "CHASE_UR" }).expect(201)).body.id;
      await put(`/loyalty/accounts/${chase}/credential`, { login: "someone", password: "x" }).expect(400);
      expect((await get(`/loyalty/accounts/${chase}/credential`).expect(200)).body.blocked).toBe(true);
      await del(`/loyalty/accounts/${chase}`).expect(204);
    });

    it("is off when the server has no CREDENTIAL_ENC_KEY", async () => {
      const key = process.env.CREDENTIAL_ENC_KEY;
      delete process.env.CREDENTIAL_ENC_KEY;
      const r = await put(`/loyalty/accounts/${id}/credential`, { login: "a", password: "b" }).expect(400);
      expect(r.body.message).toMatch(/CREDENTIAL_ENC_KEY/);
      process.env.CREDENTIAL_ENC_KEY = key;
    });
  });

  it("archived and Don't update accounts leave the sync status", async () => {
    await patch(`/loyalty/accounts/${id}`, { dontUpdate: true }).expect(200);
    const s = await get("/sync-status").expect(200);
    expect(JSON.stringify(s.body)).not.toContain(id);
  });
});
