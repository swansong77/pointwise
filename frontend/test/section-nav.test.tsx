import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

let pathname = '/offers/inventory';
let search = '';
vi.mock('next/navigation', () => ({ usePathname: () => pathname, useSearchParams: () => new URLSearchParams(search) }));

import { BottomBar, MoreSheet, SectionSidebar, SectionTabs } from '../src/components/section-nav';
import { visibleSections } from '../src/lib/nav';

describe('section navigation components', () => {
  beforeEach(() => {
    pathname = '/offers/inventory';
    search = '';
  });

  it('marks the current section in the sidebar', () => {
    render(<SectionSidebar sections={visibleSections(false)} isAdmin={false} />);
    expect(screen.getAllByRole('link')).toHaveLength(9);
    expect(screen.getByTestId('section-cards')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('section-home')).not.toHaveAttribute('aria-current');
  });

  it('pins Settings to the bottom of the sidebar, apart from the other sections', () => {
    render(<SectionSidebar sections={visibleSections(false)} isAdmin={false} />);
    expect(within(screen.getByTestId('sidebar-main')).getAllByRole('link')).toHaveLength(8);
    expect(within(screen.getByTestId('sidebar-main')).queryByTestId('section-settings')).toBeNull();
    const footer = screen.getByTestId('sidebar-footer');
    expect(within(footer).getAllByRole('link').map((a) => a.textContent?.trim())).toEqual(['⚙️ Settings']);
    expect(footer.className).toContain('mt-auto');
    expect(screen.getByTestId('section-sidebar').className).toContain('flex-col');
  });

  it("shows the section's tabs and the active tab's sub-links", () => {
    render(<SectionTabs isAdmin={false} />);
    expect(screen.getByTestId('section-title')).toHaveTextContent('Cards & Benefits');
    expect(within(screen.getByTestId('section-tabs')).getByRole('link', { name: 'Offers' })).toHaveAttribute('aria-current', 'page');
    const subtabs = within(screen.getByTestId('section-subtabs')).getAllByRole('link');
    expect(subtabs).toHaveLength(4);
    expect(within(screen.getByTestId('section-subtabs')).getByRole('link', { name: 'Inventory & Market' })).toHaveAttribute('aria-current', 'page');
  });

  it('shows nothing outside a section', () => {
    pathname = '/nowhere';
    const { container } = render(<SectionTabs isAdmin={false} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('has no coming-soon stub badges in navigation', () => {
    pathname = '/analytics';
    render(<SectionTabs isAdmin={false} />);
    expect(screen.queryByText('soon')).toBeNull();
  });

  it('bottom bar opens search and the section sheet', () => {
    const onSearch = vi.fn();
    const onMore = vi.fn();
    pathname = '/action-center';
    render(<BottomBar onSearch={onSearch} onMore={onMore} moreOpen={false} isAdmin={false} />);
    fireEvent.click(screen.getByTestId('bottom-search'));
    fireEvent.click(screen.getByTestId('bottom-more'));
    expect(onSearch).toHaveBeenCalled();
    expect(onMore).toHaveBeenCalled();
    expect(screen.getByTestId('bottom-actions')).toHaveAttribute('aria-current', 'page');
  });

  it('the More sheet lists every section and closes on Escape', () => {
    const onClose = vi.fn();
    render(<MoreSheet sections={visibleSections(false)} onClose={onClose} isAdmin={false} />);
    expect(within(screen.getByRole('navigation', { name: 'All sections' })).getAllByRole('link')).toHaveLength(9);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});
