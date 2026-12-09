import { readdirSync, statSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { ADMIN_NAV, allPages, locate, NAV, SECTIONS, sectionLabel, visibleSections } from '../src/lib/nav';
import { STUBS } from '../src/lib/stubs';

const APP = path.resolve(__dirname, '../src/app/(app)');

/** Every page route under (app), as an address ("/offers/plan"); dynamic segments stay as "[id]". */
function routes(dir = APP, base = ''): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (!statSync(full).isDirectory()) continue;
    const here = `${base}/${name}`;
    if (readdirSync(full).includes('page.tsx')) out.push(here);
    out.push(...routes(full, here));
  }
  return out;
}

describe('section navigation', () => {
  it('keeps the sidebar to nine sections (down from 32 links)', () => {
    expect(visibleSections(false)).toHaveLength(9);
    expect(visibleSections(true)).toHaveLength(9);
  });

  it('puts every page in a section (member pages and detail pages aside)', () => {
    const orphans = routes()
      .filter((r) => !r.startsWith('/my') && !r.includes('['))
      .filter((r) => !locate(r));
    expect(orphans).toEqual([]);
  });

  it('links only to pages that exist', () => {
    const known = new Set(routes());
    const missing = allPages(true)
      .map((p) => p.href.split(/[?#]/)[0])
      .filter((h) => !known.has(h));
    expect(missing).toEqual([]);
  });

  it('has zero coming-soon stubs in navigation and STUBS', () => {
    const stubs = SECTIONS.flatMap((s) => s.tabs.flatMap((t) => [t, ...(t.children ?? [])])).filter((t) => t.stub).map((t) => t.href);
    expect(stubs).toEqual([]);
    expect(Object.keys(STUBS)).toEqual([]);
  });

  it('labels every page uniquely for search', () => {
    const labels = allPages(true).map((p) => p.label);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('finds the section, tab and sub-link for an address', () => {
    expect(locate('/offers/inventory')).toMatchObject({ section: { id: 'cards' }, tab: { href: '/offers' }, child: { href: '/offers/inventory', label: 'Inventory & Market' } });
    expect(locate('/merchants')).toMatchObject({ section: { id: 'cards' }, tab: { href: '/offers' }, child: { href: '/offers/inventory' } });
    expect(locate('/cards/annual-fees')).toMatchObject({ section: { id: 'cards' }, tab: { href: '/cards/annual-fees', label: 'Annual Fees' } });
    expect(locate('/wallet/abc')).toMatchObject({ section: { id: 'cards' }, tab: { href: '/wallet' } });
    expect(locate('/categories/dining')?.section.id).toBe('cards');
    expect(locate('/offers/household')?.section.id).toBe('household');
    expect(locate('/offers/plan')?.section.id).toBe('planning');
    expect(locate('/dashboard')?.section.id).toBe('home');
    expect(locate('/cashback')?.section.id).toBe('loyalty');
  });

  it('uses ?tab= to tell apart pages that share an address', () => {
    expect(locate('/loyalty', 'tab=status')?.tab?.label).toBe('Status & Memberships');
    expect(locate('/loyalty', 'tab=award')?.section.id).toBe('planning');
    expect(locate('/loyalty', '')?.tab?.label).toBe('Accounts');
    expect(locate('/loyalty', 'tab=overview')?.tab?.label).toBe('Overview');
    expect(locate('/settings/connections')?.section.id).toBe('settings');
    expect(locate('/settings/integrations')?.tab?.href).toBe('/settings/connections');
    expect(locate('/offers/automation', '')?.child?.label).toBe('Automation');
  });

  it('hides admin pages from members and keeps them in Settings for admins', () => {
    expect(NAV.some((p) => p.href.startsWith('/admin'))).toBe(false);
    expect(ADMIN_NAV.map((p) => p.href)).toContain('/admin/backup');
    expect(visibleSections(false).find((s) => s.id === 'settings')?.tabs.some((t) => t.adminOnly)).toBe(false);
    expect(locate('/admin/ops')?.section.id).toBe('settings');
  });

  it('names the section for search results', () => {
    expect(sectionLabel('/offers/expirations')).toBe('Cards & Benefits');
    expect(sectionLabel('/loyalty?tab=certificates')).toBe('Loyalty');
  });
});
