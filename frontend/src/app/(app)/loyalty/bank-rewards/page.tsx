import { redirect } from 'next/navigation';
import { LEGACY_LOYALTY_PAGES } from '@/lib/loyalty-nav';

/** Now a filter on Loyalty → Programs & Balances; the old address keeps working. */
export default function LegacyPage() {
  redirect(LEGACY_LOYALTY_PAGES['/loyalty/bank-rewards']);
}
