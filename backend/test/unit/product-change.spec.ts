import { benefitActiveAt, CREDIT_GRACE_DAYS, originalName, productLabel, retiredName, utcDay } from "../../src/domain/product-change";

const d = (s: string) => new Date(`${s}T00:00:00Z`);

describe("product changes", () => {
  it("a benefit belongs to the dates the account had its product; credits get a grace period after the change", () => {
    const platinum = { activeFrom: null, activeUntil: d("2026-03-01") };
    const green = { activeFrom: d("2026-03-01"), activeUntil: null };
    expect(benefitActiveAt(platinum, d("2026-02-20"), "CREDIT")).toBe(true);
    expect(benefitActiveAt(platinum, d("2026-02-20"), "PURCHASE")).toBe(true);
    // a Platinum credit posting after the change still belongs to Platinum, a purchase does not
    expect(benefitActiveAt(platinum, d("2026-03-10"), "CREDIT")).toBe(true);
    expect(benefitActiveAt(platinum, d("2026-03-10"), "PURCHASE")).toBe(false);
    expect(benefitActiveAt(platinum, new Date(d("2026-03-01").getTime() + CREDIT_GRACE_DAYS * 86_400_000), "CREDIT")).toBe(false);
    expect(benefitActiveAt(green, d("2026-02-28"), "CREDIT")).toBe(false);
    expect(benefitActiveAt(green, d("2026-03-01"), "CREDIT")).toBe(true);
    expect(benefitActiveAt({}, d("2001-01-01"), "PURCHASE")).toBe(true);
  });

  it("labels an earlier product's benefit and recovers the original name", () => {
    const n = retiredName("Walmart+ membership credit", "The Platinum Card from American Express", d("2026-03-01"));
    expect(n).toBe("Walmart+ membership credit (Platinum, until 2026-03-01)");
    expect(originalName(n)).toBe("Walmart+ membership credit");
    expect(originalName("Hotel credit (Fine Hotels + Resorts / Hotel Collection)")).toBe("Hotel credit (Fine Hotels + Resorts / Hotel Collection)");
    // labelling twice keeps one label
    expect(retiredName(n, "American Express Green Card", d("2026-09-01"))).toBe("Walmart+ membership credit (Green, until 2026-09-01)");
  });

  it("short product names and day boundaries", () => {
    expect(productLabel("Hilton Honors American Express Aspire Card")).toBe("Hilton Honors Aspire");
    expect(productLabel("Chase Sapphire Reserve")).toBe("Chase Sapphire Reserve");
    expect(utcDay(new Date("2026-03-01T22:15:00Z")).toISOString()).toBe("2026-03-01T00:00:00.000Z");
  });
});
