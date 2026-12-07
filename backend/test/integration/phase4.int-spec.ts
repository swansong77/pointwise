import { INestApplication } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import { LoyaltyJobsService } from "../../src/loyalty/loyalty.module";
import { buildTrackerWorkbook } from "../../src/loyalty/loyalty-workbook";
import { LoyaltyService } from "../../src/loyalty/loyalty.service";
import { api, bearer, createApp, register } from "./helpers";

/**
 * AwardWallet parity, Phase 4: the change log, the expiration rules engine, Background updating and Balance Watch,
 * and trips (manual, pasted e-mail, forwarded e-mail). Synthetic data only.
 */
const V = "/api/v1";
const prisma = new PrismaClient();
const DAY = 86_400_000;
const SECRET = process.env.INBOUND_EMAIL_SECRET as string;
let app: INestApplication;
let token: string;
let other: string;
let admin: string;
let userId: string;
let me: string;
let acct: string;
let address: string;
const RUN = Date.now().toString(36).toUpperCase();
const CODE = `P4_AIR_${RUN}`;
const get = (p: string, t = token) => api(app).get(`${V}${p}`).set(bearer(t));
const post = (p: string, b: object, t = token) => api(app).post(`${V}${p}`).set(bearer(t)).send(b);
const put = (p: string, b: object, t = token) => api(app).put(`${V}${p}`).set(bearer(t)).send(b);
const patch = (p: string, b: object, t = token) => api(app).patch(`${V}${p}`).set(bearer(t)).send(b);
const del = (p: string, t = token) => api(app).delete(`${V}${p}`).set(bearer(t));
const view = async () => (await get("/loyalty/accounts").expect(200)).body.find((a: { id: string }) => a.id === acct);

beforeAll(async () => {
  app = await createApp();
  const a = await register(app);
  token = a.token;
  userId = (await prisma.user.findFirstOrThrow({ where: { email: a.email } })).id;
  other = (await register(app)).token;
  const ad = await register(app);
  await prisma.user.update({ where: { email: ad.email }, data: { role: "ADMIN" } });
  admin = (await api(app).post(`${V}/auth/login`).send({ email: ad.email, password: "integration-pass-1" }).expect(200)).body.accessToken;
  me = (await prisma.profile.findFirstOrThrow({ where: { userId, isPrimary: true } })).id;
  await prisma.loyaltyProgram.upsert({ where: { code: CODE }, update: {}, create: { code: CODE, name: `Phase Four Air ${RUN}`, kind: "AIRLINE", centsPerPoint: 1.3, policyType: "ACTIVITY", policyMonths: 18, policySource: "general knowledge" } });
  acct = (await post("/loyalty/accounts", { profileId: me, programCode: CODE, balance: 10_000, lastActivityAt: new Date(Date.now() - 100 * DAY).toISOString() }).expect(201)).body.id;
  address = (await get("/capture/status").expect(200)).body.inbox.address;
});
afterAll(async () => {
  await prisma.loyaltyProgram.deleteMany({ where: { code: CODE } });
  await app.close();
  await prisma.$disconnect();
});

describe("TC-AWP4: change log", () => {
  it("lists balance events and what each source reported", async () => {
    await post(`/loyalty/accounts/${acct}/events`, { kind: "EARN", points: 500 }).expect(201);
    await patch(`/loyalty/accounts/${acct}`, { balance: 10_400 }).expect(200);
    const log = (await get(`/loyalty/accounts/${acct}/changes`).expect(200)).body;
    expect(log.events.map((e: { kind: string }) => e.kind)).toEqual(expect.arrayContaining(["EARN", "SNAPSHOT"]));
    expect(log.observations[0]).toMatchObject({ field: "balance", sourceType: "MANUAL" });
    await get(`/loyalty/accounts/${acct}/changes`, other).expect(404);
  });
});

describe("TC-AWP4: expiration rules engine", () => {
  it("an account's own rule overrides the program's, and Don't expire overrides both", async () => {
    let a = await view();
    expect(a.policy).toMatchObject({ type: "ACTIVITY", months: 18, origin: "PROGRAM", verified: false });
    a = (await patch(`/loyalty/accounts/${acct}`, { expiryPolicyType: "ACTIVITY", expiryPolicyMonths: 24 }).expect(200)).body;
    expect(a.policy).toMatchObject({ type: "ACTIVITY", months: 24, origin: "ACCOUNT", verified: true });
    expect(a.programPolicy).toMatchObject({ type: "ACTIVITY", months: 18 });
    await patch(`/loyalty/accounts/${acct}`, { expiryPolicyType: "FIXED", expiryPolicyMonths: null }).expect(200);
    await patch(`/loyalty/accounts/${acct}`, { expiryPolicyType: "NEVER" }).expect(200);
    expect((await view()).prediction.expiresAt).toBeNull();
    a = (await patch(`/loyalty/accounts/${acct}`, { expiryPolicyType: null }).expect(200)).body;
    expect(a.policy.origin).toBe("PROGRAM");
    a = (await patch(`/loyalty/accounts/${acct}`, { doNotExpire: true }).expect(200)).body;
    expect(a.policy.origin).toBe("DONT_EXPIRE");
    await patch(`/loyalty/accounts/${acct}`, { doNotExpire: false }).expect(200);
  });

  it("an administrator corrects a program's rule with its source; members cannot", async () => {
    await put(`/admin/loyalty/programs/${CODE}/policy`, { policyType: "ACTIVITY", months: 24, source: "program terms page" }).expect(403);
    await put(`/admin/loyalty/programs/${CODE}/policy`, { policyType: "FIXED", source: "program terms page" }, admin).expect(400);
    const r = (await put(`/admin/loyalty/programs/${CODE}/policy`, { policyType: "ACTIVITY", months: 24, source: "program terms page" }, admin).expect(200)).body;
    expect(r).toMatchObject({ policyMonths: 24, policyVerified: true, policySource: "program terms page" });
    expect((await view()).policy).toMatchObject({ months: 24, verified: true, origin: "PROGRAM" });
    await put(`/admin/loyalty/programs/NOPE_${RUN}/policy`, { policyType: "NEVER", source: "x x x" }, admin).expect(404);
  });
});

describe("TC-AWP4: Background updating and Balance Watch", () => {
  it("Background updating off: never due; a watch makes it due every 4 hours", async () => {
    await prisma.loyaltyAccount.update({ where: { id: acct }, data: { provenance: {}, balanceObservedAt: new Date(Date.now() - 400 * DAY), lastSuccessfulRefreshAt: new Date(Date.now() - 400 * DAY), refreshedAt: new Date(Date.now() - 400 * DAY) } });
    const row = async () => (await get("/loyalty/refresh-status").expect(200)).body.accounts.find((r: { accountId: string }) => r.accountId === acct);
    expect((await row()).due).toBe(true);
    await patch(`/loyalty/accounts/${acct}`, { backgroundUpdating: false }).expect(200);
    expect((await row()).due).toBe(false);
    await patch(`/loyalty/accounts/${acct}`, { balanceWatch: { source: "Test Bank Points", expectedPoints: 20_000 } }).expect(200);
    expect(await row()).toMatchObject({ due: true, watching: true });
    await patch(`/loyalty/accounts/${acct}`, { dontUpdate: true }).expect(200);
    expect(await row()).toBeUndefined();
    await patch(`/loyalty/accounts/${acct}`, { dontUpdate: false, backgroundUpdating: true }).expect(200);
  });

  it("the watch job notifies once the expected points land, then stops watching", async () => {
    const jobs = app.get(LoyaltyJobsService);
    const start = (await view()).balance;
    await patch(`/loyalty/accounts/${acct}`, { balanceWatch: { source: "Test Bank Points", expectedPoints: 20_000 } }).expect(200);
    expect((await prisma.loyaltyAccount.findUniqueOrThrow({ where: { id: acct } })).watchBaseline).toBe(start);
    await jobs.checkBalanceWatches(new Date());
    expect((await view()).balanceWatch).not.toBeNull();
    await post(`/loyalty/accounts/${acct}/events`, { kind: "TRANSFER_IN", points: 19_500 }).expect(201);
    expect(await jobs.checkBalanceWatches(new Date())).toBeGreaterThanOrEqual(1);
    expect((await view()).balanceWatch).toBeNull();
    const n = await prisma.notification.findFirstOrThrow({ where: { userId, type: "LOYALTY_WATCH" }, orderBy: { createdAt: "desc" } });
    expect(n.title).toContain("transfer arrived");
    expect(n.body).toContain("19,500 points arrived from Test Bank Points");
  });

  it("after 30 days without the points, it says so and stops", async () => {
    await patch(`/loyalty/accounts/${acct}`, { balanceWatch: { expectedPoints: 5_000 } }).expect(200);
    await prisma.loyaltyAccount.update({ where: { id: acct }, data: { watchStartedAt: new Date(Date.now() - 31 * DAY) } });
    await app.get(LoyaltyJobsService).checkBalanceWatches(new Date());
    expect((await view()).balanceWatch).toBeNull();
    const n = await prisma.notification.findFirstOrThrow({ where: { userId, type: "LOYALTY_WATCH" }, orderBy: { createdAt: "desc" } });
    expect(n.title).toContain("transfer not seen");
  });
});

describe("TC-AWP4: trips", () => {
  const flight = "Thanks for booking.\nConfirmation number: P4QX2B\nFlight UA 1234\nDeparture: Jan 14, 2027\nReturn: January 21, 2027\nSFO - EWR\nTotal paid: $86.40\n25,000 miles";
  it("adds a trip by hand, keeps the last 4 of the code only, lists upcoming and past", async () => {
    const t = (await post("/trips", { kind: "HOTEL", provider: "Harbor Inn", title: "Stay: Harbor Inn", startAt: new Date(Date.now() + 10 * DAY).toISOString(), endAt: new Date(Date.now() + 12 * DAY).toISOString(), confirmation: "ab 12 34 56", profileId: me }).expect(201)).body;
    expect(t).toMatchObject({ confirmationLast4: "3456", member: expect.any(String), state: "UPCOMING", source: "MANUAL" });
    expect(t.evidenceHash).toBeUndefined();
    await post("/trips", { kind: "CAR", provider: "Old Rentals", title: "Car", startAt: new Date(Date.now() - 40 * DAY).toISOString() }).expect(201);
    expect((await get("/trips").expect(200)).body.map((x: { title: string }) => x.title)).toContain("Stay: Harbor Inn");
    expect((await get("/trips?when=past").expect(200)).body.map((x: { title: string }) => x.title)).toEqual(["Car"]);
    const upd = (await patch(`/trips/${t.id}`, { notes: "late check-in" }).expect(200)).body;
    expect(upd.notes).toBe("late check-in");
    await patch(`/trips/${t.id}`, { notes: "x" }, other).expect(404);
    await del(`/trips/${t.id}`, other).expect(404);
    expect((await get("/trips?when=all", other).expect(200)).body).toEqual([]);
    await post("/trips", { kind: "CAR", provider: "x", title: "x", startAt: new Date().toISOString(), profileId: me }, other).expect(404);
    await del(`/trips/${t.id}`).expect(204);
    await del(`/trips/${t.id}`).expect(404);
  });

  it("imports a pasted confirmation once, and says when there is nothing to import", async () => {
    const r = (await post("/trips/import/email", { fromDomain: "email.united.com", subject: "Your trip confirmation", text: flight }).expect(200)).body;
    expect(r.saved).toBe(true);
    expect(r.trip).toMatchObject({ kind: "FLIGHT", origin: "SFO", destination: "EWR", confirmationLast4: "QX2B", pointsUsed: 25_000, cashCents: 8640, source: "EMAIL" });
    expect((await post("/trips/import/email", { fromDomain: "email.united.com", subject: "Your trip confirmation", text: flight }).expect(200)).body).toEqual({ saved: false, reason: "This booking is already in your trips." });
    expect((await post("/trips/import/email", { fromDomain: "news.example.com", subject: "Deals", text: "Save big on flights this week." }).expect(200)).body.saved).toBe(false);
  });

  it("a forwarded confirmation e-mail from a booking site lands in Trips, once; an unknown sender is still refused", async () => {
    const raw = Buffer.from(
      [
        "Authentication-Results: mx.pointwise.test; dkim=pass header.d=expedia.com; spf=pass",
        "From: Expedia <reservations@expedia.com>",
        "To: Me <me@example.test>",
        "Subject: Reservation confirmed",
        `Date: ${new Date().toUTCString()}`,
        `Message-ID: <p4trip-${RUN}@test.example>`,
        "MIME-Version: 1.0",
        "Content-Type: text/plain; charset=utf-8",
        "",
        "Hotel: Phase Four Suites\nCheck-in: 2027-03-02\nCheck-out: 2027-03-05\nReservation #: 88812345\nRoom total $612.00",
      ].join("\r\n"),
    );
    const deliver = () => api(app).post(`${V}/inbound/email`).set("x-inbound-secret", SECRET).set("x-envelope-to", address).set("content-type", "message/rfc822").send(raw).expect(202);
    expect((await deliver()).body.status).toBe("PROCESSED");
    expect((await deliver()).body.status).toBe("DUPLICATE");
    const trips = (await get("/trips?when=all").expect(200)).body.filter((t: { title: string }) => t.title === "Stay: Phase Four Suites");
    expect(trips).toHaveLength(1);
    expect(trips[0]).toMatchObject({ kind: "HOTEL", confirmationLast4: "2345", source: "EMAIL", provider: "Expedia" });
    const stranger = Buffer.from(raw.toString().replace(/expedia\.com/g, "unknown-travel.example").replace(`p4trip-${RUN}`, `p4trip2-${RUN}`));
    expect((await api(app).post(`${V}/inbound/email`).set("x-inbound-secret", SECRET).set("x-envelope-to", address).set("content-type", "message/rfc822").send(stranger).expect(202)).body.status).toBe("REJECTED");
  });
});

describe("TC-AWP5: the tracker workbook carries the settings, the expiry rule and trips", () => {
  it("exports them, and an import into another household brings them back", async () => {
    await patch(`/loyalty/accounts/${acct}`, { archived: true, backgroundUpdating: false, goalPoints: 90_000, expiryPolicyType: "ACTIVITY", expiryPolicyMonths: 30 }).expect(200);
    await post("/trips", { kind: "FLIGHT", provider: "United", title: "Flight SFO → EWR", startAt: "2030-01-14T00:00:00Z", endAt: "2030-01-21T00:00:00Z", confirmation: "WB5QX2B", pointsUsed: 25_000, profileId: me }).expect(201);
    const csv = (await get("/loyalty/export.csv?sheet=trips").expect(200)).text;
    expect(csv.split("\r\n")[0]).toBe("Owner,Kind,Provider,Trip,From,To,Origin,Destination,Confirmation (last 4),Points Used,Cash Paid,Notes");
    expect(csv).toContain("Flight SFO → EWR");
    expect(csv).not.toContain("WB5QX2B");
    const programs = (await get("/loyalty/export.csv?sheet=programs").expect(200)).text;
    expect(programs.split("\r\n")[0]).toContain("Archived,Don't Expire,Updating,Goal (points)");
    expect(programs).toContain("Expires after 30 months without activity");

    // the whole workbook, imported by someone else
    const data = await app.get(LoyaltyService).trackerData(userId);
    const b = await register(app);
    const job = (await api(app).post(`${V}/imports/loyalty`).set(bearer(b.token)).attach("file", await buildTrackerWorkbook(data), "tracker.xlsx").expect(201)).body;
    const mine = (data.trips ?? []).length;
    expect(mine).toBeGreaterThanOrEqual(1);
    expect(job.summary.trips).toMatchObject({ NEW: mine });
    const res = (await api(app).post(`${V}/imports/loyalty/${job.id}/commit`).set(bearer(b.token)).send({}).expect(201)).body;
    expect(res.tripsCreated).toBe(mine);
    const theirs = (await api(app).get(`${V}/loyalty/accounts`).set(bearer(b.token)).expect(200)).body.find((a: { programCode: string }) => a.programCode === CODE);
    expect(theirs).toMatchObject({ archived: true, backgroundUpdating: false, dontUpdate: false, goalPoints: 90_000, policy: { type: "ACTIVITY", months: 30, origin: "ACCOUNT" } });
    const trips = (await api(app).get(`${V}/trips?when=all`).set(bearer(b.token)).expect(200)).body;
    expect(trips).toHaveLength(mine);
    expect(trips).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "FLIGHT", title: "Flight SFO → EWR", confirmationLast4: "QX2B", pointsUsed: 25_000 })]));
    // a second import of the same trip is a duplicate
    const again = (await api(app).post(`${V}/imports/loyalty`).set(bearer(b.token)).attach("file", await buildTrackerWorkbook(data), "tracker.xlsx").expect(201)).body;
    expect(again.summary.trips).toMatchObject({ NEW: 0, DUPLICATE: mine });
    await patch(`/loyalty/accounts/${acct}`, { archived: false, backgroundUpdating: true, expiryPolicyType: null }).expect(200);
  });
});

describe("TC-AWP5: the extension learns which accounts offer Fill sign-in", () => {
  it("marks an account with Auto-login on and a stored sign-in", async () => {
    process.env.CREDENTIAL_ENC_KEY ??= "integration-credential-key-0123456789abcdef";
    const t = (await post("/loyalty/tokens", { name: "ext" }).expect(201)).body.token;
    const ctx = async () => (await api(app).get(`${V}/loyalty/ingest/context`).set("Authorization", `Bearer ${t}`).expect(200)).body.accounts.find((a: { accountId: string }) => a.accountId === acct);
    expect((await ctx()).autoLogin).toBe(false);
    await put(`/loyalty/accounts/${acct}/credential`, { login: "P5LOGIN1234", password: "pw" }).expect(200);
    await patch(`/loyalty/accounts/${acct}`, { autoLogin: true }).expect(200);
    expect((await ctx()).autoLogin).toBe(true);
    expect(JSON.stringify(await ctx())).not.toContain("P5LOGIN1234");
    await patch(`/loyalty/accounts/${acct}`, { dontUpdate: true }).expect(200);
    expect((await ctx()).autoLogin).toBe(false);
  });
});
