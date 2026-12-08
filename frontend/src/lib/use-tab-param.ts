'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';

/**
 * A page's open tab, kept in the address (?tab=certificates) so the section tabs, search results and notifications can link
 * straight to it. The default tab has no ?tab=. Callers must sit inside a <Suspense> (Next.js needs one around useSearchParams).
 */
export function useTabParam<T extends string>(valid: readonly T[], fallback: T): [T, (t: T) => void] {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const raw = params?.get('tab');
  const fromUrl = valid.includes(raw as T) ? (raw as T) : fallback;
  const [tab, setTab] = useState<T>(fromUrl);
  useEffect(() => {
    setTab(fromUrl);
  }, [fromUrl]);
  return [
    tab,
    (t: T) => {
      setTab(t);
      router.replace(t === fallback ? pathname : `${pathname}?tab=${t}`, { scroll: false });
    },
  ];
}
