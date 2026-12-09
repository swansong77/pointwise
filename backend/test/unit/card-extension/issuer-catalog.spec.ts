import { existsSync } from "fs";
import { join } from "path";
import { ISSUER_CATALOG, issuerByCode, issuerForHost, issuerForName } from "../../../src/domain/issuer-catalog";
import { ISSUER_SITES } from "../../../src/domain/issuer-sites.generated";
import { readIssuerSites } from "../../../scripts/gen-issuer-sites";
import { ISSUER_REGISTRY } from "../../../src/seed/real-catalog.data";

/* eslint-disable @typescript-eslint/no-require-imports */
describe("issuer catalog (Cards extension)", () => {
  it("covers every bank in the registry, each with a domain, a category and a terms note", () => {
    expect(ISSUER_CATALOG.length).toBeGreaterThanOrEqual(ISSUER_REGISTRY.length);
    for (const r of ISSUER_REGISTRY) expect(issuerForName(r.name)).toBeDefined();
    for (const i of ISSUER_CATALOG) {
      expect(i.domains.length).toBeGreaterThan(0);
      expect(["BANK", "CREDIT_UNION", "CARD_COMPANY", "FINTECH"]).toContain(i.category);
      expect(i.termsNote.length).toBeGreaterThan(10);
      expect(i.code).toMatch(/^[A-Z0-9_]+$/);
    }
  });

  it("a domain belongs to one bank only, and codes are unique", () => {
    const domains = ISSUER_CATALOG.flatMap((i) => i.domains);
    expect(new Set(domains).size).toBe(domains.length);
    expect(new Set(ISSUER_CATALOG.map((i) => i.code)).size).toBe(ISSUER_CATALOG.length);
  });

  it("knows banks by name and alias, and by site (subdomains, the longest domain)", () => {
    expect(issuerForName("Amex")?.code).toBe("AMEX");
    expect(issuerForName("JPMorgan Chase")?.code).toBe("CHASE");
    expect(issuerForName("Navy Federal")?.code).toBe("NAVY_FEDERAL");
    expect(issuerForName("Comenity")?.code).toBe("BREAD");
    expect(issuerForName("Nobody Bank")).toBeUndefined();
    expect(issuerForHost("global.americanexpress.com")?.code).toBe("AMEX");
    expect(issuerForHost("www.chase.com")?.code).toBe("CHASE");
    expect(issuerForHost("onlinebanking.53.com")?.code).toBe("FIFTH_THIRD");
    expect(issuerForHost("comenity.net")?.code).toBe("BREAD");
    expect(issuerForHost("notchase.com")).toBeUndefined();
    expect(issuerByCode("amex")?.name).toBe("American Express");
  });

  it("scripted statement links are off where the terms forbid scripts or the recipe is manual-only", () => {
    expect(issuerByCode("CHASE")?.scripted).toBe(false);
    expect(issuerByCode("CAPITAL_ONE")?.scripted).toBe(false);
    expect(issuerByCode("AMEX")?.scripted).toBe(true);
    for (const s of ISSUER_SITES.filter((x) => x.prohibited || x.method === "manual")) expect(issuerByCode(s.code)?.scripted).toBe(false);
  });

  it("offers pages come from the recipes (seven banks); statements pages fall back to the account page", () => {
    expect(ISSUER_CATALOG.filter((i) => i.offersUrl).map((i) => i.code).sort()).toEqual(["AMEX", "BOA", "CAPITAL_ONE", "CHASE", "CITI", "US_BANK", "WELLS_FARGO"]);
    expect(issuerByCode("AMEX")?.statementsUrl).toMatch(/^https:\/\/global\.americanexpress\.com\//);
    expect(issuerByCode("PNC")?.statementsUrl).toBe(issuerByCode("PNC")?.creditsUrl);
    for (const i of ISSUER_CATALOG) for (const u of [i.creditsUrl, i.offersUrl, i.statementsUrl].filter(Boolean)) expect(u).toMatch(/^https:\/\//);
  });

  const recipes = join(__dirname, "../../../../benefitsync/recipes");
  (existsSync(recipes) ? it : it.skip)("the generated sites match benefitsync/recipes (run scripts/gen-issuer-sites.ts after changing a recipe)", () => {
    expect(ISSUER_SITES).toEqual(readIssuerSites(recipes));
  });

  const gen = join(__dirname, "../../../../extension-offers/src/issuers.generated.ts");
  (existsSync(gen) ? it : it.skip)("the extension's issuer list equals the catalog (run extension-offers/build.sh)", () => {
    const { extensionIssuers } = require("../../../../extension-offers/scripts/gen-issuers");
    const { ISSUERS } = require(gen);
    expect(ISSUERS).toEqual(extensionIssuers());
  });
});
