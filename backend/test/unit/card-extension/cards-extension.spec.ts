import { existsSync } from "fs";
import { join } from "path";

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
// The Cards extension lives outside backend/: this suite runs in a full checkout and skips inside the backend container.
const dir = join(__dirname, "../../../../extension-offers/src");
const present = existsSync(join(dir, "view-model.ts"));
const cap: any = present ? require(join(dir, "capture")) : {};
const st: any = present ? require(join(dir, "statements")) : {};
const hh: any = present ? require(join(dir, "household")) : {};
const vm: any = present ? require(join(dir, "view-model")) : {};
const ISSUERS: any[] = present ? require(join(dir, "issuers.generated")).ISSUERS : [];
const maybe = present ? describe : describe.skip;

const NOW = new Date("2026-12-05T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();
const members = [
  { id: "m-alex", name: "Alex", role: "Me", isPrimary: true },
  { id: "m-sam", name: "Sam", role: "Spouse", isPrimary: false },
];
const BANKS = ["AMEX", "CHASE", "CITI", "CAPITAL_ONE", "BOA", "WELLS_FARGO", "US_BANK", "BARCLAYS", "DISCOVER", "PENFED", "NAVY_FEDERAL", "BILT", "ALLIANT", "PNC", "TD_BANK", "SYNCHRONY", "BECU", "ROBINHOOD", "GOLDMAN_SACHS", "ELAN"];
/** 40 cards: 20 banks × 2 members; every third card has a recent statement, every fifth needs review */
const cards = BANKS.flatMap((code, i) =>
  members.map((m, j) => {
    const n = i * 2 + j;
    return {
      walletCardId: `wc-${n}`,
      memberId: m.id,
      name: `${code.replace(/_/g, " ")} Card ${n}`,
      issuerCode: code,
      issuerName: code,
      lastFour: String(10000 + n).slice(code === "AMEX" ? -5 : -4),
      lastStatement: n % 3 === 0 ? { periodStart: daysAgo(40), periodEnd: daysAgo(n % 2 ? 60 : 10), importedAt: daysAgo(5) } : null,
      credits: n % 4 === 0 ? [{ benefitId: `b-${n}`, name: "Dining Credit", usedCents: 5000, amountCents: 12000 }] : [],
      offerAccountId: null,
      needsReview: n % 5 === 0 ? 1 : 0,
    };
  }),
);
const ctx = { members, cards, loadedAt: NOW.toISOString() };

maybe("Cards extension: issuers and pages", () => {
  it("has the whole catalog, and finds the bank of a tab (subdomains, https only)", () => {
    expect(ISSUERS.length).toBeGreaterThanOrEqual(39);
    expect(cap.checkPage("https://global.americanexpress.com/activity/statements", ISSUERS)).toMatchObject({ ok: true, issuer: { code: "AMEX" } });
    expect(cap.checkPage("https://secure.chase.com/web/auth/dashboard", ISSUERS)).toMatchObject({ ok: true, issuer: { code: "CHASE", scripted: false } });
    expect(cap.checkPage("http://www.chase.com/", ISSUERS).ok).toBe(false);
    expect(cap.checkPage("https://example.org/", ISSUERS).ok).toBe(false);
    expect(cap.checkPage(undefined, ISSUERS).ok).toBe(false);
    expect(vm.detectIssuer("https://www.navyfederal.org/x", ISSUERS)).toMatchObject({ kind: "issuer", issuer: { code: "NAVY_FEDERAL" } });
    expect(vm.detectIssuer("https://unknown-bank.example/", ISSUERS)).toEqual({ kind: "unknown", host: "unknown-bank.example" });
    expect(vm.detectIssuer("chrome://newtab", ISSUERS)).toEqual({ kind: "none" });
  });

  it("masks card numbers to 5 digits at most, everywhere", () => {
    expect(cap.lastDigits("4111 1111 1111 1234")).toBe("11234");
    expect(cap.lastDigits("1234")).toBe("1234");
    expect(cap.lastDigits(null)).toBeNull();
    const c = hh.cleanCard({ walletCardId: "x", memberId: "m-alex", name: "Card", lastFour: "371400000012345", issuerCode: "AMEX", issuerName: "Amex", credits: [{ benefitId: "b", name: "C", usedCents: 1, amountCents: 2 }, { nope: 1 }], extra: "dropped" });
    expect(c.lastFour).toBe("12345");
    expect(c.credits).toHaveLength(1);
    expect(c).not.toHaveProperty("extra");
    expect(hh.cleanCard({ name: "no id" })).toBeNull();
  });

  it("reads the household from the member's server, and says what went wrong", async () => {
    const ok = async () => ({ ok: true, status: 200, json: async () => ({ members, cards: [...cards.slice(0, 2), { bad: true }] }) });
    const r = await hh.fetchContext("https://pw.example", "pw_pat_x", NOW, ok as any);
    expect(r.members).toHaveLength(2);
    expect(r.cards).toHaveLength(2);
    expect((await hh.fetchContext("https://pw.example", "t", NOW, (async () => ({ ok: false, status: 401 })) as any)).error).toMatch(/token/);
    expect((await hh.fetchContext("https://pw.example", "t", NOW, (async () => ({ ok: false, status: 404 })) as any)).error).toMatch(/too old/);
    expect((await hh.fetchContext("https://pw.example", "t", NOW, (async () => { throw new Error("x"); }) as any)).error).toMatch(/reach/);
  });
});

maybe("Cards extension: statements", () => {
  const amex = () => ISSUERS.find((i) => i.code === "AMEX");

  it("knows a statement file by name, address or type", () => {
    expect(st.statementFormat({ name: "Statement_Nov_2026.PDF" })).toBe("pdf");
    expect(st.statementFormat({ name: "activity.qfx" })).toBe("ofx");
    expect(st.statementFormat({ mime: "text/csv; charset=utf-8" })).toBe("csv");
    expect(st.statementFormat({ url: "https://x.example/d/stmt.ofx?id=1" })).toBe("ofx");
    expect(st.statementFormat({ name: "photo.png", mime: "image/png" })).toBeNull();
  });

  it("a download is the bank's statement only when it comes from the bank's site and is a statement file", () => {
    const base = { url: "https://global.americanexpress.com/api/statements/123", mime: "application/pdf" };
    expect(st.isStatementDownload(base, amex())).toBe(true);
    expect(st.isStatementDownload({ url: "blob:https://global.americanexpress.com/uuid", referrer: "https://global.americanexpress.com/activity", filename: "/Users/x/Downloads/Statement.pdf" }, amex())).toBe(true);
    expect(st.isStatementDownload({ ...base, url: "https://evil.example/s.pdf" }, amex())).toBe(false);
    expect(st.isStatementDownload({ ...base, mime: "application/zip", filename: "x.zip" }, amex())).toBe(false);
    expect(st.canRefetch("https://global.americanexpress.com/x.pdf")).toBe(true);
    expect(st.canRefetch("blob:https://global.americanexpress.com/uuid")).toBe(false);
    expect(st.canRefetch("http://insecure.example/x.pdf")).toBe(false);
  });

  it("ranks statement links newest first and drops settings and help links", () => {
    const links = [
      { href: "https://bank.example/statements/2026-09-30.pdf", label: "September 2026 statement" },
      { href: "https://bank.example/statements/view?id=11", label: "Statement Nov 30, 2026 (PDF)" },
      { href: "https://bank.example/statements/view?id=10", label: "Statement Oct 31, 2026 (PDF)" },
      { href: "https://bank.example/paperless", label: "Go paperless: statement settings" },
      { href: "https://bank.example/help/statements", label: "Statements help" },
      { href: "https://bank.example/export.qfx", label: "Download for Quicken" },
      { href: "https://bank.example/statements/2027-06-30.pdf", label: "Statement June 2027" },
    ];
    const r = st.rankStatementLinks(links, NOW);
    expect(r[0].label).toBe("Statement Nov 30, 2026 (PDF)");
    expect(r.map((x: any) => x.label)).not.toEqual(expect.arrayContaining(["Go paperless: statement settings", "Statements help"]));
    expect(r.length).toBeLessThanOrEqual(5);
    // a future date is not a past statement: it does not jump the queue
    expect(r.findIndex((x: any) => x.label === "Statement June 2027")).toBeGreaterThan(0);
    expect(st.newestDate("Statement 11/30/2026 and 10/31/2026")).toBe(Date.UTC(2026, 10, 30));
    expect(st.newestDate("no date here")).toBeNull();
  });

  it("names fetched files with the right extension, and keeps previews per member and bank", () => {
    expect(st.fileNameFor('Nov "2026".pdf', "https://b.example/x", "pdf")).toBe("Nov _2026_.pdf");
    expect(st.fileNameFor(undefined, "https://b.example/statements/view", "ofx")).toBe("view.ofx");
    expect(st.fileNameFor("", "https://b.example/s/2026-11.pdf", null)).toBe("2026-11.pdf");
    expect(st.pendingKey("m-alex", "AMEX")).not.toBe(st.pendingKey("m-sam", "AMEX"));
    expect(st.pendingKey(null, "AMEX")).toBe("-:AMEX");
    expect(st.watchActive({ until: NOW.getTime() + 1 }, NOW.getTime())).toBe(true);
    expect(st.watchActive({ until: NOW.getTime() - 1 }, NOW.getTime())).toBe(false);
    expect(Array.from(st.base64ToBytes(Buffer.from("%PDF-").toString("base64")))).toEqual([37, 80, 68, 70, 45]);
  });
});

maybe("Cards extension: the card list (40 cards, 2 members)", () => {
  const alex = members[0];
  const sam = members[1];
  const list = (filter = { category: "ALL", query: "" }, member = alex, tabUrl?: string, outcomes?: Record<string, string>) => vm.cardRows({ issuers: ISSUERS, ctx, member, filter, tabUrl, now: NOW, outcomes });
  const all = (l: any) => [...l.onTab, ...l.mine.flatMap((g: any) => g.rows)];

  it("shows only the chosen member's cards, grouped by bank, and the other banks folded below", () => {
    const l = list();
    expect(all(l)).toHaveLength(20);
    expect(all(l).every((r: any) => r.card.memberId === "m-alex")).toBe(true);
    expect(all(list(undefined, sam)).every((r: any) => r.card.memberId === "m-sam")).toBe(true);
    expect(l.mine.map((g: any) => g.label)).toEqual([...l.mine.map((g: any) => g.label)].sort((a: string, b: string) => a.localeCompare(b)));
    expect(l.others.every((r: any) => !r.card)).toBe(true);
    expect(l.others.length).toBe(ISSUERS.length - 20);
    expect(l.counts.ALL).toBe(20);
  });

  it("puts the open tab's bank first, whatever the filters", () => {
    const l = list({ category: "CREDIT_UNION", query: "" }, alex, "https://global.americanexpress.com/dashboard");
    expect(l.onTab.map((r: any) => r.issuer.code)).toEqual(["AMEX"]);
    expect(l.onTab[0].badge).toEqual({ kind: "detected", label: "Detected" });
    expect(l.mine.every((g: any) => g.category === "CREDIT_UNION")).toBe(true);
  });

  it("filters by bank kind and by search (name, bank, alias, domain, last digits)", () => {
    expect(all(list({ category: "CREDIT_UNION", query: "" })).map((r: any) => r.issuer.code).sort()).toEqual(["ALLIANT", "BECU", "NAVY_FEDERAL", "PENFED"]);
    expect(all(list({ category: "ALL", query: "navyfederal.org" })).map((r: any) => r.issuer.code)).toEqual(["NAVY_FEDERAL"]);
    expect(all(list({ category: "ALL", query: "comenity" }))).toHaveLength(0);
    expect(list({ category: "ALL", query: "comenity" }).others.map((r: any) => r.issuer.code)).toEqual(["BREAD"]);
    expect(all(list({ category: "ALL", query: "0004" })).map((r: any) => r.key)).toEqual(["wc-4"]);
    expect(list({ category: "ALL", query: "amex" }).counts.ALL).toBe(1);
  });

  it("gives each card one status badge, most urgent first, and masks numbers", () => {
    const rows = all(list(undefined, alex, undefined, { "wc-2": "DUPLICATE" }));
    const badge = (k: string) => rows.find((r: any) => r.key === k).badge.kind;
    expect(badge("wc-0")).toBe("review");
    expect(badge("wc-2")).toBe("duplicate");
    expect(badge("wc-6")).toBe("imported");
    expect(badge("wc-4")).toBe("never");
    expect(vm.statusBadge({ ...cards[3], needsReview: 0, lastStatement: { periodStart: null, periodEnd: daysAgo(60), importedAt: daysAgo(5) } }, NOW).kind).toBe("stale");
    for (const r of rows) expect((r.last ?? "").replace(/\D/g, "").length).toBeLessThanOrEqual(5);
    expect(rows.find((r: any) => r.key === "wc-0").credits).toBe("$50 of $120 credits used");
  });

  it("describes statement periods", () => {
    expect(vm.periodText({ start: "2026-11-01T00:00:00Z", end: "2026-11-30T00:00:00Z" })).toBe("Nov 1 – Nov 30, 2026");
    expect(vm.periodText(null)).toBe("dates not shown");
    expect(vm.periodText({ end: "2026-11-30T00:00:00Z" })).toBe("to Nov 30, 2026");
  });
});

maybe("Cards panel: what a credits save reports", () => {
  it("counts every kind of change, not just credit updates", () => {
    expect(vm.savedMessage({ created: 1, updated: 4, upToDate: 3, statuses: 1, memberships: 1, trackers: 1, skipped: 1 })).toBe("Saved: 1 credit added, 4 credits updated, 1 status, 1 lounge membership, 1 spend tracker, 3 already up to date, 1 skipped.");
    expect(vm.savedMessage({ upToDate: 13 })).toBe("Nothing new to save (13 already up to date).");
    expect(vm.savedMessage({})).toBe("Nothing new to save.");
  });
});
