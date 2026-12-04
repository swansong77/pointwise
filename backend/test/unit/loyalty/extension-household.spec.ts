import { existsSync } from "fs";
import { join } from "path";
import { digitsMatch, memberMismatch, memberRole } from "../../../src/domain/loyalty-member";

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
// The extension lives outside backend/: this suite's extension part runs in a full checkout and skips inside the backend container.
const dir = join(__dirname, "../../../../extension/src");
const present = existsSync(join(dir, "household.ts"));
const hh: any = present ? require(join(dir, "household")) : {};
const cap: any = present ? require(join(dir, "capture")) : {};
const maybe = present ? describe : describe.skip;

/** Synthetic household: Alex (Me) and Sam (Spouse) both hold Membership Rewards; only Sam has a Marriott number. */
const CTX = {
  members: [
    { id: "m-alex", name: "Alex", role: "Me", isPrimary: true },
    { id: "m-sam", name: "Sam", role: "Spouse", isPrimary: false },
    { id: "m-jo", name: "Jo", role: "Child", isPrimary: false },
  ],
  accounts: [
    { memberId: "m-alex", programCode: "AMEX_MR", accountLast4: null },
    { memberId: "m-sam", programCode: "AMEX_MR", accountLast4: null },
    { memberId: "m-sam", programCode: "MAR_BONVOY", accountLast4: "7777" },
    { memberId: "m-alex", programCode: "HH_HONORS", accountLast4: "1111" },
    { memberId: "m-alex", programCode: "HH_HONORS", accountLast4: "2222" },
  ],
  loadedAt: "2026-12-04T00:00:00.000Z",
};
const AMEX = { code: "AMEX_MR", name: "American Express Membership Rewards", domains: ["americanexpress.com"] };

maybe("extension: household member picker", () => {
  it("labels members by name and role, and picks the saved member or else the account's own", () => {
    expect(CTX.members.map(hh.memberLabel)).toEqual(["Alex (Me)", "Sam (Spouse)", "Jo (Child)"]);
    expect(hh.memberLabel({ name: "Pat", role: "Other" })).toBe("Pat");
    expect(hh.defaultMember(CTX, "m-sam").id).toBe("m-sam");
    expect(hh.defaultMember(CTX, "gone").id).toBe("m-alex");
    expect(hh.defaultMember(null, "m-sam")).toBeNull();
  });

  it("says which account of the program a capture updates, for the chosen member", () => {
    const [alex, sam, jo] = CTX.members;
    expect(hh.accountNote(CTX, sam, AMEX)).toBe("Updates Sam's account (no number).");
    expect(hh.accountNote(CTX, alex, AMEX)).toBe("Updates Alex's account (no number).");
    expect(hh.accountNote(CTX, sam, { code: "MAR_BONVOY", name: "Marriott Bonvoy" })).toBe("Updates Sam's account (…7777).");
    expect(hh.accountNote(CTX, jo, AMEX)).toBe("Jo has no American Express Membership Rewards account in PointWise yet (Alex, Sam does). Add it in PointWise first.");
    expect(hh.accountNote(CTX, alex, { code: "HH_HONORS", name: "Hilton Honors" })).toBe("Alex has 2 accounts (…1111, …2222); the page's member number decides which.");
  });

  it("every capture carries the chosen member; the greeting it sees; confirm only when asked", async () => {
    const sam = CTX.members[1];
    const p = await cap.buildPayload(AMEX, "Hi, Sam\nMembership Rewards Points\n87,654", new Date("2026-12-04T00:00:00Z"), hh.memberFields(sam));
    expect(p).toMatchObject({ program: "AMEX_MR", householdMemberId: "m-sam", householdMemberRole: "Spouse", detectedMemberName: "Sam" });
    expect(p.confirmMember).toBeUndefined();
    const c = await cap.buildPayload(AMEX, "Membership Rewards Points 87,654", new Date(), { ...hh.memberFields(sam), confirmMember: true });
    expect(c).toMatchObject({ confirmMember: true });
    expect(c.detectedMemberName).toBeUndefined();
    // no member chosen (an older setup): the payload is as before
    const none = await cap.buildPayload(AMEX, "Membership Rewards Points 87,654", new Date());
    expect(Object.keys(none).sort()).toEqual(["capturedAt", "pageHash", "program", "text"]);
  });

  it("reads a greeting's first name, and not words that only look like one", () => {
    expect(hh.detectMemberName("Good morning, Sam\nYour points")).toBe("Sam");
    expect(hh.detectMemberName("Welcome back, Alex! Your balance")).toBe("Alex");
    expect(hh.detectMemberName("Hello Jo")).toBe("Jo");
    expect(hh.detectMemberName("Welcome to American Express")).toBeNull();
    expect(hh.detectMemberName("Hi, Cardmember")).toBeNull();
    expect(hh.detectMemberName("Hi there, Sam")).toBeNull();
    expect(hh.detectMemberName("Your balance: 12,000 points")).toBeNull();
    expect(hh.detectMemberName(`${"x ".repeat(2000)}Hi, Sam`)).toBeNull();
  });

  it("keeps refresh results per member: switching member never shows or replaces another member's", () => {
    expect(hh.statusKey("m-alex", "AMEX_MR")).not.toBe(hh.statusKey("m-sam", "AMEX_MR"));
    expect(hh.statusKey(null, "AMEX_MR")).toBe("-:AMEX_MR");
  });

  it("reads the household from the server, keeping 4 characters of a number at most", async () => {
    const ok = async () => ({ ok: true, status: 200, json: async () => ({ members: [...CTX.members, { nope: 1 }], accounts: [{ memberId: "m-sam", programCode: "MAR_BONVOY", accountLast4: "MB0000007777" }] }) });
    const calls: any[] = [];
    const ctx = await hh.fetchHousehold("https://pw.example", "pw_pat_x", new Date("2026-12-04T00:00:00Z"), async (url: string, init: any) => (calls.push([url, init]), ok()));
    expect(calls[0][0]).toBe("https://pw.example/api/v1/loyalty/ingest/context");
    expect(calls[0][1].headers.authorization).toBe("Bearer pw_pat_x");
    expect(ctx.members.map((m: any) => m.id)).toEqual(["m-alex", "m-sam", "m-jo"]);
    expect(ctx.accounts).toEqual([{ memberId: "m-sam", programCode: "MAR_BONVOY", accountLast4: "7777" }]);
    expect((await hh.fetchHousehold("https://pw.example", "t", new Date(), async () => ({ ok: false, status: 401 }))).error).toMatch(/token/);
    expect((await hh.fetchHousehold("https://pw.example", "t", new Date(), async () => ({ ok: false, status: 404 }))).error).toMatch(/too old/);
    expect((await hh.fetchHousehold("https://pw.example", "t", new Date(), async () => { throw new Error("offline"); })).error).toMatch(/Could not reach/);
  });

  it("a held capture comes back as a mismatch naming the other member", async () => {
    const answer = { accepted: false, reason: "This page shows member number …4821, which is Alex's Marriott Bonvoy account, not Sam's.", mismatch: { memberId: "m-alex", memberName: "Alex", memberRole: "Me" } };
    const r = await cap.postSnapshot("https://pw.example", "t", {}, async () => ({ ok: true, status: 200, json: async () => answer }));
    expect(r).toEqual({ ok: false, message: answer.reason, mismatch: answer.mismatch });
    const saved = await cap.postSnapshot("https://pw.example", "t", {}, async () => ({ ok: true, status: 200, json: async () => ({ accepted: true, applied: 1, confirmed: 0, kept: 0, member: { name: "Sam" } }) }));
    expect(saved).toMatchObject({ ok: true, message: expect.stringMatching(/^Sent for Sam\. 1 updated/) });
  });
});

describe("server: whose page is it", () => {
  const members = [
    { id: "a", nickname: "Alex Kim", relationship: "SELF", isPrimary: true },
    { id: "s", nickname: "Sam", relationship: "SPOUSE", isPrimary: false },
    { id: "s2", nickname: "Sam", relationship: "CHILD", isPrimary: false },
  ];
  const accounts = [
    { profileId: "a", accountLast4: "4821" },
    { profileId: "s", accountLast4: "7777" },
  ];
  const base = { members, accounts, programName: "Marriott Bonvoy" };

  it("roles: Me, then the relationship", () => {
    expect(members.map(memberRole)).toEqual(["Me", "Spouse", "Child"]);
    expect(digitsMatch("004821", "4821")).toBe(true);
    expect(digitsMatch("4821", null)).toBe(false);
  });

  it("a member number that is another member's account is a mismatch; the chosen member's own number is not", () => {
    expect(memberMismatch({ ...base, selected: members[1], pageDigits: "4821" })).toMatchObject({ memberId: "a", memberName: "Alex Kim" });
    expect(memberMismatch({ ...base, selected: members[0], pageDigits: "4821" })).toBeNull();
    // a number nobody has yet: the chosen member's new account
    expect(memberMismatch({ ...base, selected: members[1], pageDigits: "9999" })).toBeNull();
    // the number decides even when the greeting disagrees
    expect(memberMismatch({ ...base, selected: members[0], pageDigits: "4821", detectedName: "Sam" })).toBeNull();
  });

  it("a greeting is a mismatch only when it is exactly one other member's first name", () => {
    expect(memberMismatch({ ...base, selected: members[1], detectedName: "Alex" })).toMatchObject({ memberId: "a" });
    expect(memberMismatch({ ...base, selected: members[0], detectedName: "Alex" })).toBeNull();
    // two members called Sam: the greeting cannot say which, so it says nothing
    expect(memberMismatch({ ...base, selected: members[0], detectedName: "Sam" })).toBeNull();
    expect(memberMismatch({ ...base, selected: members[0], detectedName: "Pat" })).toBeNull();
    expect(memberMismatch({ ...base, selected: members[0] })).toBeNull();
  });
});
