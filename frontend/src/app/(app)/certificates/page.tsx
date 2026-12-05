'use client';

import { Badge } from '@/components/ui';
import { SectionHub } from '@/components/section-hub';
import { money, shortDate } from '@/lib/format';
import { CERT_LABEL, type CertificateView, type CertOpportunity } from '@/lib/loyalty';
import { useAuthedQuery } from '@/lib/queries';

/** Certificates overview: free nights, companion fares and upgrades, with what expires first. */
export default function CertificatesHubPage() {
  const q = useAuthedQuery<CertificateView[]>(['loyalty', 'certificates'], '/loyalty/certificates');
  const ops = useAuthedQuery<CertOpportunity[]>(['loyalty', 'cert-ops'], '/loyalty/certificates/opportunities');
  const live = (q.data ?? []).filter((c) => c.view.state === 'AVAILABLE' || c.view.state === 'EXPIRING');
  const count = (k: CertificateView['category']) => String(live.filter((c) => c.category === k).reduce((n, c) => n + c.quantity, 0));
  const expiring = live.filter((c) => c.view.state === 'EXPIRING');
  return (
    <SectionHub
      section="certificates"
      title="Certificates"
      subtitle="Free nights, companion fares, upgrades and travel credits — and where each is worth the most."
      loading={q.isLoading}
      stats={
        q.data && [
          { label: 'Free nights', value: count('FREE_NIGHT') },
          { label: 'Companion', value: count('COMPANION') },
          { label: 'Upgrades', value: count('UPGRADE') },
          { label: 'Potential value', value: money(live.reduce((n, c) => n + c.potentialValueCents, 0)), href: '/certificates/opportunities' },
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
    />
  );
}
