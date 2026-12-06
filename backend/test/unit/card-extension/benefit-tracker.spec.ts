import { parseCreditTracker, usedFromTracker } from "../../../src/domain/benefit-tracker";

/** Benefit tracker pages (the visible text the Cards extension reads): every common shape, names, masking. */
describe("benefit tracker pages", () => {
  const PAGE = [
    "Card benefits",
    "Digital Entertainment Credit",
    "$15.00 of $20.00 used",
    "Uber Cash: $15 available",
    "Resy Credit",
    "$35 remaining",
    "Saks Credit $50 left of $50",
    "Hotel Credit earned $100 of $200",
    "Used $20 / $50 Airline Fee Credit",
    "Walmart+ Credit $12.95 used this month",
    "Card ending 1234567890123456",
    "Payment due $1,234.56",
    "Minimum payment $35.00",
  ].join("\n");

  it("reads used, total and remaining in every shape, with the credit's name", () => {
    const items = parseCreditTracker(PAGE);
    const by = (n: string) => items.find((i) => i.name === n);
    expect(by("Digital Entertainment Credit")).toMatchObject({ usedCents: 15_00, totalCents: 20_00, remainingCents: 5_00 });
    expect(by("Uber Cash")).toMatchObject({ usedCents: null, totalCents: null, remainingCents: 15_00 });
    expect(by("Resy Credit")).toMatchObject({ remainingCents: 35_00 });
    expect(by("Saks Credit")).toMatchObject({ usedCents: 0, totalCents: 50_00, remainingCents: 50_00 });
    expect(by("Hotel Credit")).toMatchObject({ usedCents: 100_00, totalCents: 200_00 });
    expect(by("Airline Fee Credit")).toMatchObject({ usedCents: 20_00, totalCents: 50_00 });
    expect(by("Walmart+ Credit")).toMatchObject({ usedCents: 12_95, totalCents: null });
  });

  it("ignores balances and payments, and never returns a card number", () => {
    const items = parseCreditTracker(PAGE);
    expect(items.map((i) => i.name)).not.toEqual(expect.arrayContaining([expect.stringMatching(/payment|card ending/i)]));
    expect(JSON.stringify(items)).not.toMatch(/\d{6,}/);
    expect(parseCreditTracker("Welcome back\nYour balance is $2,000.00")).toEqual([]);
  });

  it("drops duplicates and caps the list", () => {
    expect(parseCreditTracker("Dining Credit $5 of $10 used\nDining Credit $5 of $10 used")).toHaveLength(1);
    expect(parseCreditTracker(Array.from({ length: 100 }, (_, i) => `Credit number ${String.fromCharCode(65 + (i % 26))}${i} $1 of $2 used`).join("\n"), 10)).toHaveLength(10);
  });

  it("works out what was used: the used amount, else the total (or the benefit's value) less what is left; never more than the value", () => {
    expect(usedFromTracker({ usedCents: 1500, totalCents: 2000, remainingCents: 500 }, 2000)).toBe(1500);
    expect(usedFromTracker({ usedCents: null, totalCents: null, remainingCents: 3500 }, 5000)).toBe(1500);
    expect(usedFromTracker({ usedCents: null, totalCents: 10000, remainingCents: 2500 }, 5000)).toBe(5000);
    expect(usedFromTracker({ usedCents: null, totalCents: null, remainingCents: null }, 5000)).toBeNull();
    expect(usedFromTracker({ usedCents: 9000, totalCents: null, remainingCents: null }, 0)).toBe(9000);
  });
});
