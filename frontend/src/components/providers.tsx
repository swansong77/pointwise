'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SessionProvider } from 'next-auth/react';
import { useEffect, useState, type ReactNode } from 'react';
import { ApiError } from '@/lib/api';
import { registerServiceWorker } from '@/lib/offline';
import { captureInstallPrompt } from '@/lib/install';

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 30_000,
            refetchOnWindowFocus: false,
            // Retry 5xx/network errors and 429 (rate limited); never retry other 4xx.
            retry: (count, err) => count < 3 && !(err instanceof ApiError && err.status < 500 && err.status !== 429),
            retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 8000),
          },
        },
      }),
  );
  // the service worker gives the installed app its offline page and cached shell (and carries push notifications)
  useEffect(() => {
    registerServiceWorker();
    captureInstallPrompt();
  }, []);
  return (
    <SessionProvider refetchInterval={5 * 60}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </SessionProvider>
  );
}
