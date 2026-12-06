/**
 * What to tell the member when a capture of a credits or offers page found nothing (or nothing that can be saved),
 * instead of a dead end: which page it looked like, what it saw, and where to go. Pure; never repeats page text
 * beyond one masked line.
 */
import type { TrackerDiagnostics, TrackerItem } from './benefit-tracker';
import type { OfferDiagnostics } from './offer-page';

export interface HintContext {
  issuerName?: string | null;
  /** the catalog's page for this kind (credits or offers) */
  pageUrl?: string | null;
  /** the path of the tab the member captured (no query string) */
  pagePath?: string | null;
}

const SHORT = 300;
const pathOf = (url?: string | null) => {
  try {
    return url ? new URL(url).pathname : null;
  } catch {
    return null;
  }
};
const where = (c: HintContext, what: string) => {
  const bank = c.issuerName ?? 'the bank';
  return c.pageUrl ? `Open ${bank}'s ${what} page (${c.pageUrl})` : `Open ${bank}'s ${what} page`;
};
/** " (This tab is on /offers/eligible.)" when the tab is not on the catalog's page */
const tabNote = (c: HintContext) => {
  const target = pathOf(c.pageUrl);
  return c.pagePath && target && c.pagePath !== target ? ` (This tab is on ${c.pagePath}.)` : '';
};
const seen = (s: string[]) => (s.length ? ` Sections seen: ${s.slice(0, 6).join(', ')}.` : '');

export function creditsHint(d: TrackerDiagnostics, items: Pick<TrackerItem, 'kind'>[], c: HintContext = {}): string | null {
  const credits = items.filter((i) => i.kind === 'CREDIT').length;
  if (credits) return null;
  if (items.length) return `Only spend trackers, lounge visits or status were found here (${items.length}); they are shown but not saved. ${where(c, 'credits')} to read credit progress.${tabNote(c)}`;
  if (d.textLength < SHORT) return `Only a little text was on the page (${d.textLength} characters). Wait for it to load, open or expand the credits list, then capture again.`;
  if (d.offersPage) return `This looks like an offers page, not the credits tracker.${seen(d.sections)} ${where(c, 'credits')}, then capture again.${tabNote(c)}`;
  if (d.unread.length) return `Amounts were found but not in a form PointWise reads yet (for example "${d.unread[0]}").${seen(d.sections)} Make sure each credit's progress is expanded, then capture again.`;
  return `No credit progress was found on this page.${seen(d.sections)} ${where(c, 'credits')}, expand each credit, then capture again.${tabNote(c)}`;
}

export function offersHint(d: OfferDiagnostics, found: number, c: HintContext = {}): string | null {
  if (found) return null;
  if (d.textLength < SHORT) return `Only a little text was on the page (${d.textLength} characters). Wait for the offers to load (scroll to the end of the list), then capture again.`;
  if (d.creditsPage) return `This looks like the benefits or credits page, not offers.${seen(d.sections)} ${where(c, 'offers')}, then capture again.${tabNote(c)}`;
  if (d.crossSells) return `Only ${d.crossSells} banner(s) for the bank's own products were found, no merchant offers.${seen(d.sections)} ${where(c, 'offers')} and open "View all", then capture again.${tabNote(c)}`;
  if (d.unread.length) return `Offer terms were found without a merchant name (for example "${d.unread[0]}").${seen(d.sections)} Open the full offers list, then capture again.`;
  return `No offers were found on this page.${seen(d.sections)} ${where(c, 'offers')}, then capture again.${tabNote(c)}`;
}
