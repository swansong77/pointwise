'use client';

import { Badge } from '@/components/ui';
import { SectionHub } from '@/components/section-hub';
import { money, shortDate } from '@/lib/format';
import { CERT_LABEL, type CertificateSummary, type CertificateView, type CertOpportunity } from '@/lib/loyalty';
import { categoryNote, certificateCountLine } from '@/lib/loyalty-tracker';
import { useAuthedQuery } from '@/lib/queries';

const fx = (cents: number) => money(cents, { fixed: true });

/**
 * Certificates overview: free nights, companion fares and upgrades, with what expires first. The counts and value come
 * from the server's certificate totals (GET /loyalty/certificates/summary), the same ones Loyalty → Overview shows.
 */
export default function CertificatesHubPage() {
  const q = useAuthedQuery<CertificateView[]>(['loyalty', 'certificates'], '/loyalty/certificates');
  const sum = useAuthedQuery<CertificateSummary>(['loyalty', 'certificates', 'summary'], '/loyalty/certificates/summary');
  const ops = useAuthedQuery<CertOpportunity[]>(['loyalty', 'cert-ops'], '/loyalty/certificates/opportunities');
  const live = (q.data ?? []).filter((c) => c.view.state === 'AVAILABLE' || c.view.state === 'EXPIRING');
  const expiring = live.filter((c) => c.view.state === 'EXPIRING');
  const s = sum.data;
  const cat = (k: CertificateView['category']) => s?.byCategory.find((c) => c.category === k);
  const stat = (label: string, k: CertificateView['category']) => ({ label, value: String(cat(k)?.count ?? 0), note: categoryNote(cat(k)) });
  const other = cat('OTHER');
  return (
    <SectionHub
      section="certificates"
      title="Certificates"
      subtitle="Free nights, companion fares, upgrades and travel credits — and where each is worth the most."
      loading={sum.isLoading}
      stats={
        s && [
          stat('Free nights', 'FREE_NIGHT'),
          stat('Companion', 'COMPANION'),
          stat('Upgrades', 'UPGRADE'),
          {
            label: 'Certificate value',
            value: fx(s.valueCents),
            note: `${certificateCountLine(s.count, s.unvaluedCount)}${s.estimatedCents ? ` · ${fx(s.estimatedCents)} estimated` : ''}`,
            href: '/certificates/opportunities',
          },
        ]
      }
      alerts={
        expiring.length > 0 ? (
          <ul className="space-y-1 text-sm" data-testid="cert-expiring">
            {expiring.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-2">
                <Badge tone="amber">{CERT_LABEL[c.category]}</Badge> {c.name} ({c.member}){c.expiresAt ? ` — expires ${shortDate(c.expiresAt)}` : ''}
              </li>
            ))}
          </ul>
        ) : undefined
      }
      recommended={
        ops.data && ops.data.length > 0 ? (
          <ul className="space-y-1 text-sm">
            {ops.data.slice(0, 5).map((o) => (
              <li key={o.certId}>
                {o.name} ({o.member})
              </li>
            ))}
          </ul>
        ) : undefined
      }
    >
      {s && (
          <p className="text-xs text-slate-500" data-testid="cert-reconcile">
            The same totals as Loyalty → Overview: every unused certificate, by quantity
            {other?.count ? `, including ${other.count} other award${other.count === 1 ? '' : 's'} (lounge passes and the like)` : ''}. A certificate is worth the value entered for it, else an estimate from its point cap; one with neither has no value yet.
            {s.travelCredits.count
              ? ` Travel credits (${s.travelCredits.count}, ${fx(s.travelCredits.valueCents)}) are cash, so they count under Program credits, not here.`
              : ''}
          </p>
      )}
    </SectionHub>
  );
}
