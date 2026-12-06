import { parseCreditPage } from "../../../src/domain/benefit-tracker";
import { matchBenefit, nameScore, valuesAgree } from "../../../src/domain/benefit-match";
import { AMEX_BENEFITS_GLUED } from "./fixtures/amex";

/** The Platinum card's benefits as the PointWise catalog names them. */
const PLATINUM = [
  { id: "airline", name: "Airline incidental fee credit", period: "ANNUAL", amountPerPeriodCents: 200_00 },
  { id: "clear", name: "CLEAR+ credit", period: "ANNUAL", amountPerPeriodCents: 219_00 },
  { id: "de", name: "Digital entertainment credit", period: "MONTHLY", amountPerPeriodCents: 25_00 },
  { id: "equinox", name: "Equinox credit", period: "ANNUAL", amountPerPeriodCents: 300_00 },
  { id: "hotel", name: "Hotel credit (Fine Hotels + Resorts / Hotel Collection)", period: "SEMIANNUAL", amountPerPeriodCents: 300_00 },
  { id: "oura", name: "Oura Ring credit", period: "ANNUAL", amountPerPeriodCents: 200_00 },
  { id: "resy", name: "Resy credit", period: "QUARTERLY", amountPerPeriodCents: 100_00 },
  { id: "ubercash", name: "Uber Cash", period: "MONTHLY", amountPerPeriodCents: 16_67 },
  { id: "uberone", name: "Uber One credit", period: "ANNUAL", amountPerPeriodCents: 120_00 },
  { id: "walmart", name: "Walmart+ membership credit", period: "MONTHLY", amountPerPeriodCents: 12_92 },
  { id: "lulu", name: "lululemon credit", period: "QUARTERLY", amountPerPeriodCents: 75_00 },
] as const;

describe("matching page credits to PointWise benefits", () => {
  it("every Amex Platinum credit on the page finds its PointWise benefit", () => {
    const credits = parseCreditPage(AMEX_BENEFITS_GLUED, { issuerCode: "AMEX" }).items.filter((i) => i.kind === "CREDIT");
    expect(Object.fromEntries(credits.map((c) => [c.name, matchBenefit(c, PLATINUM)?.id ?? null]))).toEqual({
      "Digital Entertainment Credit": "de",
      "CLEAR+ Credit": "clear",
      "Walmart+ Monthly Membership Credit": "walmart",
      "Resy Credit": "resy",
      "lululemon Credit": "lulu",
      "Uber One Credit": "uberone",
      "Airline Fee credit": "airline",
      "Lodging Credit": "hotel",
      "Oura Ring Credit": "oura",
    });
  });

  it("knows synonyms but not look-alikes", () => {
    expect(nameScore("Lodging Credit", "Hotel credit (Fine Hotels + Resorts / Hotel Collection)")).toBeGreaterThan(0);
    expect(nameScore("Airline Fee credit", "Airline incidental fee credit")).toBe(100);
    expect(nameScore("Uber One Credit", "Uber Cash")).toBe(0);
    expect(nameScore("Saks Credit", "Resy credit")).toBe(0);
    expect(nameScore("CLEAR Plus Credit", "CLEAR+ credit")).toBe(100);
  });

  it("compares values per year", () => {
    expect(valuesAgree({ annualCapCents: 300_00 }, { amountPerPeriodCents: 25_00, period: "MONTHLY" })).toBe(true);
    expect(valuesAgree({ periodCapCents: 12_95, periodUnit: "MONTH" }, { amountPerPeriodCents: 12_92, period: "MONTHLY" })).toBe(true);
    expect(valuesAgree({ annualCapCents: 600_00 }, { amountPerPeriodCents: 300_00, period: "SEMIANNUAL" })).toBe(true);
    expect(valuesAgree({ annualCapCents: 300_00 }, { amountPerPeriodCents: 50_00, period: "ANNUAL" })).toBe(false);
    expect(valuesAgree({}, { amountPerPeriodCents: 50_00, period: "ANNUAL" })).toBe(true);
  });
});
