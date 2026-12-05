import { existsSync } from "fs";
import { join } from "path";
import { PROGRAM_RULES, parseLoyaltyText, programByCode, programLabelBalance } from "../../../src/domain/loyalty-email";
import { PROGRAM_CATALOG } from "../../../src/domain/program-catalog";

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
// The extension lives outside backend/: this suite runs in a full checkout and skips inside the backend container.
const dir = join(__dirname, "../../../../extension/src");
const present = existsSync(join(dir, "refresh.ts"));
const ref: any = present ? require(join(dir, "refresh")) : {};
const PROGRAMS: any[] = present ? require(join(dir, "programs.generated")).PROGRAMS : [];
const maybe = present ? describe : describe.skip;
const { classifyPage, nextStep, refreshable, originsFor, learnableUrl, pageUrlFor, SIGN_IN_WAIT_MS, LOAD_WAIT_MS } = ref;

const AMEX = { code: "AMEX_MR", name: "American Express Membership Rewards", domains: ["americanexpress.com", "aexp.com"], refresh: { url: "https://global.americanexpress.com/rewards", auto: true } };

maybe("extension refresh: what the open tab shows", () => {
  it("a balance on the program's own page is read", () => {
    expect(classifyPage("https://global.americanexpress.com/rewards", "Membership Rewards® Points\n123,456\nUse points", AMEX)).toBe("balance");
    expect(classifyPage("https://global.americanexpress.com/rewards", "You have 45,210 points", AMEX)).toBe("balance");
  });
  it("a sign-in page (by address or by its text) waits for the member", () => {
    expect(classifyPage("https://www.americanexpress.com/en-us/account/login?inav=x", "Log In", AMEX)).toBe("sign-in");
    expect(classifyPage("https://global.americanexpress.com/rewards", "Confirm it's you. Enter the one-time code we sent.", AMEX)).toBe("sign-in");
    expect(classifyPage("https://global.americanexpress.com/rewards", "Verify you are human", AMEX)).toBe("sign-in");
  });
  it("a refusal stops, and is never retried", () => {
    expect(classifyPage("https://global.americanexpress.com/rewards", "Access Denied. You don't have permission.", AMEX)).toBe("blocked");
    expect(classifyPage("https://global.americanexpress.com/rewards", "Error 429 Too Many Requests", AMEX)).toBe("blocked");
  });
  it("another site or plain http is never read", () => {
    expect(classifyPage("https://login.example-sso.com/authorize", "Sign in", AMEX)).toBe("elsewhere");
    expect(classifyPage("http://global.americanexpress.com/rewards", "123,456 points", AMEX)).toBe("elsewhere");
    expect(classifyPage("https://americanexpress.com.evil.test/rewards", "123,456 points", AMEX)).toBe("elsewhere");
  });
  it("a page the site says does not exist stops at once, and says how to fix it", () => {
    const citi = { code: "CITI_TYP", name: "Citi ThankYou Rewards", domains: ["citi.com"], refresh: { url: "https://online.citi.com/", auto: true } };
    const text = "Hmm... looks like that information isn't here\nThe page you're looking for has either moved or does not exist, but we can still help.";
    expect(classifyPage("https://online.citi.com/US/ag/rewards-summary", text, citi)).toBe("missing");
    expect(classifyPage("https://global.americanexpress.com/x", "Page not found", AMEX)).toBe("missing");
    expect(nextStep("missing", 2000, null, citi)).toMatchObject({ do: "stop", outcome: "no-page", message: expect.stringMatching(/Capture this page/) });
    // a balance page with a help link further down is still a balance page
    expect(classifyPage("https://global.americanexpress.com/rewards", "Membership Rewards® Points\n123,456\nPage not found? Get help", AMEX)).toBe("balance");
  });
  it("the program's page without a balance is still loading", () => {
    expect(classifyPage("https://global.americanexpress.com/dashboard", "Welcome back. Statement balance $1,234.56", AMEX)).toBe("loading");
  });
});

maybe("extension refresh: next step", () => {
  it("reads a balance, asks once to sign in, then waits", () => {
    expect(nextStep("balance", 0, null, AMEX)).toEqual({ do: "read" });
    expect(nextStep("sign-in", 2000, null, AMEX)).toEqual({ do: "wait", ask: true });
    expect(nextStep("sign-in", 60_000, 2000, AMEX)).toEqual({ do: "wait", ask: false });
  });
  it("gives up after the sign-in wait, and stops at once when refused", () => {
    expect(nextStep("sign-in", SIGN_IN_WAIT_MS, 2000, AMEX)).toMatchObject({ do: "stop", outcome: "not-signed-in" });
    expect(nextStep("blocked", 2000, null, AMEX)).toMatchObject({ do: "stop", outcome: "blocked" });
  });
  it("a signed-in page that never shows a balance is reported, not waited on forever", () => {
    expect(nextStep("loading", LOAD_WAIT_MS - 1, null, AMEX)).toEqual({ do: "wait", ask: false });
    expect(nextStep("loading", LOAD_WAIT_MS, null, AMEX)).toMatchObject({ do: "stop", outcome: "no-balance" });
  });
});

maybe("extension refresh: which programs and which sites", () => {
  it("only programs whose terms allow it are refreshed automatically; Chase and Capital One are by hand", () => {
    const codes = refreshable(PROGRAMS, ["AMEX_MR", "CHASE_UR", "C1_MILES", "CITI_TYP", "NOPE"]).map((p: any) => p.code);
    expect(codes).toEqual(["AMEX_MR", "CITI_TYP"]);
    for (const c of ["CHASE_UR", "C1_MILES"]) expect(programByCode(c)?.refresh).toMatchObject({ auto: false, note: expect.stringMatching(/by hand|Capture this page/) });
  });
  it("the page a capture was taken on becomes the program's Refresh page (own site, not sign-in, no query)", () => {
    expect(learnableUrl("https://global.americanexpress.com/rewards/summary?session=abc#top", AMEX)).toBe("https://global.americanexpress.com/rewards/summary");
    expect(learnableUrl("https://www.americanexpress.com/en-us/account/login", AMEX)).toBeNull();
    expect(learnableUrl("https://americanexpress.com.evil.test/rewards", AMEX)).toBeNull();
    expect(learnableUrl("http://global.americanexpress.com/rewards", AMEX)).toBeNull();
    expect(pageUrlFor(AMEX, { AMEX_MR: "https://global.americanexpress.com/rewards/summary" })).toBe("https://global.americanexpress.com/rewards/summary");
    expect(pageUrlFor(AMEX, { AMEX_MR: "https://evil.test/rewards" })).toBe(AMEX.refresh.url);
    expect(pageUrlFor(AMEX, undefined)).toBe(AMEX.refresh.url);
  });
  it("asks only for the chosen programs' own domains", () => {
    expect(originsFor([AMEX])).toEqual(["https://americanexpress.com/*", "https://*.americanexpress.com/*", "https://aexp.com/*", "https://*.aexp.com/*"]);
  });
  it("every account page is https on the program's own domain", () => {
    for (const r of PROGRAM_RULES.filter((x) => x.refresh)) {
      const u = new URL(r.refresh!.url);
      expect(u.protocol).toBe("https:");
      expect(r.domains.some((d) => u.hostname === d || u.hostname.endsWith(`.${d}`))).toBe(true);
    }
  });
  it("the extension's program list matches the backend's: the tuned rules' settings, and the recipes' account pages", () => {
    expect(PROGRAMS.filter((p) => p.refresh).map((p) => p.code).sort()).toEqual(PROGRAM_CATALOG.filter((p) => p.refresh).map((p) => p.code).sort());
    for (const r of PROGRAM_RULES.filter((x) => x.refresh)) expect(PROGRAMS.find((p) => p.code === r.programCode)?.refresh).toEqual(r.refresh);
  });
});

describe("bank account pages: the balance next to the program's label", () => {
  const amex = programByCode("AMEX_MR")!;
  const citi = programByCode("CITI_TYP")!;
  const c1 = programByCode("C1_MILES")!;
  const chase = programByCode("CHASE_UR")!;
  const at = new Date("2026-12-03T12:00:00Z");
  it("reads 'label then number' and 'number then label'", () => {
    expect(programLabelBalance(amex, "Membership Rewards® Points\n87,654\nView activity")).toBe(87654);
    expect(programLabelBalance(citi, "12,345 ThankYou® Points available")).toBe(12345);
    expect(programLabelBalance(c1, "Available miles: 54,321")).toBe(54321);
    expect(programLabelBalance(chase, "Available points 2,500")).toBe(2500);
  });
  it("skips promotions next to the label", () => {
    expect(programLabelBalance(amex, "Earn 100,000 Membership Rewards points with a new card")).toBeNull();
    expect(programLabelBalance(amex, "Earn 100,000 Membership Rewards points with a new card. Membership Rewards points 4,321")).toBe(4321);
  });
  it("parseLoyaltyText uses it when the generic rules find nothing", () => {
    const r = parseLoyaltyText(amex, "", "Rewards\nMembership Rewards® Points\n87,654\nTransfer to partners", at);
    expect(r.observations.find((o) => o.field === "balance")).toMatchObject({ value: 87654, rule: "balance.program-label" });
  });
  it("the generic rules still win when they match", () => {
    const r = parseLoyaltyText(citi, "", "Your points balance: 9,999. 12,345 ThankYou points", at);
    expect(r.observations.find((o) => o.field === "balance")).toMatchObject({ value: 9999, rule: "balance.label" });
  });
});
