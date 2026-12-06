import { parseCreditPage } from "../../../src/domain/benefit-tracker";
import { pageDigits } from "../../../src/domain/email-alerts";
import { ISSUER_CATALOG } from "../../../src/domain/issuer-catalog";
import { cardFromDigits, seenCredits } from "../../../src/domain/page-activity";
import { pageLines } from "../../../src/domain/page-blocks";
import { AMEX_OFFERS } from "./fixtures/amex";
import { CHASE_DASHBOARD, CHASE_OFFERS_PAGE } from "./fixtures/chase";

describe("banks without a credit tracker (Chase and the rest)", () => {
  it("only American Express has a credit tracker page", () => {
    expect(ISSUER_CATALOG.filter((i) => i.creditTracker === "TRACKER").map((i) => i.code)).toEqual(["AMEX"]);
    expect(ISSUER_CATALOG.find((i) => i.code === "CHASE")?.creditTracker).toBe("NONE");
  });

  it("a Chase dashboard with an offers carousel and a Pending list is not taken for an offers page", () => {
    const r = parseCreditPage(CHASE_DASHBOARD, { issuerCode: "CHASE" });
    expect(r.items.filter((i) => i.kind === "CREDIT")).toEqual([]);
    expect(r.diagnostics.offersPage).toBe(false);
    // a real offers list still is
    expect(parseCreditPage(AMEX_OFFERS, { issuerCode: "AMEX" }).diagnostics.offersPage).toBe(true);
  });

  it("reads the statement credits in the activity and pending lists, not payments or purchases", () => {
    expect(seenCredits(CHASE_DASHBOARD)).toEqual([
      { description: "UBER ONE CREDIT", amountCents: 9_99, date: "2026-12-05", pending: true },
      { description: "DOORDASH DASHPASS CREDIT", amountCents: 10_00, date: "2026-12-03", pending: false },
      { description: "TRAVEL CREDIT", amountCents: 50_00, date: "2026-12-01", pending: false },
    ]);
  });

  it("finds every card number on the page and picks the card the section is about", () => {
    const lines = pageLines(CHASE_OFFERS_PAGE);
    const found = pageDigits(lines);
    expect(found.map((f) => f.digits)).toEqual(["4321", "5678", "5678"]);
    const cards = [
      { id: "reserve", lastFour: "4321" },
      { id: "freedom", lastFour: "5678" },
    ];
    expect(cardFromDigits(cards, found, lines, /chase offers|all offers/i)?.id).toBe("freedom");
    // one card shown: that card; none of the member's: none
    expect(cardFromDigits(cards, pageDigits(["Sapphire Reserve (...4321)"]), ["x"], /offers/i)?.id).toBe("reserve");
    expect(cardFromDigits(cards, pageDigits(["Other (...9999)"]), ["x"], /offers/i)).toBeNull();
    // the dashboard lists both cards before any offers heading's card: no guess
    const dash = pageLines(CHASE_DASHBOARD);
    expect(cardFromDigits(cards, pageDigits(dash), dash, /^chase offers$/i)).toBeNull();
  });
});
