import { parseCreditPage, usedFromTracker } from "../../../src/domain/benefit-tracker";
import { statementDigits } from "../../../src/domain/email-alerts";
import { parseOfferPage } from "../../../src/domain/offer-page";
import { AMEX_BENEFITS, AMEX_BENEFITS_GLUED, AMEX_OFFERS } from "./fixtures/amex";
import { unglue } from "../../../src/domain/page-blocks";
import { statusParts } from "../../../src/domain/benefit-tracker";

const NOW = new Date("2026-12-06T12:00:00Z");

describe("American Express benefits page (Spend Progress, Credit Earned, Completed Benefits)", () => {
  const { items, diagnostics } = parseCreditPage(AMEX_BENEFITS, { issuerCode: "AMEX" });
  const by = (n: string) => items.find((i) => i.name === n);

  it("reads every section", () => {
    expect(diagnostics.sections).toEqual(expect.arrayContaining(["spend progress", "credit earned", "completed benefits"]));
    expect(items.filter((i) => i.kind === "CREDIT").map((i) => i.name)).toEqual([
      "Digital Entertainment Credit",
      "CLEAR+ Credit",
      "Walmart+ Monthly Membership Credit",
      "Resy Credit",
      "lululemon Credit",
      "Uber One Credit",
      "Airline Fee credit",
      "Lodging Credit",
      "Oura Ring Credit",
    ]);
  });

  it("splits the year, the current period and what is left", () => {
    expect(by("Digital Entertainment Credit")).toMatchObject({ yearUsedCents: 250_00, periodUsedCents: 0, periodLabel: "Dec", periodUnit: "MONTH", remainingCents: 25_00, periodCapCents: 25_00, annualCapCents: 300_00, status: "IN_PROGRESS", section: "credit earned" });
    expect(by("Resy Credit")).toMatchObject({ yearUsedCents: 200_00, periodUsedCents: 0, periodLabel: "Oct - Dec", periodUnit: "QUARTER", remainingCents: 100_00, periodCapCents: 100_00, annualCapCents: 400_00 });
    expect(by("lululemon Credit")).toMatchObject({ periodUnit: "QUARTER", periodCapCents: 75_00, annualCapCents: 300_00, yearUsedCents: 150_00 });
    expect(by("Walmart+ Monthly Membership Credit")).toMatchObject({ yearUsedCents: 116_55, periodUsedCents: 0, periodUnit: "MONTH", periodCapCents: 12_95 });
    expect(by("CLEAR+ Credit")).toMatchObject({ usedCents: 0, periodLabel: null, remainingCents: 219_00, annualCapCents: 219_00, periodUnit: "YEAR" });
    expect(by("Uber One Credit")).toMatchObject({ usedCents: 95_00, remainingCents: 25_00, totalCents: 120_00, periodUnit: "YEAR" });
  });

  it("marks completed benefits", () => {
    expect(by("Airline Fee credit")).toMatchObject({ status: "COMPLETED", usedCents: 200_00, yearUsedCents: 200_00 });
    expect(by("Oura Ring Credit")).toMatchObject({ status: "COMPLETED", usedCents: 200_00, annualCapCents: 200_00 });
    expect(by("Lodging Credit")).toMatchObject({ status: "COMPLETED", yearUsedCents: 300_00, periodUsedCents: 300_00, periodLabel: "Jul - Dec", periodUnit: "HALF", periodCapCents: 300_00, annualCapCents: 600_00 });
  });

  it("reports spend trackers, lounge visits and status without treating them as credits", () => {
    expect(by("Centurion Lounge Complimentary Guest Access")).toMatchObject({ kind: "SPEND_THRESHOLD", usedCents: 3_150_00, remainingCents: 71_850_00, totalCents: 75_000_00 });
    expect(by("Unlimited Delta Sky Club Access")).toMatchObject({ kind: "VISITS", visitsLeft: 10, visitsTotal: 10 });
    expect(by("Marriott Bonvoy Gold Elite Status")).toMatchObject({ kind: "STATUS", status: "COMPLETED", statusProgram: "Marriott Bonvoy", statusLevel: "Gold Elite" });
    expect(by("Hertz Gold+ President’s Circle Status")).toMatchObject({ kind: "STATUS", statusProgram: "Hertz Gold+", statusLevel: "President's Circle" });
    expect(by("Unlimited Delta Sky Club Access")).toMatchObject({ untilDate: "2027-01-31" });
    expect(by("Centurion Lounge Complimentary Guest Access")).toMatchObject({ spendTargetCents: 75_000_00, untilDate: "2026-12-31" });
  });

  it("uses the figure that fits the benefit's period", () => {
    const de = by("Digital Entertainment Credit")!;
    expect(usedFromTracker(de, 25_00, "MONTHLY")).toBe(0);
    expect(usedFromTracker(de, 300_00, "ANNUAL")).toBe(250_00);
    const resy = by("Resy Credit")!;
    expect(usedFromTracker(resy, 100_00, "QUARTERLY")).toBe(0);
    expect(usedFromTracker(resy, 400_00, "ANNUAL")).toBe(200_00);
    expect(usedFromTracker(resy, 25_00, "MONTHLY")).toBeNull(); // the page counts quarters: no guess
    const lodging = by("Lodging Credit")!;
    expect(usedFromTracker(lodging, 300_00, "SEMIANNUAL")).toBe(300_00);
    expect(usedFromTracker(lodging, 600_00, "ANNUAL")).toBe(300_00);
    expect(usedFromTracker(by("Uber One Credit")!, 120_00, "ANNUAL")).toBe(95_00);
    expect(usedFromTracker(by("Airline Fee credit")!, 200_00, "ANNUAL")).toBe(200_00);
  });

  it("never returns the card number or the points balance", () => {
    expect(JSON.stringify(items)).not.toMatch(/31009|123,456/);
  });
});

describe("glued Amex text ($0EarnedDec, $25To Go, $3,150spent): what a real capture gave", () => {
  it("puts the spaces back around amounts and progress words only", () => {
    expect(unglue("$0EarnedDec")).toBe("$0 Earned Dec");
    expect(unglue("$0EarnedOct - Dec")).toBe("$0 Earned Oct - Dec");
    expect(unglue("$25To Go")).toBe("$25 To Go");
    expect(unglue("$3,150spent")).toBe("$3,150 spent");
    expect(unglue("Earned this Year:$250")).toBe("Earned this Year: $250");
    expect(unglue("DoorDash Credit")).toBe("DoorDash Credit");
    expect(unglue("Marriott Bonvoy")).toBe("Marriott Bonvoy");
  });

  it("reads the same items as the clean page, and never a fragment as a credit", () => {
    expect(AMEX_BENEFITS_GLUED).toContain("$0EarnedDec");
    const clean = parseCreditPage(AMEX_BENEFITS, { issuerCode: "AMEX" }).items;
    const glued = parseCreditPage(AMEX_BENEFITS_GLUED, { issuerCode: "AMEX" }).items;
    expect(glued.map((i) => [i.name, i.kind, i.usedCents, i.periodUsedCents, i.periodLabel, i.remainingCents])).toEqual(clean.map((i) => [i.name, i.kind, i.usedCents, i.periodUsedCents, i.periodLabel, i.remainingCents]));
    expect(glued.map((i) => i.name).join("|")).not.toMatch(/(^|\|)(Earned|spent|To Go|Earned ?Dec|Earned ?Oct|Earned ?Jul)/i);
  });

  it("drops a progress piece that has no credit above it", () => {
    const items = parseCreditPage("Credit Earned (1)\n$0EarnedDec\n$25To Go\n$300 Digital Entertainment Credit\nEarned this Year:$250\n$0EarnedDec\n$25To Go", { issuerCode: "AMEX" }).items;
    expect(items.map((i) => i.name)).toEqual(["Digital Entertainment Credit"]);
  });

  it("splits a status into program and level", () => {
    expect(statusParts("Marriott Bonvoy® Gold Elite Status")).toEqual({ program: "Marriott Bonvoy", level: "Gold Elite" });
    expect(statusParts("Hilton Honors Gold Status")).toEqual({ program: "Hilton Honors", level: "Gold" });
    expect(statusParts("Some Perk")).toBeNull();
  });
});

describe("American Express offers page (Added to Card, Recommended Offers, cross-sells)", () => {
  const { offers, diagnostics } = parseOfferPage(AMEX_OFFERS, { issuerCode: "AMEX", now: NOW });
  const by = (m: string) => offers.find((o) => o.merchantText === m);

  it("reads added offers without terms, and recommended offers with them", () => {
    expect(offers.filter((o) => o.enrolled).map((o) => o.merchantText)).toEqual(["Ooma - Internet Phone Service", "Shop in France at Samaritaine Paris Pont-neuf", "LensDirect", "Perplexity AI Pro & Max Plans"]);
    expect(offers.filter((o) => !o.enrolled).map((o) => o.merchantText)).toEqual(["Nordstrom", "Teleflora", "Shake Shack", "Moe's Southwest Grill", "Tire Agent - Online Tire and Wheels"]);
    expect(by("Ooma - Internet Phone Service")).toMatchObject({ termsShown: false, valueCents: 0, endsAt: new Date("2026-12-11T00:00:00Z") });
  });

  it("reads every shape of terms", () => {
    expect(by("Nordstrom")).toMatchObject({ offerType: "SPEND_GET", minSpendCents: 200_00, valueCents: 50_00, endsAt: new Date("2026-12-31T00:00:00Z") });
    expect(by("Teleflora")).toMatchObject({ minSpendCents: 20_00, valueCents: 20_00, maxRedemptions: 10, maxTotalCents: 200_00 });
    expect(by("Shake Shack")).toMatchObject({ offerType: "CASHBACK_PERCENT", percent: 10, maxRewardCents: 4_00 });
    expect(by("Moe's Southwest Grill")).toMatchObject({ percent: 15, maxRewardCents: 6_00 });
    expect(by("Tire Agent - Online Tire and Wheels")).toMatchObject({ percent: 15, maxRewardCents: null });
  });

  it("an Added badge marks only its own offer, before or after the expiry", () => {
    const page = ["Recommended Offers", "Shop A", "Spend $10, earn $2 back", "Expires 12/31/26", "Added to Card", "Shop B", "Earn 5% back on purchases", "Added", "Expires 12/31/26", "Shop C", "Earn 5% back on purchases", "Expires 12/31/26", "Add to Card"].join("\n");
    expect(parseOfferPage(page, { issuerCode: "AMEX", now: NOW }).offers.map((o) => [o.merchantText, o.enrolled])).toEqual([["Shop A", true], ["Shop B", true], ["Shop C", false]]);
  });

  it("drops the bank's own product banners", () => {
    expect(offers.map((o) => o.merchantText).join(" ")).not.toMatch(/Business|Savings|Card Member|Pre-Approved|Loans|Travel More/);
    expect(diagnostics.crossSells).toBeGreaterThanOrEqual(5);
    expect(diagnostics.sections).toEqual(expect.arrayContaining(["added to card", "recommended offers"]));
  });

  it("reads the masked card digits on both pages, and tells the pages apart", () => {
    expect(statementDigits(AMEX_OFFERS.split("\n"))).toBe("31009");
    expect(statementDigits(AMEX_BENEFITS.split("\n"))).toBe("31009");
    expect(parseOfferPage(AMEX_BENEFITS, { issuerCode: "AMEX", now: NOW }).diagnostics.creditsPage).toBe(true);
    expect(parseCreditPage(AMEX_OFFERS, { issuerCode: "AMEX" }).diagnostics.offersPage).toBe(true);
  });
});

describe("other banks' offers and credits pages (public wording; not checked against real pages)", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const F = require("./fixtures/other-banks") as typeof import("./fixtures/other-banks");
  const offers = (text: string, code: string) => parseOfferPage(text, { issuerCode: code, now: NOW }).offers.map((o) => ({ m: o.merchantText, enrolled: o.enrolled, percent: o.percent, value: o.valueCents, min: o.minSpendCents, cap: o.maxRewardCents, ends: o.endsAt?.toISOString().slice(0, 10) ?? null }));

  it("Chase Offers: days-left expiry, added section and badge", () => {
    expect(offers(F.CHASE_OFFERS, "CHASE")).toEqual([
      { m: "Corner Coffee Co", enrolled: false, percent: 5, value: 0, min: null, cap: null, ends: "2026-12-10" },
      { m: "Hotel Example", enrolled: false, percent: null, value: 25_00, min: 250_00, cap: null, ends: "2027-01-15" },
      { m: "Example Pharmacy", enrolled: true, percent: 10, value: 0, min: null, cap: null, ends: "2026-12-31" },
    ]);
    expect(statementDigits(F.CHASE_OFFERS.split("\n"))).toBe("4321");
  });

  it("Capital One Offers: terms above the merchant, no expiry, checking banner dropped", () => {
    const r = parseOfferPage(F.CAPITAL_ONE_OFFERS, { issuerCode: "CAPITAL_ONE", now: NOW });
    expect(r.offers.map((o) => [o.merchantText, o.percent])).toEqual([["Example Outfitters", 5], ["Example Electronics", 8], ["Example Meals", 10]]);
    expect(r.diagnostics.crossSells).toBeGreaterThanOrEqual(1);
  });

  it("Citi, Bank of America and Wells Fargo: enrolled / selected / activated sections", () => {
    expect(offers(F.CITI_OFFERS, "CITI").map((o) => [o.m, o.enrolled, o.cap ?? o.value])).toEqual([["Example Books", false, 20_00], ["Example Grocers", false, 10_00], ["Example Theaters", true, 5_00]]);
    expect(offers(F.BOA_OFFERS, "BOA").map((o) => [o.m, o.enrolled, o.ends])).toEqual([["Example Pizza", true, "2026-12-31"], ["Example Shoes", false, "2027-01-20"], ["Example Garden", false, "2027-01-31"]]);
    expect(offers(F.WELLS_OFFERS, "WELLS_FARGO").map((o) => [o.m, o.enrolled])).toEqual([["Example Car Wash", true], ["Example Spa", false]]);
  });

  it("Chase and Capital One credits", () => {
    const chase = parseCreditPage(F.CHASE_CREDITS, { issuerCode: "CHASE" }).items;
    expect(chase.find((i) => i.name === "Annual Travel Credit")).toMatchObject({ usedCents: 120_00, totalCents: 300_00, remainingCents: 180_00 });
    expect(chase.find((i) => i.name === "DoorDash Credit")).toMatchObject({ remainingCents: 5_00 });
    const c1 = parseCreditPage(F.CAPITAL_ONE_CREDITS, { issuerCode: "CAPITAL_ONE" }).items;
    expect(c1).toHaveLength(1);
    expect(c1[0]).toMatchObject({ name: "Capital One Travel Credit", remainingCents: 200_00, totalCents: 300_00 });
    expect(usedFromTracker(c1[0], 300_00, "ANNUAL")).toBe(100_00);
  });

  it("explains an empty capture: wrong page, or nothing readable", () => {
    const wrong = parseCreditPage(F.CITI_OFFERS, { issuerCode: "CITI" });
    expect(wrong.items).toEqual([]);
    expect(wrong.diagnostics.offersPage).toBe(true);
    const empty = parseOfferPage("Welcome back\nSign in", { now: NOW });
    expect(empty.offers).toEqual([]);
    expect(empty.diagnostics.textLength).toBeLessThan(40);
  });
});
