import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Badge, PageHeader, Panel } from '@/components/ui';
import { STUBS } from '@/lib/stubs';

/** A page the navigation already shows but PointWise does not have yet: what it will do, and where to go meanwhile. */
export function StubPage({ href }: { href: string }) {
  const s = STUBS[href];
  if (!s) notFound();
  return (
    <div className="space-y-6" data-testid="stub-page">
      <PageHeader title={s.title} subtitle={s.description} action={<Badge tone="brand">Coming soon</Badge>} />
      <Panel title="Meanwhile">
        <ul className="space-y-2 text-sm">
          {s.related.map((r) => (
            <li key={r.href}>
              <Link href={r.href} className="font-medium text-brand-700 hover:underline">
                {r.label} →
              </Link>
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}
