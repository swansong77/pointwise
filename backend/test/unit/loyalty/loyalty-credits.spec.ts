import { buildProgramCredits, creditTerms, creditTermsOf, CreditRecord, ProgramAccountRecord } from "../../../src/domain/loyalty-credits";

/** Synthetic household: Alex (Me) and Sam (Spouse). */
const NOW = new Date("2026-12-04T12:00:00Z");
const d = (s: string) => new Date(`${s}T00:00:00Z`);
const acct = (o: Partial<ProgramAccountRecord>): ProgramAccountRecord => ({ memberId: "alex", member: "Alex", programCode: "UA_MILEAGEPLUS", programName: "United MileagePlus", valueCents: 12_000, active: true, ...o });
let n = 0;
const credit = (o: Partial<CreditRecord>): CreditRecord => ({ id: `c${++n}`, memberId: "alex", member: "Alex", programCode: "UA_MILEAGEPLUS", program: "United MileagePlus", type: "TravelBank cash", source: null, status: "AVAILABLE", valueCents: 5_000, potentialValueCents: 0, restrictions: null, expiresAt: null, ...o });

describe("program credits: each program's credits, apart from its points", () => {
  const accounts = [
    acct({}),
    acct({ memberId: "sam", member: "Sam", valueCents: 600 }),
    acct({ programCode: "C1_MILES", programName: "Capital One Miles", valueCents: 255_000 }),
    acct({ programCode: "HH_HONORS", programName: "Hilton Honors", valueCents: 50_000 }),
    acct({ programCode: "IHG_ONE", programName: "IHG One Rewards", valueCents: 1, active: false }),
  ];
  const credits = [
    // two TravelBank credits for one member, from two cards: two lines, not one
    credit({ source: "United Quest", valueCents: 5_000, potentialValueCents: 12_500, restrictions: "Resets: Calendar year. Annual value: $125.00", expiresAt: d("2026-12-31") }),
    credit({ source: "United Explorer", valueCents: 0, potentialValueCents: 10_000, restrictions: "Resets: Calendar year. Annual value: $100.00. After $10k spend" }),
    // the Spouse's TravelBank on the same program
    credit({ memberId: "sam", member: "Sam", source: "United Explorer", valueCents: 5_000, expiresAt: d("2027-06-30") }),
    // a credit on a bank currency, kept by its name: joins the Capital One Miles account
    credit({ programCode: null, program: "Capital One Miles", type: "Capital One Travel credit", source: "Venture X", valueCents: 30_000 }),
    // a program with no account: its own group
    credit({ memberId: "sam", member: "Sam", programCode: null, program: "Southwest Rapid Rewards", type: "Travel Funds", valueCents: 16_298 }),
    // used and past-date credits are listed, not counted
    credit({ type: "Old voucher", status: "USED", valueCents: 7_000 }),
    credit({ type: "Lapsed credit", valueCents: 2_000, expiresAt: d("2026-11-01") }),
    // no program at all
    credit({ programCode: null, program: null, type: "Mystery credit", valueCents: 100 }),
  ];
  const v = buildProgramCredits(accounts, credits, NOW);
  const prog = (name: string) => v.programs.find((p) => p.program === name)!;

  it("groups credits under their program, next to the program's points value, without mixing the two", () => {
    const united = prog("United MileagePlus");
    expect(united).toMatchObject({ programCode: "UA_MILEAGEPLUS", accounts: 2, pointsValueCents: 12_600, creditsCents: 10_000 });
    expect(united.credits.map((c) => [c.member, c.type, c.source, c.balanceCents, c.live])).toEqual([
      ["Alex", "TravelBank cash", "United Quest", 5_000, true],
      ["Sam", "TravelBank cash", "United Explorer", 5_000, true],
      ["Alex", "TravelBank cash", "United Explorer", 0, true],
      ["Alex", "Lapsed credit", null, 2_000, false],
      ["Alex", "Old voucher", null, 7_000, false],
    ]);
    expect(prog("Capital One Miles")).toMatchObject({ programCode: "C1_MILES", pointsValueCents: 255_000, creditsCents: 30_000 });
    expect(prog("Southwest Rapid Rewards")).toMatchObject({ programCode: null, accounts: 0, pointsValueCents: 0, creditsCents: 16_298 });
    expect(prog("Other credits").credits.map((c) => c.type)).toEqual(["Mystery credit"]);
    // a program with no credits is still listed (to add one), with $0 of credits; a closed account is not
    expect(prog("Hilton Honors")).toMatchObject({ creditsCents: 0, credits: [] });
    expect(v.programs.find((p) => p.program === "IHG One Rewards")).toBeUndefined();
  });

  it("reads each credit's yearly value, reset rule, notes, expiry and status", () => {
    const [quest] = prog("United MileagePlus").credits;
    const lapsed = prog("United MileagePlus").credits.find((c) => c.type === "Lapsed credit")!;
    expect(prog("United MileagePlus").credits.find((c) => c.type === "Old voucher")).toMatchObject({ status: "USED", live: false });
    expect(quest).toMatchObject({ annualCents: 12_500, resets: "Calendar year", notes: null, expiresAt: "2026-12-31", daysLeft: 27, band: "RED", status: "AVAILABLE", expiringSoon: true });
    expect(prog("United MileagePlus").credits[2]).toMatchObject({ annualCents: 10_000, notes: "After $10k spend", expiresAt: null, expiringSoon: false, band: "GREEN" });
    expect(lapsed).toMatchObject({ status: "EXPIRED", live: false, band: "EXPIRED", expiringSoon: false });
    expect(prog("United MileagePlus").expiringSoonCents).toBe(5_000);
  });

  it("orders programs with credits first, and totals points value and credits as two numbers", () => {
    expect(v.programs.map((p) => p.program)).toEqual(["Capital One Miles", "Southwest Rapid Rewards", "United MileagePlus", "Other credits", "Hilton Honors"]);
    expect(v.totals).toEqual({ pointsValueCents: 317_600, creditsCents: 56_398, combinedCents: 373_998, expiringSoonCents: 5_000, liveCredits: 6 });
    expect(v.byMember).toEqual([
      { memberId: "alex", member: "Alex", pointsValueCents: 317_000, creditsCents: 35_100 },
      { memberId: "sam", member: "Sam", pointsValueCents: 600, creditsCents: 21_298 },
    ]);
  });

  it("one member at a time: only their accounts and credits", () => {
    const sam = buildProgramCredits(accounts, credits, NOW, "sam");
    expect(sam.programs.map((p) => [p.program, p.pointsValueCents, p.credits.map((c) => c.member)])).toEqual([
      ["Southwest Rapid Rewards", 0, ["Sam"]],
      ["United MileagePlus", 600, ["Sam"]],
    ]);
    expect(sam.totals).toMatchObject({ pointsValueCents: 600, creditsCents: 21_298 });
  });

  it("the terms text round-trips: reset rule, yearly value and notes", () => {
    const t = creditTerms({ resets: "$25 per quarter", annualCents: 10_000, notes: "Confirm it applies" });
    expect(t).toBe("Resets: $25 per quarter. Annual value: $100.00. Confirm it applies");
    expect(creditTermsOf(t)).toEqual({ resets: "$25 per quarter", notes: "Confirm it applies" });
    expect(creditTerms({})).toBeNull();
    expect(creditTermsOf(null)).toEqual({ resets: null, notes: null });
  });
});
