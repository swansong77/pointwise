import type { MetadataRoute } from 'next';

/** Lets the app be installed to a phone or desktop with its own icon. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'PointWise',
    short_name: 'PointWise',
    description: 'Use the right card every time. Track offers, bonuses, renewals and loyalty assets.',
    start_url: '/dashboard',
    display: 'standalone',
    // Android: PointWise appears in the share sheet for statement PDFs and CSV exports (public/sw.js receives them)
    share_target: {
      action: '/share-target',
      method: 'POST',
      enctype: 'multipart/form-data',
      params: { files: [{ name: 'statement', accept: ['application/pdf', '.pdf', 'text/csv', '.csv'] }] },
    },
    background_color: '#eef2ff',
    theme_color: '#4f46e5',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      { src: '/logo/pointwise-mark.svg', sizes: 'any', type: 'image/svg+xml' },
    ],
  };
}
