import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import './globals.css';
import { Providers } from '@/components/providers';

export const metadata: Metadata = {
  title: { default: 'PointWise', template: '%s · PointWise' },
  description: 'Use the right card every time. Track offers, bonuses and renewals.',
  // opened from the iPhone Home Screen it runs as its own app; the standard status bar keeps content clear of the notch and the
  // Home bar (no viewport-fit=cover, so iOS lays the page out inside the safe area)
  appleWebApp: { capable: true, title: 'PointWise', statusBarStyle: 'default' },
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#4f46e5' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
