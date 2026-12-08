'use client';

import clsx from 'clsx';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { BOTTOM_NAV, locate, type NavSection, type NavTab } from '@/lib/nav';

function useLocated(isAdmin: boolean) {
  const pathname = usePathname();
  const search = useSearchParams();
  return locate(pathname, search?.toString() ?? '', isAdmin);
}

/** Sections pinned to the bottom of the sidebar, apart from the rest (Settings). */
export const FOOTER_SECTIONS = ['settings'];

/** The sidebar: one entry per section, with Settings pinned to the bottom on wide screens. */
export function SectionSidebar({ sections, isAdmin }: { sections: NavSection[]; isAdmin: boolean }) {
  const here = useLocated(isAdmin);
  const item = (s: NavSection) => {
    const active = here?.section.id === s.id;
    return (
      <li key={s.id}>
        <Link
          href={s.href}
          aria-current={active ? 'page' : undefined}
          data-testid={`section-${s.id}`}
          className={clsx('flex items-center gap-2 rounded-lg px-3 py-2 text-sm', active ? 'bg-brand-50 font-semibold text-brand-700' : 'text-slate-700 hover:bg-slate-100')}
        >
          <span aria-hidden>{s.icon}</span> {s.label}
        </Link>
      </li>
    );
  };
  const main = sections.filter((s) => !FOOTER_SECTIONS.includes(s.id));
  const footer = sections.filter((s) => FOOTER_SECTIONS.includes(s.id));
  return (
    <div className="flex h-full flex-col" data-testid="section-sidebar">
      <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto" data-testid="sidebar-main">
        {main.map(item)}
      </ul>
      {footer.length > 0 && (
        <ul className="mt-auto space-y-1 border-t border-slate-200 pt-2" data-testid="sidebar-footer">
          {footer.map(item)}
        </ul>
      )}
    </div>
  );
}

function TabRow({ tabs, active, label, small, testId }: { tabs: NavTab[]; active: NavTab | null; label: string; small?: boolean; testId: string }) {
  const ref = useRef<HTMLAnchorElement>(null);
  // keep the active tab in view on narrow screens
  useEffect(() => {
    ref.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [active?.href]);
  return (
    <nav aria-label={label} data-testid={testId} className={clsx('-mx-1 flex snap-x gap-1 overflow-x-auto px-1', small ? 'pb-1' : 'border-b border-slate-200')}>
      {tabs.map((t) => {
        const on = active?.href === t.href;
        return (
          <Link
            key={t.href}
            ref={on ? ref : undefined}
            href={t.href}
            aria-current={on ? 'page' : undefined}
            data-testid={t.testId}
            className={clsx(
              'shrink-0 snap-start whitespace-nowrap focus-visible:ring-2 focus-visible:ring-brand-500',
              small
                ? clsx('rounded-full px-3 py-1 text-xs', on ? 'bg-brand-600 font-semibold text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200')
                : clsx('-mb-px rounded-t-lg px-3 py-2 text-sm', on ? 'border-b-2 border-brand-600 font-semibold text-brand-800' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'),
            )}
          >
            {t.label}
            {t.stub && <span className="ml-1 text-[10px] uppercase tracking-wide opacity-90">soon</span>}
          </Link>
        );
      })}
    </nav>
  );
}

/** The current section's pages across the top, plus the active page's sub-links. Hidden outside a section. */
export function SectionTabs({ isAdmin }: { isAdmin: boolean }) {
  const here = useLocated(isAdmin);
  if (!here) return null;
  const { section, tab, child } = here;
  return (
    <div className="mb-6 space-y-2" data-testid="section-tabs-wrap">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500" data-testid="section-title">
        <span aria-hidden>{section.icon}</span> {section.label}
      </p>
      <TabRow tabs={section.tabs} active={tab} label={`${section.label} pages`} testId="section-tabs" />
      {tab?.children && <TabRow tabs={tab.children} active={child} label={`${tab.label} pages`} small testId="section-subtabs" />}
    </div>
  );
}

/** The phone's bottom bar: Home, Search, Action Center, Copilot and More (every section). */
export function BottomBar({ onSearch, onMore, moreOpen, isAdmin }: { onSearch: () => void; onMore: () => void; moreOpen: boolean; isAdmin: boolean }) {
  const here = useLocated(isAdmin);
  const pathname = usePathname();
  const cls = (on: boolean) => clsx('flex flex-1 flex-col items-center gap-0.5 py-2 text-[11px] focus-visible:ring-2 focus-visible:ring-brand-500', on ? 'font-semibold text-brand-700' : 'text-slate-600');
  return (
    <nav aria-label="Quick" data-testid="bottom-bar" className="fixed inset-x-0 bottom-0 z-40 flex border-t border-slate-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden">
      {BOTTOM_NAV.map((b) =>
        b.href === '#search' ? (
          <button key={b.href} type="button" onClick={onSearch} className={cls(false)} aria-label="Search or ask a question" data-testid="bottom-search">
            <span aria-hidden className="text-lg">{b.icon}</span>
            {b.label}
          </button>
        ) : (
          <Link
            key={b.href}
            href={b.href}
            aria-current={pathname === b.href ? 'page' : undefined}
            className={cls(pathname === b.href || (b.href === '/copilot' && here?.section.id === 'copilot'))}
            data-testid={`bottom-${b.label.toLowerCase()}`}
          >
            <span aria-hidden className="text-lg">{b.icon}</span>
            {b.label}
          </Link>
        ),
      )}
      <button type="button" onClick={onMore} aria-expanded={moreOpen} aria-controls="more-sheet" className={cls(moreOpen)} data-testid="bottom-more">
        <span aria-hidden className="text-lg">☰</span>
        More
      </button>
    </nav>
  );
}

/** "More" on a phone: every section, as a sheet above the bottom bar. */
export function MoreSheet({ sections, onClose, isAdmin }: { sections: NavSection[]; onClose: () => void; isAdmin: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-30 md:hidden" data-testid="more-sheet-wrap">
      <button type="button" aria-label="Close menu" className="absolute inset-0 bg-slate-900/30" onClick={onClose} />
      <nav id="more-sheet" aria-label="All sections" className="absolute inset-x-0 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] max-h-[70vh] overflow-y-auto rounded-t-2xl bg-white p-4 shadow-xl">
        <SectionSidebar sections={sections} isAdmin={isAdmin} />
      </nav>
    </div>
  );
}
