import Link from 'next/link';
import { Logo } from '@/components/logo';

export default function PricingPage() {
  return (
    <main className="mx-auto min-h-screen max-w-5xl px-6 py-12">
      <header className="flex items-center justify-between">
        <Link href="/" className="flex items-center gap-2">
          <Logo size="md" />
        </Link>
        <div className="flex gap-3 text-sm font-medium">
          <Link href="/login" className="rounded-lg border border-slate-300 px-3.5 py-2 text-slate-800 hover:bg-slate-50">
            Sign in
          </Link>
          <Link href="/signup" className="rounded-lg bg-brand-600 px-3.5 py-2 text-white hover:bg-brand-700">
            Start free
          </Link>
        </div>
      </header>

      <div className="mt-12 text-center">
        <h1 className="text-4xl font-bold tracking-tight text-slate-900">Simple, transparent pricing</h1>
        <p className="mt-3 text-base text-slate-600">
          Self-hosting PointWise on your own hardware is always free. Managed Cloud Pro funds continuous sync recipes and AI updates.
        </p>
      </div>

      <div className="mt-10 grid gap-6 md:grid-cols-2">
        <section className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-6">
          <div>
            <p className="text-sm font-semibold uppercase tracking-wide text-slate-500">Free</p>
            <p className="mt-2 text-3xl font-bold text-slate-900">$0</p>
            <p className="mt-1 text-sm text-slate-600">For getting started or self-hosting</p>
            <ul className="mt-6 space-y-2.5 text-sm text-slate-700">
              <li>Up to 5 wallet cards</li>
              <li>Up to 20 tracked merchant offers</li>
              <li>Universal Search & Shopping Mode planner</li>
              <li>PointWise Companion browser extension</li>
            </ul>
          </div>
          <Link
            href="/signup"
            className="mt-8 block rounded-lg border border-slate-300 px-4 py-2.5 text-center text-sm font-medium text-slate-900 hover:bg-slate-50"
          >
            Create free account
          </Link>
        </section>

        <section className="flex flex-col justify-between rounded-2xl border-2 border-brand-600 bg-white p-6 shadow-sm">
          <div>
            <p className="text-sm font-semibold uppercase tracking-wide text-brand-700">Pro</p>
            <p className="mt-2 text-3xl font-bold text-slate-900">
              $59.99<span className="text-base font-normal text-slate-600">/year</span>
            </p>
            <p className="mt-1 text-sm text-slate-600">Includes 7-day free trial · or $7.99/mo · $149.99 lifetime</p>
            <ul className="mt-6 space-y-2.5 text-sm text-slate-700">
              <li>Unlimited wallet cards & tracked merchant offers</li>
              <li>P2 / household member profiles & private notifications</li>
              <li>Keyword offer alerts & calendar expiration digests</li>
              <li>New card impact calculator comparisons</li>
              <li>Automated LoyaltySync & BenefitSync background refreshes</li>
            </ul>
          </div>
          <Link
            href="/settings"
            className="mt-8 block rounded-lg bg-brand-600 px-4 py-2.5 text-center text-sm font-medium text-white hover:bg-brand-700"
          >
            Upgrade in Settings
          </Link>
        </section>
      </div>
    </main>
  );
}
