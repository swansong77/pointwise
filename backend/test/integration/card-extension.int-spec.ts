import { INestApplication } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import { randomBytes } from "crypto";
import { makePdf } from "../fixtures/make-pdf";
import { api, bearer, createApp, register } from "./helpers";
import { AMEX_BENEFITS, AMEX_BENEFITS_GLUED, AMEX_OFFERS } from "../unit/card-extension/fixtures/amex";
import { CHASE_DASHBOARD, CHASE_OFFERS_PAGE } from "../unit/card-extension/fixtures/chase";

/**
 * The Cards browser extension's endpoints (docs/cards-extension.md): a `cards:ingest` token, the household's cards per
 * member, statements the member fetched in their own bank tab (OFX, PDF, CSV) with preview, duplicates by file and by
 * period, member scoping and mismatch checks, benefit credits read from the issuer's tracker page, and offers by member
 * and bank. Synthetic data only: invented card numbers, names and merchants.
 */
const V = "/api/v1";
const prisma = new PrismaClient();
const DAY = 86_400_000;
let app: INestApplication;
let session: string;
let userId: string;
let ext: string;
let me: string; // "Alex", primary
let spouse: string; // "Sam"
let meGold: string; // Amex, ends 12345, Alex
let spouseGold: string; // Amex, ends 67890, Sam
let meContoso: string; // demo issuer, ends 4321, unassigned (= the primary member)
let dining: string; // Alex's Amex credit

const ofxDate = (offset: number) => new Date(Date.now() - offset * DAY).toISOString().slice(0, 10).replace(/-/g, "");
const ofx = (acct: string, rows: Array<[number, string, string, string]>, start = 30, end = 1) =>
  Buffer.from(
    [
      "OFXHEADER:100",
      "DATA:OFXSGML",
      "VERSION:102",
      "",
      "<OFX><CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS><CURDEF>USD",
      `<CCACCTFROM><ACCTID>${acct}</CCACCTFROM>`,
      `<BANKTRANLIST><DTSTART>${ofxDate(start)}<DTEND>${ofxDate(end)}`,
      ...rows.map(([off, amt, name, fitid]) => `<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>${ofxDate(off)}120000<TRNAMT>${amt}<FITID>${fitid}<NAME>${name}</STMTTRN>`),
      "</BANKTRANLIST></CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>",
    ].join("\n"),
  );
const ALEX_OFX = ofx("371400000012345", [
  [3, "-42.10", "FIXTURE BISTRO", "F1"],
  [5, "-18.00", "FIXTURE BOOKS", "F2"],
  [6, "25.00", "FIXTURE BISTRO CREDIT", "F3"],
]);

const send = (path: string, file: [Buffer, string], fields: Record<string, string>, t = ext) => {
  let r = api(app).post(`${V}/card-extension/${path}`).set(bearer(t));
  for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
  return r.attach("file", file[0], file[1]);
};
const credits = (body: object, t = ext) => api(app).post(`${V}/card-extension/benefits/snapshot`).set(bearer(t)).send(body);

beforeAll(async () => {
  app = await createApp();
  const a = await register(app);
  session = a.token;
  userId = a.userId;
  const primary = await prisma.profile.findFirstOrThrow({ where: { userId, isPrimary: true } });
  me = (await prisma.profile.update({ where: { id: primary.id }, data: { nickname: "Alex" } })).id;
  spouse = (await prisma.profile.create({ data: { userId, nickname: "Sam", relationship: "SPOUSE" } })).id;
  const amex = await prisma.issuer.upsert({ where: { name: "American Express" }, update: {}, create: { name: "American Express", aliases: ["Amex"], kind: "CARD_COMPANY", website: "https://www.americanexpress.com" } });
  const currency = await prisma.rewardCurrency.findFirstOrThrow();
  const product = await prisma.creditCard.create({ data: { slug: `fixture-amex-${randomBytes(4).toString("hex")}`, name: "Fixture Amex Gold", issuerId: amex.id, network: "AMEX", currencyId: currency.id, ownerId: userId, isActive: false } });
  const wallet = await prisma.wallet.upsert({ where: { userId }, update: {}, create: { userId } });
  const contoso = await prisma.creditCard.findUniqueOrThrow({ where: { slug: "contoso-gold" } });
  const approvedAt = new Date(Date.now() - 400 * DAY);
  meGold = (await prisma.walletCard.create({ data: { walletId: wallet.id, cardId: product.id, profileId: me, lastFour: "12345", approvedAt } })).id;
  spouseGold = (await prisma.walletCard.create({ data: { walletId: wallet.id, cardId: product.id, profileId: spouse, lastFour: "67890", nickname: "Sam's Gold", approvedAt } })).id;
  meContoso = (await prisma.walletCard.create({ data: { walletId: wallet.id, cardId: contoso.id, lastFour: "4321", approvedAt } })).id;
  dining = (await prisma.userBenefit.create({ data: { walletCardId: meGold, name: "Dining Credit", kind: "CREDIT", period: "ANNUAL", basis: "CALENDAR", amountPerPeriodCents: 120_00 } })).id;
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

describe("TC-CEX-TOKEN: the Cards token", () => {
  it("a new extension token carries offers:ingest and cards:ingest; other tokens and no token are refused", async () => {
    const t = (await api(app).post(`${V}/offer-automation/tokens`).set(bearer(session)).expect(201)).body;
    expect(t.scopes).toEqual(["offers:ingest", "cards:ingest"]);
    ext = t.token;
    expect((await api(app).get(`${V}/card-extension/context`)).status).toBe(401);
    const loyalty = (await api(app).post(`${V}/loyalty/tokens`).set(bearer(session)).send({ name: "loyalty" }).expect(201)).body.token;
    expect((await api(app).get(`${V}/card-extension/context`).set(bearer(loyalty))).status).toBe(401);
    expect((await api(app).get(`${V}/card-extension/context`).set(bearer(session))).status).toBe(401);
  });
});

describe("TC-CEX-CTX: household context", () => {
  it("lists members and every open card with its member, catalog issuer and last digits only", async () => {
    const b = (await api(app).get(`${V}/card-extension/context`).set(bearer(ext)).expect(200)).body;
    expect(b.members.map((m: { name: string; role: string }) => [m.name, m.role])).toEqual([
      ["Alex", "Me"],
      ["Sam", "Spouse"],
    ]);
    const card = (id: string) => b.cards.find((c: { walletCardId: string }) => c.walletCardId === id);
    expect(card(meGold)).toMatchObject({ memberId: me, issuerCode: "AMEX", lastFour: "12345", lastStatement: null, credits: [{ benefitId: dining, name: "Dining Credit", usedCents: 0, amountCents: 120_00 }] });
    expect(card(spouseGold)).toMatchObject({ memberId: spouse, issuerCode: "AMEX", lastFour: "67890", name: "Sam's Gold" });
    // an unassigned card is the primary member's
    expect(card(meContoso)).toMatchObject({ memberId: me, issuerCode: null, lastFour: "4321" });
    for (const c of b.cards) expect(String(c.lastFour ?? "").length).toBeLessThanOrEqual(5);
  });
});

describe("TC-CEX-STMT: statements", () => {
  it("an OFX preview finds the member's card by ACCTID's last digits and saves nothing", async () => {
    const r = (await send("statements/preview", [ALEX_OFX, "activity.qfx"], { householdMemberId: me, issuerCode: "AMEX" }).expect(200)).body;
    expect(r).toMatchObject({ status: "READY", matchedBy: "digits", format: "ofx", card: { walletCardId: meGold, lastFour: "12345" }, totals: { rows: 3, new: 3 }, credits: { count: 1, cents: 25_00 }, duplicate: null, memberMismatch: null });
    expect(r.period.start).toBeTruthy();
    expect(JSON.stringify(r)).not.toContain("371400000012345");
    expect(await prisma.statementImport.count({ where: { walletCardId: meGold } })).toBe(0);
  });

  it("imports it (channel EXT); the same file again is a duplicate and nothing is stored twice", async () => {
    const r = (await send("statements", [ALEX_OFX, "activity.qfx"], { householdMemberId: me, issuerCode: "AMEX" }).expect(200)).body;
    expect(r).toMatchObject({ imported: true, status: "IMPORTED", rows: 3, card: { walletCardId: meGold } });
    const rows = await prisma.statementImport.findMany({ where: { walletCardId: meGold } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ channel: "EXT", format: "ofx" });
    const again = (await send("statements/preview", [ALEX_OFX, "activity.qfx"], { householdMemberId: me, issuerCode: "AMEX" }).expect(200)).body;
    expect(again).toMatchObject({ status: "DUPLICATE", duplicate: { by: "FILE" } });
    const twice = (await send("statements", [ALEX_OFX, "activity.qfx"], { householdMemberId: me, issuerCode: "AMEX" }).expect(200)).body;
    expect(twice).toMatchObject({ imported: false, status: "DUPLICATE" });
    expect(await prisma.statementImport.count({ where: { walletCardId: meGold } })).toBe(1);
    expect(await prisma.transaction.count({ where: { walletCardId: meGold } })).toBe(3);
    const ctx = (await api(app).get(`${V}/card-extension/context`).set(bearer(ext)).expect(200)).body;
    expect(ctx.cards.find((c: { walletCardId: string }) => c.walletCardId === meGold).lastStatement).toMatchObject({ channel: "EXT" });
  });

  it("a re-downloaded statement for the same dates (different bytes) waits for Import anyway", async () => {
    const redownload = ofx("371400000012345", [
      [3, "-42.10", "FIXTURE BISTRO", "F1"],
      [5, "-18.00", "FIXTURE BOOKS", "F2"],
      [6, "25.00", "FIXTURE BISTRO CREDIT", "F3"],
      [7, "-9.99", "FIXTURE STREAMING", "F4"],
    ]);
    expect((await send("statements/preview", [redownload, "activity (1).qfx"], { householdMemberId: me, issuerCode: "AMEX" }).expect(200)).body).toMatchObject({ status: "DUPLICATE", duplicate: { by: "PERIOD" } });
    expect((await send("statements", [redownload, "activity (1).qfx"], { householdMemberId: me, issuerCode: "AMEX" }).expect(200)).body).toMatchObject({ imported: false, status: "DUPLICATE" });
    const forced = (await send("statements", [redownload, "activity (1).qfx"], { householdMemberId: me, issuerCode: "AMEX", force: "true" }).expect(200)).body;
    // the rows already there are not counted twice (FITID)
    expect(forced).toMatchObject({ imported: true, rows: 1, duplicates: 3 });
  });

  it("another member's statement: never matched to their card for this member, and flagged", async () => {
    const sams = ofx("371400000067890", [[4, "-60.00", "FIXTURE GROCER", "S1"]]);
    const r = (await send("statements/preview", [sams, "sam.ofx"], { householdMemberId: me, issuerCode: "AMEX" }).expect(200)).body;
    expect(r.status).toBe("NEEDS_CARD");
    expect(r.candidates.map((c: { walletCardId: string }) => c.walletCardId)).toEqual([meGold]);
    expect(r.memberMismatch).toMatchObject({ memberId: spouse, memberName: "Sam", by: "DIGITS" });
    const refused = await send("statements", [sams, "sam.ofx"], { householdMemberId: me, walletCardId: spouseGold });
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/another household member/);
    expect((await send("statements", [sams, "sam.ofx"], { householdMemberId: me, walletCardId: meGold }).expect(200)).body).toMatchObject({ imported: false, status: "MEMBER_MISMATCH" });
    // for Sam it is a clean match
    expect((await send("statements/preview", [sams, "sam.ofx"], { householdMemberId: spouse, issuerCode: "AMEX" }).expect(200)).body).toMatchObject({ status: "READY", card: { walletCardId: spouseGold } });
  });

  it("a PDF is matched by the digits it prints; a PDF that names only the other member waits for confirmation", async () => {
    const today = new Date();
    const us = (d: Date) => `${String(d.getUTCMonth() + 1).padStart(2, "0")}/${String(d.getUTCDate()).padStart(2, "0")}/${d.getUTCFullYear()}`;
    const day = (n: number) => us(new Date(today.getTime() - n * DAY)).slice(0, 5);
    const closing = us(today).slice(0, 6) + us(today).slice(8);
    const pdf = (holder: string, digits = true) => makePdf([[holder, "Fixture Contoso Gold", ...(digits ? ["Account Number: XXXX XXXX XXXX 4321"] : []), `Opening/Closing Date ${closing} - ${closing}`, "PURCHASE", `${day(2)} FIXTURE COFFEE 6.50`, `${day(3)} FIXTURE HARDWARE 41.20`]]);
    expect((await send("statements/preview", [pdf("ALEX FIXTURE"), "statement.pdf"], { householdMemberId: me }).expect(200)).body).toMatchObject({ status: "READY", matchedBy: "digits", card: { walletCardId: meContoso, lastFour: "4321" }, memberMismatch: null });
    // the card's digits are the member's own: an authorised user's name on it is not a mismatch
    expect((await send("statements/preview", [pdf("SAM FIXTURE"), "statement.pdf"], { householdMemberId: me }).expect(200)).body).toMatchObject({ status: "READY", memberMismatch: null });
    // no digits, and only the other member's name: wait for the member
    const sams = (await send("statements/preview", [pdf("SAM FIXTURE", false), "statement.pdf"], { householdMemberId: me, walletCardId: meContoso }).expect(200)).body;
    expect(sams).toMatchObject({ status: "MEMBER_MISMATCH", matchedBy: "choice", memberMismatch: { memberId: spouse, by: "NAME" } });
    expect((await send("statements", [pdf("SAM FIXTURE", false), "statement.pdf"], { householdMemberId: me, walletCardId: meContoso }).expect(200)).body).toMatchObject({ imported: false, status: "MEMBER_MISMATCH" });
    expect((await send("statements", [pdf("SAM FIXTURE", false), "statement.pdf"], { householdMemberId: me, walletCardId: meContoso, confirmMember: "true" }).expect(200)).body).toMatchObject({ imported: true, card: { walletCardId: meContoso } });
  });

  it("a CSV without digits is the member's only card at the bank of the tab", async () => {
    const d = new Date(Date.now() - 2 * DAY);
    const csv = Buffer.from(`Date,Description,Amount\n${String(d.getUTCMonth() + 1).padStart(2, "0")}/${String(d.getUTCDate()).padStart(2, "0")}/${d.getUTCFullYear()},FIXTURE DELI,12.40\n`);
    expect((await send("statements/preview", [csv, "activity.csv"], { householdMemberId: spouse, issuerCode: "AMEX" }).expect(200)).body).toMatchObject({ status: "READY", matchedBy: "issuer", card: { walletCardId: spouseGold } });
    // without the bank, the card is not guessed
    expect((await send("statements/preview", [csv, "activity.csv"], { householdMemberId: spouse }).expect(200)).body).toMatchObject({ status: "NEEDS_CARD" });
  });

  it("refuses a member of another household and a file that is not a statement", async () => {
    const stranger = await register(app);
    const p = await prisma.profile.findFirstOrThrow({ where: { userId: stranger.userId } });
    expect((await send("statements/preview", [ALEX_OFX, "a.ofx"], { householdMemberId: p.id })).status).toBe(400);
    expect((await send("statements/preview", [Buffer.from("hello"), "notes.docx"], { householdMemberId: me, walletCardId: meGold })).status).toBe(400);
  });
});

describe("TC-CEX-CRED: benefit credits from the issuer's tracker page", () => {
  const page = (used: number) => `Card benefits\nDining Credit\n$${used}.00 of $120.00 used\nSomething Else Credit\n$5 of $10 used`;

  it("a preview matches the credits to the card's benefits and saves nothing", async () => {
    const r = (await credits({ householdMemberId: me, issuerCode: "AMEX", text: page(50), preview: true }).expect(200)).body;
    expect(r).toMatchObject({ status: "PREVIEW", card: { walletCardId: meGold }, matched: 1 });
    expect(r.items.find((i: { name: string }) => i.name === "Dining Credit")).toMatchObject({ usedCents: 50_00, addCents: 50_00, benefit: { id: dining } });
    expect(r.items.find((i: { name: string }) => i.name !== "Dining Credit").benefit).toBeNull();
    expect(await prisma.benefitUsage.count({ where: { userBenefitId: dining } })).toBe(0);
  });

  it("saving records only the difference (source EXTENSION) and never double counts", async () => {
    expect((await credits({ householdMemberId: me, issuerCode: "AMEX", text: page(50), pageHash: "p1" }).expect(200)).body).toMatchObject({ status: "SAVED", updated: 1 });
    expect((await credits({ householdMemberId: me, issuerCode: "AMEX", text: page(50), pageHash: "p1" }).expect(200)).body).toMatchObject({ status: "SAVED", updated: 0 });
    expect((await credits({ householdMemberId: me, issuerCode: "AMEX", text: page(80) }).expect(200)).body).toMatchObject({ updated: 1 });
    const usages = await prisma.benefitUsage.findMany({ where: { userBenefitId: dining }, orderBy: { createdAt: "asc" } });
    expect(usages.map((u) => [u.amountCents, u.source, u.verification])).toEqual([
      [50_00, "EXTENSION", "VERIFIED"],
      [30_00, "EXTENSION", "VERIFIED"],
    ]);
    // a lower amount on the page never removes usage
    expect((await credits({ householdMemberId: me, issuerCode: "AMEX", text: page(10) }).expect(200)).body).toMatchObject({ updated: 0 });
  });

  it("refuses another member's card and asks for the card when the member has several at the bank", async () => {
    expect((await credits({ householdMemberId: spouse, walletCardId: meGold, text: page(1) })).status).toBe(400);
    const second = await prisma.walletCard.create({ data: { walletId: (await prisma.wallet.findUniqueOrThrow({ where: { userId } })).id, cardId: (await prisma.walletCard.findUniqueOrThrow({ where: { id: meGold } })).cardId, profileId: me, lastFour: "11111" } });
    expect((await credits({ householdMemberId: me, issuerCode: "AMEX", text: page(1) }).expect(200)).body).toMatchObject({ status: "NEEDS_CARD", candidates: expect.arrayContaining([expect.objectContaining({ walletCardId: second.id })]) });
    // the card number on the page decides
    expect((await credits({ householdMemberId: me, issuerCode: "AMEX", text: `Card ending in 12345\n${page(80)}`, preview: true }).expect(200)).body).toMatchObject({ status: "PREVIEW", card: { walletCardId: meGold } });
    await prisma.walletCard.delete({ where: { id: second.id } });
  });
});

describe("TC-CEX-OFF: offers by member and bank", () => {
  const PAGE = () => {
    const d = new Date(Date.now() + 20 * DAY);
    const us = `${String(d.getUTCMonth() + 1).padStart(2, "0")}/${String(d.getUTCDate()).padStart(2, "0")}/${d.getUTCFullYear()}`;
    return `Fixture Hotel: Spend $500, get $100 back, expires ${us}\nFixture Eats - 10% back up to $20 - ends ${us}`;
  };
  it("each member gets their own extension account for the bank, covering only their cards", async () => {
    const sam = (await api(app).post(`${V}/offer-automation/extension/snapshot`).set(bearer(ext)).send({ issuer: "American Express", householdMemberId: spouse, text: PAGE() }).expect(201)).body;
    expect(sam).toMatchObject({ accepted: true, accountId: expect.any(String) });
    const alex = (await api(app).post(`${V}/offer-automation/extension/snapshot`).set(bearer(ext)).send({ issuer: "Amex", householdMemberId: me, text: PAGE() }).expect(201)).body;
    expect(alex.accountId).not.toBe(sam.accountId);
    const acc = await prisma.offerAccount.findUniqueOrThrow({ where: { id: sam.accountId }, include: { cards: true } });
    expect(acc).toMatchObject({ profileId: spouse, connectorKind: "EXTENSION" });
    expect(acc.cards.map((c) => c.walletCardId)).toEqual([spouseGold]);
    // the same member again reuses the account
    expect((await api(app).post(`${V}/offer-automation/extension/snapshot`).set(bearer(ext)).send({ issuer: "American Express", householdMemberId: spouse, text: PAGE() }).expect(201)).body.accountId).toBe(sam.accountId);
    const ctx = (await api(app).get(`${V}/card-extension/context`).set(bearer(ext)).expect(200)).body;
    expect(ctx.cards.find((c: { walletCardId: string }) => c.walletCardId === spouseGold).offerAccountId).toBe(sam.accountId);
  });
});

describe("TC-CEX-AMEX: real Amex page layouts (Credit Earned, Completed Benefits, Added to Card, Recommended Offers)", () => {
  let plat: string; // Alex's Platinum, ends 31009 (the fixture's ••••31009)
  let other: string; // Alex's second Amex, so the card must come from the page's digits
  const b: Record<string, string> = {};
  beforeAll(async () => {
    const amex = await prisma.issuer.findUniqueOrThrow({ where: { name: "American Express" } });
    const currency = await prisma.rewardCurrency.findFirstOrThrow();
    const product = await prisma.creditCard.create({ data: { slug: `fixture-plat-${randomBytes(4).toString("hex")}`, name: "Fixture Amex Platinum", issuerId: amex.id, network: "AMEX", currencyId: currency.id, ownerId: userId, isActive: false } });
    const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId } });
    const approvedAt = new Date(Date.now() - 400 * DAY);
    plat = (await prisma.walletCard.create({ data: { walletId: wallet.id, cardId: product.id, profileId: me, lastFour: "31009", approvedAt } })).id;
    other = (await prisma.walletCard.create({ data: { walletId: wallet.id, cardId: product.id, profileId: me, lastFour: "22222", approvedAt } })).id;
    // the Platinum's credits as the PointWise catalog names them (not as the Amex page does)
    for (const [name, kind, period, cents] of [
      ["Airline incidental fee credit", "CREDIT", "ANNUAL", 200_00],
      ["CLEAR+ credit", "CREDIT", "ANNUAL", 219_00],
      ["Digital entertainment credit", "CREDIT", "MONTHLY", 25_00],
      ["Hotel credit (Fine Hotels + Resorts / Hotel Collection)", "CREDIT", "SEMIANNUAL", 300_00],
      ["Oura Ring credit", "CREDIT", "ANNUAL", 200_00],
      ["Resy credit", "CREDIT", "QUARTERLY", 100_00],
      ["Uber Cash", "CREDIT", "MONTHLY", 16_67],
      ["Uber One credit", "CREDIT", "ANNUAL", 120_00],
      ["Walmart+ membership credit", "MEMBERSHIP", "MONTHLY", 12_92],
      ["lululemon credit", "CREDIT", "QUARTERLY", 75_00],
    ] as const)
      b[name] = (await prisma.userBenefit.create({ data: { walletCardId: plat, name, kind, period, basis: "CALENDAR", amountPerPeriodCents: cents } })).id;
    // Hertz status is already tracked for Alex; Marriott is not
    await prisma.eliteStatus.create({ data: { userId, profileId: me, programName: "Hertz Gold Plus Rewards", level: "Five Star", kind: "RENTAL_CAR" } });
  });
  afterAll(async () => {
    await prisma.offerAccountCard.deleteMany({ where: { walletCardId: { in: [plat, other] } } });
  });

  it("glued page text: every credit is one item, matched to the PointWise benefit by name and value, with what saving would do", async () => {
    const r = (await credits({ householdMemberId: me, issuerCode: "AMEX", text: AMEX_BENEFITS_GLUED, preview: true, pagePath: "/card-benefits/view-all" }).expect(200)).body;
    expect(r).toMatchObject({ status: "PREVIEW", card: { walletCardId: plat }, matched: 9 });
    const item = (n: string) => r.items.find((i: { name: string }) => i.name === n);
    expect(r.items.map((i: { name: string }) => i.name).join("|")).not.toMatch(/(^|\|)(Earned|spent|Dec|Oct|Jul)/);
    expect(item("Digital Entertainment Credit")).toMatchObject({ action: "UP_TO_DATE", benefit: { id: b["Digital entertainment credit"] }, usedCents: 0, periodLabel: "Dec", yearUsedCents: 250_00 });
    expect(item("Resy Credit")).toMatchObject({ action: "UP_TO_DATE", benefit: { id: b["Resy credit"] }, usedCents: 0 });
    expect(item("lululemon Credit")).toMatchObject({ action: "UP_TO_DATE", benefit: { id: b["lululemon credit"] } });
    expect(item("Walmart+ Monthly Membership Credit")).toMatchObject({ action: "UP_TO_DATE", benefit: { id: b["Walmart+ membership credit"] } });
    expect(item("CLEAR+ Credit")).toMatchObject({ action: "UP_TO_DATE", benefit: { id: b["CLEAR+ credit"] } });
    expect(item("Uber One Credit")).toMatchObject({ action: "UPDATE", benefit: { id: b["Uber One credit"] }, addCents: 95_00 });
    expect(item("Airline Fee credit")).toMatchObject({ action: "UPDATE", benefit: { id: b["Airline incidental fee credit"] }, addCents: 200_00 });
    expect(item("Lodging Credit")).toMatchObject({ action: "UPDATE", benefit: { id: b["Hotel credit (Fine Hotels + Resorts / Hotel Collection)"] }, addCents: 300_00 });
    expect(item("Oura Ring Credit")).toMatchObject({ action: "UPDATE", benefit: { id: b["Oura Ring credit"] }, addCents: 200_00 });
    expect(item("Marriott Bonvoy Gold Elite Status")).toMatchObject({ action: "SAVE_STATUS", target: "Loyalty · Status" });
    expect(item("Hertz Gold+ President’s Circle Status")).toMatchObject({ action: "UP_TO_DATE" });
    expect(item("Unlimited Delta Sky Club Access")).toMatchObject({ action: "SAVE_VISITS", visitsLeft: 10 });
    expect(item("Centurion Lounge Complimentary Guest Access")).toMatchObject({ action: "SAVE_SPEND" });
    expect(r.items.some((i: { action: string }) => i.action === "CREATE")).toBe(false);
    expect(JSON.stringify(r)).not.toMatch(/123,456/);
  });

  it("saves every credit with something new, the status, the visits and the spend progress, with counts; skipped items stay out; a second save changes nothing", async () => {
    const preview = (await credits({ householdMemberId: me, issuerCode: "AMEX", text: AMEX_BENEFITS_GLUED, preview: true }).expect(200)).body;
    const oura = preview.items.find((i: { name: string }) => i.name === "Oura Ring Credit").key;
    const saved = (await credits({ householdMemberId: me, issuerCode: "AMEX", text: AMEX_BENEFITS_GLUED, skip: [oura] }).expect(200)).body;
    expect(saved).toMatchObject({ status: "SAVED", created: 0, updated: 3, upToDate: 6, statuses: 1, memberships: 1, trackers: 1, skipped: 1 });
    const usage = await prisma.benefitUsage.findMany({ where: { userBenefitId: { in: Object.values(b) } }, select: { userBenefitId: true, amountCents: true, source: true } });
    expect(usage.map((u) => [u.userBenefitId, u.amountCents, u.source]).sort()).toEqual(
      [
        [b["Airline incidental fee credit"], 200_00, "EXTENSION"],
        [b["Uber One credit"], 95_00, "EXTENSION"],
        [b["Hotel credit (Fine Hotels + Resorts / Hotel Collection)"], 300_00, "EXTENSION"],
      ].sort(),
    );
    expect(await prisma.eliteStatus.findMany({ where: { userId, profileId: me }, select: { programName: true, level: true, kind: true, source: true }, orderBy: { programName: "asc" } })).toEqual([
      { programName: "Hertz Gold Plus Rewards", level: "Five Star", kind: "RENTAL_CAR", source: "MANUAL" },
      { programName: expect.stringMatching(/Marriott/), level: "Gold Elite", kind: "HOTEL", source: "EXTENSION" },
    ]);
    const club = await prisma.membership.findFirstOrThrow({ where: { userId, profileId: me, kind: "AIRLINE_CLUB" } });
    expect(club).toMatchObject({ name: "Unlimited Delta Sky Club Access", linkedWalletCardId: plat, source: "EXTENSION", expiresAt: new Date("2027-01-31T00:00:00Z") });
    expect(club.notes).toMatch(/10 of 10 visits left/);
    const tracker = await prisma.userBenefit.findFirstOrThrow({ where: { walletCardId: plat, name: "Centurion Lounge Complimentary Guest Access" } });
    expect(tracker).toMatchObject({ kind: "ACCESS", amountPerPeriodCents: 0 });
    expect(tracker.notes).toMatch(/\$3,150 of \$75,000 spent/);

    const again = (await credits({ householdMemberId: me, issuerCode: "AMEX", text: AMEX_BENEFITS_GLUED }).expect(200)).body;
    expect(again).toMatchObject({ created: 0, updated: 1, statuses: 0, memberships: 0, trackers: 0 }); // only Oura, skipped before
    const third = (await credits({ householdMemberId: me, issuerCode: "AMEX", text: AMEX_BENEFITS_GLUED }).expect(200)).body;
    expect(third).toMatchObject({ created: 0, updated: 0, statuses: 0, memberships: 0, trackers: 0, upToDate: 13 });
  });

  it("a credit PointWise does not have is added to the card from the page's amount and period", async () => {
    const page = "Credit Earned (1)\n$100 Fixture Streaming Perk Credit\nEarned this Year: $30\n$10 Earned Dec\n$0 To Go\nGet up to $10 back each month on eligible purchases.";
    const p = (await credits({ householdMemberId: me, issuerCode: "AMEX", walletCardId: plat, text: page, preview: true }).expect(200)).body;
    expect(p.items[0]).toMatchObject({ action: "CREATE", target: "Card benefit", usedCents: 10_00, totalCents: 10_00 });
    expect((await credits({ householdMemberId: me, issuerCode: "AMEX", walletCardId: plat, text: page }).expect(200)).body).toMatchObject({ created: 1 });
    const made = await prisma.userBenefit.findFirstOrThrow({ where: { walletCardId: plat, name: "Fixture Streaming Perk Credit" }, include: { usages: true } });
    expect(made).toMatchObject({ kind: "CREDIT", period: "MONTHLY", amountPerPeriodCents: 10_00 });
    expect(made.usages.map((u) => u.amountCents)).toEqual([10_00]);
    expect((await credits({ householdMemberId: me, issuerCode: "AMEX", walletCardId: plat, text: page }).expect(200)).body).toMatchObject({ created: 0, updated: 0, upToDate: 1 });
  });

  it("the offers page gives 4 offers on the card and 5 to add, on the Platinum, with no product banners", async () => {
    // the captured page is from 2026: its offers end next year here, so the test does not expire with them
    const offersPage = AMEX_OFFERS.replace(/(Expires \d{1,2}\/\d{1,2}\/)\d{2}/g, `$1${String(new Date().getUTCFullYear() + 1).slice(2)}`);
    const r = (await api(app).post(`${V}/offer-automation/extension/snapshot`).set(bearer(ext)).send({ issuer: "American Express", householdMemberId: me, text: offersPage }).expect(201)).body;
    expect(r).toMatchObject({ accepted: true, found: 9, enrolled: 4, cardMatched: true });
    expect(r.crossSells).toBeGreaterThanOrEqual(5);
    const offers = await prisma.offerSnapshotItem.findMany({ where: { accountId: r.accountId, merchantText: { in: ["Ooma - Internet Phone Service", "Nordstrom", "Teleflora"] } }, select: { merchantText: true, cardKey: true, status: true, valueCents: true } });
    expect(offers).toHaveLength(3);
    expect(offers.every((o) => o.cardKey === plat)).toBe(true);
    expect(await prisma.offerSnapshotItem.count({ where: { accountId: r.accountId, merchantText: { contains: "Checking" } } })).toBe(0);
  });

  it("explains an empty capture instead of a dead end", async () => {
    const wrong = (await credits({ householdMemberId: me, issuerCode: "AMEX", walletCardId: plat, text: AMEX_OFFERS, pagePath: "/offers/eligible" }).expect(200)).body;
    expect(wrong).toMatchObject({ status: "CHECKLIST", diagnostics: { offersPage: true } });
    expect(wrong.reason).toMatch(/offers page/);
    const none = (await api(app).post(`${V}/offer-automation/extension/snapshot`).set(bearer(ext)).send({ issuer: "American Express", householdMemberId: me, text: AMEX_BENEFITS, pagePath: "/card-benefits/view-all" }).expect(201)).body;
    expect(none).toMatchObject({ accepted: false, diagnostics: { creditsPage: true } });
    expect(none.reason).toMatch(/benefits or credits page/);
  });
});

describe("TC-CEX-CHASE: a bank without a credit tracker page", () => {
  let reserve: string; // Alex's Chase card ending 4321 (as the fixture shows it)
  let freedom: string; // Alex's Chase card ending 5678
  let samChase: string; // Sam's Chase card
  let travel: string;
  let dashpass: string;
  const manual = (body: object) => api(app).post(`${V}/card-extension/benefits/manual`).set(bearer(ext)).send(body);
  beforeAll(async () => {
    const chase = await prisma.issuer.upsert({ where: { name: "Chase" }, update: {}, create: { name: "Chase", aliases: ["Chase Bank", "JPMorgan Chase"], kind: "BANK", enforcesFive24: true } });
    const currency = await prisma.rewardCurrency.findFirstOrThrow();
    const mk = async (name: string) => (await prisma.creditCard.create({ data: { slug: `fixture-chase-${randomBytes(4).toString("hex")}`, name, issuerId: chase.id, network: "VISA", currencyId: currency.id, ownerId: userId, isActive: false } })).id;
    const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId } });
    const approvedAt = new Date(Date.now() - 400 * DAY);
    reserve = (await prisma.walletCard.create({ data: { walletId: wallet.id, cardId: await mk("Fixture Sapphire Reserve"), profileId: me, lastFour: "4321", approvedAt } })).id;
    freedom = (await prisma.walletCard.create({ data: { walletId: wallet.id, cardId: await mk("Fixture Freedom Unlimited"), profileId: me, lastFour: "5678", approvedAt } })).id;
    samChase = (await prisma.walletCard.create({ data: { walletId: wallet.id, cardId: await mk("Fixture Sapphire Preferred"), profileId: spouse, lastFour: "2468", approvedAt } })).id;
    travel = (await prisma.userBenefit.create({ data: { walletCardId: reserve, name: "Travel credit", kind: "CREDIT", period: "ANNUAL", basis: "CALENDAR", amountPerPeriodCents: 300_00 } })).id;
    dashpass = (await prisma.userBenefit.create({ data: { walletCardId: reserve, name: "DoorDash DashPass credit", kind: "CREDIT", period: "MONTHLY", basis: "CALENDAR", amountPerPeriodCents: 10_00 } })).id;
  });

  it("the dashboard is not called the wrong page: with two cards on it, the member chooses the card", async () => {
    const r = (await credits({ householdMemberId: me, issuerCode: "CHASE", text: CHASE_DASHBOARD }).expect(200)).body;
    expect(r.status).toBe("NEEDS_CARD");
    expect(r.candidates.map((c: { walletCardId: string }) => c.walletCardId).sort()).toEqual([freedom, reserve].sort());
    expect(JSON.stringify(r)).not.toMatch(/offers page/);
  });

  it("for the chosen card: a checklist of its credits, with the statement credits seen on the page filled in", async () => {
    const r = (await credits({ householdMemberId: me, issuerCode: "CHASE", walletCardId: reserve, text: CHASE_DASHBOARD }).expect(200)).body;
    expect(r).toMatchObject({ status: "CHECKLIST", card: { walletCardId: reserve } });
    expect(r.reason).toMatch(/Chase has no page that tracks each credit/);
    const row = (id: string) => r.checklist.find((c: { benefitId: string }) => c.benefitId === id);
    expect(row(travel)).toMatchObject({ name: "Travel credit", recordedCents: 0, seenCents: 50_00, suggestedCents: 50_00 });
    expect(row(dashpass)).toMatchObject({ recordedCents: 0, seenCents: 10_00, suggestedCents: 10_00 });
    expect(r.seen.find((x: { description: string }) => x.description === "UBER ONE CREDIT").benefit).toBeNull();
    expect(JSON.stringify(r)).not.toMatch(/500\.00|Payment/);
    expect(await prisma.benefitUsage.count({ where: { userBenefitId: { in: [travel, dashpass] } } })).toBe(0);
  });

  it("saving the checklist tops up once, never lowers, and refuses another member's card or another card's credit", async () => {
    const save = (entries: object[], walletCardId = reserve, member = me) => manual({ householdMemberId: member, walletCardId, entries, pageHash: "c1" });
    expect((await save([{ benefitId: travel, usedCents: 50_00, fromPage: true }, { benefitId: dashpass, usedCents: 0 }]).expect(200)).body).toMatchObject({ status: "SAVED", updated: 1, upToDate: 1 });
    expect((await save([{ benefitId: travel, usedCents: 50_00, fromPage: true }]).expect(200)).body).toMatchObject({ updated: 0, upToDate: 1 });
    expect((await save([{ benefitId: travel, usedCents: 20_00 }]).expect(200)).body).toMatchObject({ updated: 0, upToDate: 1 });
    expect((await save([{ benefitId: travel, usedCents: 120_00 }]).expect(200)).body).toMatchObject({ updated: 1 });
    const usage = await prisma.benefitUsage.findMany({ where: { userBenefitId: travel }, orderBy: { createdAt: "asc" }, select: { amountCents: true, source: true, verification: true } });
    expect(usage).toEqual([
      { amountCents: 50_00, source: "MANUAL", verification: "VERIFIED" },
      { amountCents: 70_00, source: "MANUAL", verification: "UNVERIFIED" },
    ]);
    // the checklist now shows what was recorded
    const again = (await credits({ householdMemberId: me, issuerCode: "CHASE", walletCardId: reserve, text: CHASE_DASHBOARD }).expect(200)).body;
    expect(again.checklist.find((c: { benefitId: string }) => c.benefitId === travel)).toMatchObject({ recordedCents: 120_00, suggestedCents: 120_00 });
    expect((await save([{ benefitId: travel, usedCents: 1 }], samChase)).status).toBe(400);
    expect((await save([{ benefitId: travel, usedCents: 1 }], freedom)).status).toBe(400);
    expect((await save([{ benefitId: travel, usedCents: 1 }], reserve, spouse)).status).toBe(400);
  });

  it("an Amex tracker page still gives the preview", async () => {
    expect((await credits({ householdMemberId: me, issuerCode: "AMEX", text: AMEX_BENEFITS, preview: true }).expect(200)).body.status).toBe("PREVIEW");
  });

  it("Chase offers: the card is the one shown with the offers, or the one chosen; another member's card never", async () => {
    const r = (await api(app).post(`${V}/offer-automation/extension/snapshot`).set(bearer(ext)).send({ issuer: "Chase", householdMemberId: me, text: CHASE_OFFERS_PAGE }).expect(201)).body;
    expect(r).toMatchObject({ accepted: true, cardMatched: true, cardLastFour: "5678" });
    const chosen = (await api(app).post(`${V}/offer-automation/extension/snapshot`).set(bearer(ext)).send({ issuer: "Chase", householdMemberId: me, lastFour: "4321", text: CHASE_OFFERS_PAGE }).expect(201)).body;
    expect(chosen).toMatchObject({ cardMatched: true, cardLastFour: "4321" });
    const acc = await prisma.offerAccount.findUniqueOrThrow({ where: { id: r.accountId }, include: { cards: true } });
    expect(acc.cards.map((c) => c.walletCardId)).not.toContain(samChase);
    // for Sam, Alex's cards on the page are not Sam's: Sam's only Chase card
    const sam = (await api(app).post(`${V}/offer-automation/extension/snapshot`).set(bearer(ext)).send({ issuer: "Chase", householdMemberId: spouse, text: CHASE_OFFERS_PAGE }).expect(201)).body;
    expect(sam).toMatchObject({ cardLastFour: "2468" });
  });
});
