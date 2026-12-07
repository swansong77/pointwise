import { Injectable, Logger } from '@nestjs/common';
import { LoyaltyKind, Prisma } from '@prisma/client';
import { PrismaService } from '../common/prisma.service';
import { AwProgram, CATEGORIES, catalogFields, categoryOfKind, effectiveCentsPerPoint, kindFor, matchFeedProvider, MIN_NAME, normalizeName, planCatalog, readValuesFeed, searchCatalog, SearchRow, VALUES_ATTRIBUTION, VALUES_FEED_URL, VALUES_SOURCE_URL } from '../domain/aw-catalog';

export interface CatalogEntry extends SearchRow {
  /** program code, or currency code for a bank's points */
  type: 'program' | 'currency';
  kind: string;
  shortName: string | null;
  syncModes: string[];
  centsPerPoint: number;
  valueSource: 'AWARDWALLET' | 'PROGRAM';
  origin: 'POINTWISE' | 'AWARDWALLET';
}

/**
 * The program catalog (ADR-035): PointWise's registry merged with the AwardWallet catalog, searched by the
 * "Add a program" dialog, and AwardWallet's published point values.
 */
@Injectable()
export class LoyaltyCatalogService {
  private readonly log = new Logger('LoyaltyCatalog');
  constructor(private readonly prisma: PrismaService) {}

  /** Plans (and with apply, makes) the catalog import. Linked rows keep their PointWise name, value and expiry policy. */
  async importCatalog(catalog: AwProgram[], apply: boolean) {
    const [programs, currencies] = await Promise.all([
      this.prisma.loyaltyProgram.findMany({ select: { code: true, name: true, awCode: true } }),
      this.prisma.rewardCurrency.findMany({ where: { isCash: false }, select: { code: true, name: true, awCode: true } }),
    ]);
    const plan = planCatalog(catalog, programs, currencies);
    const summary = {
      catalog: catalog.length,
      linkedPrograms: plan.filter((p) => p.action === 'link-program').length,
      linkedCurrencies: plan.filter((p) => p.action === 'link-currency').length,
      created: plan.filter((p) => p.action === 'create').length,
      byCategory: Object.fromEntries(CATEGORIES.map((c) => [c.category, catalog.filter((p) => p.category === c.category).length])),
      links: plan.filter((p) => p.action !== 'create').map((p) => ({ awCode: p.aw.code, name: p.aw.displayName, code: p.code, as: p.action === 'link-currency' ? 'currency' : 'program', by: (p as { by: string }).by })),
      applied: apply,
    };
    if (!apply) return summary;
    for (const p of plan) {
      const f = catalogFields(p.aw);
      if (p.action === 'link-currency') {
        await this.prisma.rewardCurrency.update({ where: { code: p.code }, data: { awId: f.awId, awCode: f.awCode, aliases: f.aliases, domains: f.domains, popularity: f.popularity } });
      } else if (p.action === 'link-program') {
        await this.prisma.loyaltyProgram.update({ where: { code: p.code }, data: { ...f } });
      } else {
        const kind = kindFor(p.aw.category) as LoyaltyKind;
        await this.prisma.loyaltyProgram.upsert({
          where: { code: p.code },
          update: { ...f, name: f.displayName, kind },
          create: { code: p.code, name: f.displayName, kind, centsPerPoint: 1, origin: 'AWARDWALLET', policyType: 'UNKNOWN', policySource: 'AwardWallet catalog: expiry rule not captured; confirm with the program.', ...f },
        });
      }
    }
    this.log.log(`catalog import: ${summary.linkedPrograms} programs and ${summary.linkedCurrencies} currencies linked, ${summary.created} added`);
    return summary;
  }

  /**
   * Accounts typed in by hand ("future programs") whose name is now a catalog program. Dry run by default; with apply,
   * each is linked to the program and its own name cleared. Nothing is deleted and balances are untouched.
   */
  async mapAccounts(apply: boolean, userId?: string) {
    const [accounts, programs] = await Promise.all([
      this.prisma.loyaltyAccount.findMany({ where: { programId: null, currencyId: null, customName: { not: null }, ...(userId ? { userId } : {}) }, select: { id: true, customName: true } }),
      this.prisma.loyaltyProgram.findMany({ where: { isActive: true }, select: { id: true, code: true, name: true, displayName: true, shortName: true, aliases: true } }),
    ]);
    const index = new Map<string, { id: string; code: string }>();
    for (const p of programs) for (const n of [p.name, p.displayName, p.shortName, ...p.aliases]) {
      const k = n ? normalizeName(n) : '';
      if (k.length >= MIN_NAME && !index.has(k)) index.set(k, { id: p.id, code: p.code });
    }
    const matches: Array<{ accountId: string; to: string }> = [];
    let unmatched = 0;
    for (const a of accounts) {
      const hit = index.get(normalizeName(a.customName ?? ''));
      if (!hit) {
        unmatched++;
        continue;
      }
      matches.push({ accountId: a.id, to: hit.code });
      if (apply) await this.prisma.loyaltyAccount.update({ where: { id: a.id }, data: { programId: hit.id, customName: null, customKind: null } });
    }
    return { checked: accounts.length, matched: matches.length, unmatched, matches, applied: apply };
  }

  /** Stores AwardWallet's published values on the matching programs and currencies. */
  async applyValues(json: unknown, now = new Date()) {
    const feed = readValuesFeed(json);
    const [programs, currencies] = await Promise.all([
      this.prisma.loyaltyProgram.findMany({ where: { awCode: { not: null } }, select: { id: true, awCode: true, displayName: true, name: true, aliases: true } }),
      this.prisma.rewardCurrency.findMany({ where: { awCode: { not: null } }, select: { id: true, awCode: true, name: true, aliases: true } }),
    ]);
    const rows = [
      ...programs.map((p) => ({ awCode: p.awCode as string, displayName: p.displayName ?? p.name, aliases: p.aliases, ref: { t: 'p' as const, id: p.id } })),
      ...currencies.map((c) => ({ awCode: c.awCode as string, displayName: c.name, aliases: c.aliases, ref: { t: 'c' as const, id: c.id } })),
    ];
    let matched = 0;
    const missing: string[] = [];
    for (const v of feed.values) {
      const code = matchFeedProvider(v.provider, rows);
      const targets = rows.filter((r) => r.awCode === code);
      if (!code || !targets.length) {
        missing.push(v.provider);
        continue;
      }
      matched++;
      for (const t of targets) {
        const data = { awValueCents: new Prisma.Decimal(v.cents.toFixed(3)), awValueAt: now };
        if (t.ref.t === 'p') await this.prisma.loyaltyProgram.update({ where: { id: t.ref.id }, data });
        else await this.prisma.rewardCurrency.update({ where: { id: t.ref.id }, data });
      }
    }
    return { providers: feed.values.length, matched, missing, generatedAt: feed.generatedAt };
  }

  /** Weekly: fetches the values feed (free, no key). AW_VALUES_DISABLED=true turns it off. */
  async refreshValues(now = new Date(), fetchImpl: typeof fetch = fetch): Promise<number> {
    if (process.env.AW_VALUES_DISABLED === 'true') return 0;
    try {
      const res = await fetchImpl(process.env.AW_VALUES_URL || VALUES_FEED_URL, { headers: { accept: 'application/json', 'user-agent': 'PointWise (self-hosted)' }, signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const out = await this.applyValues(await res.json(), now);
      return out.matched;
    } catch (e) {
      this.log.warn(`point values feed: ${(e as Error).message}`);
      return 0;
    }
  }

  private async entries(): Promise<CatalogEntry[]> {
    const [programs, currencies] = await Promise.all([
      this.prisma.loyaltyProgram.findMany({ where: { isActive: true } }),
      this.prisma.rewardCurrency.findMany({ where: { isCash: false } }),
    ]);
    const val = (aw: Prisma.Decimal | null, own: Prisma.Decimal) => {
      const v = effectiveCentsPerPoint({ awardWallet: aw == null ? null : Number(aw), program: Number(own) });
      return { centsPerPoint: v.cents, valueSource: v.source as 'AWARDWALLET' | 'PROGRAM' };
    };
    return [
      ...programs.map((p) => ({
        type: 'program' as const,
        code: p.code,
        name: p.displayName ?? p.name,
        shortName: p.shortName,
        kind: p.kind,
        category: categoryOfKind(p.kind),
        aliases: p.displayName && p.displayName !== p.name ? [p.name, ...p.aliases] : p.aliases,
        domains: p.domains,
        popularity: p.popularity,
        syncModes: p.syncModes,
        origin: p.origin,
        ...val(p.awValueCents, p.centsPerPoint),
      })),
      ...currencies.map((c) => ({
        type: 'currency' as const,
        code: c.code,
        name: c.name,
        shortName: null,
        kind: 'CARD_REWARDS',
        category: 'Credit Cards' as const,
        aliases: c.aliases,
        domains: c.domains,
        popularity: c.popularity,
        syncModes: [],
        origin: (c.awCode ? 'AWARDWALLET' : 'POINTWISE') as 'POINTWISE' | 'AWARDWALLET',
        ...val(c.awValueCents, c.centsPerPoint),
      })),
    ];
  }

  /** The "Add a program" dialog: search, one category, the popular grid, and the count per category. */
  async catalog(q = '', category?: string, limit = 60) {
    const all = await this.entries();
    const counts = Object.fromEntries(CATEGORIES.map((c) => [c.category, 0]));
    for (const e of all) counts[e.category] = (counts[e.category] ?? 0) + 1;
    const scoped = category ? all.filter((e) => e.category === category) : all;
    const results = searchCatalog(scoped, q, Math.min(Math.max(limit, 1), 200));
    const popular = [...all].filter((e) => e.popularity > 0).sort((a, b) => b.popularity - a.popularity).slice(0, 24);
    return {
      total: all.length,
      categories: CATEGORIES.map((c) => ({ category: c.category, label: c.label, count: counts[c.category] ?? 0 })),
      results,
      popular,
      attribution: { text: VALUES_ATTRIBUTION, url: VALUES_SOURCE_URL },
    };
  }
}
