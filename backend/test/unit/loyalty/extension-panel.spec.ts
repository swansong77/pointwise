import { existsSync } from "fs";
import { join } from "path";

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
// The extension lives outside backend/: this suite runs in a full checkout and skips inside the backend container.
const dir = join(__dirname, "../../../../extension/src");
const present = existsSync(join(dir, "view-model.ts"));
const vm: any = present ? require(join(dir, "view-model")) : {};
const sv: any = present ? require(join(dir, "servers")) : {};
const hh: any = present ? require(join(dir, "household")) : {};
const cap: any = present ? require(join(dir, "capture")) : {};
const PROGRAMS: any[] = present ? require(join(dir, "programs.generated")).PROGRAMS : [];
const maybe = present ? describe : describe.skip;

const NOW = new Date("2026-12-04T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();
const members = [
  { id: "m-alex", name: "Alex", role: "Me", isPrimary: true },
  { id: "m-sam", name: "Sam", role: "Spouse", isPrimary: false },
];
/** Synthetic household: an airline by currency alias, a hotel, a bank, a custom program, and Sam's own accounts. */
const CTX = {
  members,
  accounts: [
    { accountId: "a-f9", memberId: "m-alex", programCode: "F9_FRONTIER", name: "Frontier Miles", category: "AIRLINE", unit: "miles", accountLast4: "4321", balance: 12_500, lastObservedAt: daysAgo(2), needsReview: 0 },
    { accountId: "a-hh", memberId: "m-alex", programCode: "HH_HONORS", name: "Hilton Honors", category: "HOTEL", unit: "points", accountLast4: null, balance: 90_000, lastObservedAt: daysAgo(60), needsReview: 0 },
    { accountId: "a-mr", memberId: "m-alex", programCode: "AMEX_MR", name: "American Express Membership Rewards", category: "BANK", unit: "points", accountLast4: null, balance: 1_000, lastObservedAt: null, needsReview: 2 },
    { accountId: "a-cb", memberId: "m-alex", programCode: null, name: "Corner Bakery Club", category: "OTHER", unit: "points", custom: true, accountLast4: null, balance: 7, lastObservedAt: null },
    { accountId: "a-ke", memberId: "m-sam", programCode: "KE_SKYPASS", name: "Korean Air SKYPASS", category: "AIRLINE", unit: "miles", custom: true, accountLast4: "1234", balance: 50_000, lastObservedAt: daysAgo(1) },
  ],
  loadedAt: NOW.toISOString(),
};
const alex = members[0];
const sam = members[1];
const list = (over: any = {}) => vm.programRows({ programs: PROGRAMS, ctx: CTX, member: alex, filter: { category: "ALL", query: "" }, now: NOW, ...over });
const names = (groups: any[]) => groups.flatMap((g) => g.rows.map((r: any) => r.name));

maybe("extension: program matching across the catalog", () => {
  it("recognises sites in every category, subdomains included; the longest domain wins", () => {
    const host = (h: string) => cap.programForHost(h, PROGRAMS)?.code ?? null;
    expect(host("www.aa.com")).toBe("AA_AADVANTAGE");
    expect(host("www.flyfrontier.com")).toBe("F9_FRONTIER");
    expect(host("www.koreanair.com")).toBe("KE_SKYPASS");
    expect(host("www.hyatt.com")).toBe("WOH_HYATT");
    expect(host("global.americanexpress.com")).toBe("AMEX_MR");
    expect(host("home.penfed.org")).toBe("PENFED_POINTS");
    expect(host("www.rakuten.com")).toBe("RAKUTEN");
    expect(host("all.accor.com")).toBe("ACCOR_ALL");
    expect(host("www.alaskaair.com")).toBe("AS_MILEAGEPLAN");
    expect(host("example.org")).toBeNull();
  });

  it("a member's account counts as the program under any of its codes (FRONTIER_MILES is Frontier)", () => {
    const f9 = PROGRAMS.find((p) => p.code === "F9_FRONTIER");
    expect(hh.isOf({ programCode: "FRONTIER_MILES" }, f9)).toBe(true);
    expect(hh.isOf({ programCode: "F9_FRONTIER" }, f9)).toBe(true);
    expect(hh.isOf({ programCode: null }, f9)).toBe(false);
    expect(hh.accountsOf(CTX, alex, f9).map((a: any) => a.accountId)).toEqual(["a-f9"]);
    expect(hh.accountsOf(CTX, sam, f9)).toEqual([]);
  });

  it("reads the household's accounts with their catalog details, 4 characters of a number at most", async () => {
    const body = { members, accounts: [{ accountId: "a-1", memberId: "m-sam", programCode: null, name: "Korean Air SKYPASS", category: "AIRLINE", unit: "miles", custom: true, accountLast4: "KE00001234", balance: 5, lastObservedAt: null, lastSource: null, needsReview: 1, extra: "dropped" }] };
    const ctx = await hh.fetchHousehold("https://pw.example", "pw_pat_x", NOW, async () => ({ ok: true, status: 200, json: async () => body }));
    expect(ctx.accounts).toEqual([{ accountId: "a-1", memberId: "m-sam", programCode: null, name: "Korean Air SKYPASS", category: "AIRLINE", unit: "miles", custom: true, accountLast4: "1234", balance: 5, lastObservedAt: null, lastSource: null, needsReview: 1 }]);
  });
});

maybe("extension: what the open tab is", () => {
  it("a program's site, with the member's accounts of it", () => {
    const m = vm.detectForTab("https://www.flyfrontier.com/myfrontier/my-account/", PROGRAMS, [], CTX, alex);
    expect(m.kind).toBe("program");
    expect(m.program.code).toBe("F9_FRONTIER");
    expect(m.accounts.map((a: any) => a.accountId)).toEqual(["a-f9"]);
    // Sam has no Frontier account: the program, with none of hers
    expect(vm.detectForTab("https://www.flyfrontier.com/", PROGRAMS, [], CTX, sam).accounts).toEqual([]);
  });

  it("a custom account PointWise matched by name is found on its program's site", () => {
    const m = vm.detectForTab("https://www.koreanair.com/skypass", PROGRAMS, [], CTX, sam);
    expect(m).toMatchObject({ kind: "program", program: { code: "KE_SKYPASS" } });
    expect(m.accounts[0].accountId).toBe("a-ke");
  });

  it("an unknown site can be linked to a custom account; the link is the member's, by host only", () => {
    expect(vm.detectForTab("https://rewards.cornerbakery.example/me", PROGRAMS, [], CTX, alex)).toEqual({ kind: "unknown", host: "rewards.cornerbakery.example" });
    const links = [{ host: vm.linkHost("www.cornerbakery.example"), accountId: "a-cb", name: "Corner Bakery Club", memberId: "m-alex" }];
    expect(links[0].host).toBe("cornerbakery.example");
    const m = vm.detectForTab("https://rewards.cornerbakery.example/me", PROGRAMS, links, CTX, alex);
    expect(m).toMatchObject({ kind: "linked", program: { code: "CUSTOM", domains: ["cornerbakery.example"], tuned: false }, accounts: [{ accountId: "a-cb" }] });
    // another member's link does not apply
    expect(vm.detectForTab("https://rewards.cornerbakery.example/me", PROGRAMS, links, CTX, sam).kind).toBe("unknown");
  });

  it("nothing to capture on http, browser or blank pages", () => {
    for (const u of [undefined, "chrome://extensions", "about:blank", "http://www.aa.com/", "not a url"]) expect(vm.detectForTab(u, PROGRAMS, [], CTX, alex)).toEqual({ kind: "none" });
  });
});

maybe("extension: the program list", () => {
  it("the member's accounts by category, each with a status; the rest of the catalog apart", () => {
    const l = list();
    expect(l.mine.map((g: any) => g.label)).toEqual(["Airlines", "Hotels", "Bank rewards", "Other"]);
    const row = (n: string) => l.mine.flatMap((g: any) => g.rows).find((r: any) => r.name === n);
    expect(row("Frontier Miles")).toMatchObject({ last4: "4321", balance: 12_500, unit: "miles", chip: { kind: "synced", label: "Synced 2 d ago" }, refresh: "auto" });
    expect(row("Hilton Honors").chip).toEqual({ kind: "stale", label: "Read 60 d ago" });
    expect(row("American Express Membership Rewards").chip).toEqual({ kind: "review", label: "Needs review" });
    expect(row("Corner Bakery Club")).toMatchObject({ chip: { kind: "never" }, refresh: "none" });
    expect(row("Chase Ultimate Rewards")).toBeUndefined();
    // Chase is in the catalog, by hand only (its terms forbid scripts)
    expect(l.others.flatMap((g: any) => g.rows).find((r: any) => r.program.code === "CHASE_UR")).toMatchObject({ refresh: "hand", chip: { kind: "no-account" } });
    expect(names(l.others)).not.toContain("Frontier Miles");
    expect(l.counts).toEqual({ ALL: 4, AIRLINE: 1, HOTEL: 1, BANK: 1, OTHER: 1 });
  });

  it("only the chosen member's accounts: Sam sees hers, never Alex's", () => {
    const l = list({ member: sam });
    expect(names(l.mine)).toEqual(["Korean Air SKYPASS"]);
    expect(l.mine[0].rows[0].last4).toBe("1234");
  });

  it("the open tab's program comes first, whatever the filters", () => {
    const l = list({ tabUrl: "https://www.hilton.com/en/hilton-honors/guest/my-account/", filter: { category: "AIRLINE", query: "frontier" } });
    expect(l.onTab.map((r: any) => [r.name, r.chip.kind])).toEqual([["Hilton Honors", "on-tab"]]);
    expect(names(l.mine)).toEqual(["Frontier Miles"]);
    // a program the member has no account of is on the tab too
    expect(list({ tabUrl: "https://www.united.com/en/us/myunited" }).onTab.map((r: any) => r.name)).toEqual(["United MileagePlus"]);
  });

  it("category chips and search (name, code, alias or site) filter the list", () => {
    expect(names(list({ filter: { category: "HOTEL", query: "" } }).mine)).toEqual(["Hilton Honors"]);
    expect(names(list({ filter: { category: "ALL", query: "frontier_miles" } }).mine)).toEqual(["Frontier Miles"]);
    expect(names(list({ filter: { category: "ALL", query: "hilton.com" } }).mine)).toEqual(["Hilton Honors"]);
    expect(names(list({ filter: { category: "ALL", query: "4321" } }).mine)).toEqual(["Frontier Miles"]);
    const hotels = list({ filter: { category: "HOTEL", query: "" } });
    expect(hotels.others.every((g: any) => g.category === "HOTEL")).toBe(true);
    expect(list({ filter: { category: "ALL", query: "zzzz" } }).mine).toEqual([]);
  });

  it("a large household (60 accounts) renders in category groups, sorted, each row's number cut to 4 characters", () => {
    const big = { members, accounts: PROGRAMS.slice(0, 60).map((p, i) => ({ accountId: `x${i}`, memberId: "m-alex", programCode: p.code, name: p.name, category: p.category, unit: p.unit, accountLast4: `ACCT-0000${i}99`, balance: i * 1000, lastObservedAt: daysAgo(i % 40) })), loadedAt: NOW.toISOString() };
    const t0 = Date.now();
    const l = vm.programRows({ programs: PROGRAMS, ctx: big, member: alex, filter: { category: "ALL", query: "" }, now: NOW });
    expect(Date.now() - t0).toBeLessThan(200);
    const rows = l.mine.flatMap((g: any) => g.rows);
    expect(rows).toHaveLength(60);
    for (const g of l.mine) expect(g.rows.map((r: any) => r.name)).toEqual([...g.rows.map((r: any) => r.name)].sort((a: string, b: string) => a.localeCompare(b)));
    expect(rows.every((r: any) => r.last4.length <= 4)).toBe(true);
    expect(l.counts.ALL).toBe(60);
  });

  it("status chips: on this tab, review, synced, out of date, never read, no account", () => {
    expect(vm.statusChip(undefined, NOW, true).kind).toBe("on-tab");
    expect(vm.statusChip(undefined, NOW).kind).toBe("no-account");
    expect(vm.statusChip({ needsReview: 1, lastObservedAt: daysAgo(1) }, NOW).kind).toBe("review");
    expect(vm.statusChip({ lastObservedAt: NOW.toISOString() }, NOW).label).toBe("Synced today");
    expect(vm.statusChip({ lastObservedAt: daysAgo(31) }, NOW).kind).toBe("stale");
    expect(vm.statusChip({ lastObservedAt: null }, NOW).kind).toBe("never");
    expect(vm.balanceText({ balance: 54_321, unit: "miles" })).toBe("54,321 miles");
    expect(vm.balanceText({ balance: null, unit: "points" })).toBe("—");
  });
});

maybe("extension: PointWise addresses (Tailscale, then LAN)", () => {
  it("keeps valid addresses, in order, without duplicates; an older single address still works", () => {
    expect(sv.cleanServers(["https://home.tail0000.ts.net/x", "http://192.168.1.20:3000", "http://8.8.8.8", "https://home.tail0000.ts.net", 7])).toEqual(["https://home.tail0000.ts.net", "http://192.168.1.20:3000"]);
    expect(sv.serversFrom({ server: "https://pw.example" })).toEqual(["https://pw.example"]);
    expect(sv.serversFrom({ servers: [], server: "https://pw.example" })).toEqual(["https://pw.example"]);
    expect(sv.serversFrom({})).toEqual([]);
  });

  it("uses the first address that answers, falling back to the next", async () => {
    const tried: string[] = [];
    const down = new Set(["https://home.tail0000.ts.net"]);
    const f = async (url: string) => {
      tried.push(url);
      if ([...down].some((d) => url.startsWith(d))) throw new Error("unreachable");
      return { ok: true, status: 200 };
    };
    expect(await sv.pickServer(["https://home.tail0000.ts.net", "http://192.168.1.20:3000"], f)).toBe("http://192.168.1.20:3000");
    expect(tried).toEqual(["https://home.tail0000.ts.net/api/v1/health", "http://192.168.1.20:3000/api/v1/health"]);
    down.clear();
    expect(await sv.pickServer(["https://home.tail0000.ts.net", "http://192.168.1.20:3000"], f)).toBe("https://home.tail0000.ts.net");
    expect(await sv.pickServer([], f)).toBeNull();
  });

  it("an address that never answers is given up after the timeout", async () => {
    const hang = (_u: string, init: any) => new Promise((_r, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))));
    expect(await sv.pickServer(["https://slow.example"], hang, 20)).toBeNull();
  });

  it("warns for plain http on the network, not for this computer", () => {
    expect(cap.isPlainHttp("http://192.168.1.20:3000")).toBe(true);
    expect(cap.isPlainHttp("http://localhost:3000")).toBe(false);
    expect(cap.isPlainHttp("https://home.tail0000.ts.net")).toBe(false);
  });
});

maybe("extension: a capture says what was read and when it needs review", () => {
  it("a partial reading comes back as review, with the fields; nothing saved", async () => {
    const answer = { accepted: false, review: true, reason: "Only part of the page could be read.", parsed: [{ field: "balance", value: 5, confidence: 60 }] };
    const r = await cap.postSnapshot("https://pw.example", "pw_pat_x", { program: "KE_SKYPASS", text: "x", pageHash: "h", capturedAt: NOW.toISOString() }, async () => ({ ok: true, status: 200, json: async () => answer }));
    expect(r).toEqual({ ok: false, review: true, message: answer.reason, parsed: answer.parsed });
  });

  it("the member's values and the account go with the capture", async () => {
    const p = await cap.buildPayload({ code: "CUSTOM", name: "Corner Bakery Club", domains: ["cornerbakery.example"] }, "Corner Bakery Club 37 points", NOW, { householdMemberId: "m-alex", householdMemberRole: "Me", accountId: "a-cb" });
    expect(p).toMatchObject({ program: "CUSTOM", householdMemberId: "m-alex", accountId: "a-cb" });
  });
});
