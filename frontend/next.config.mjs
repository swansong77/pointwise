/** @type {import('next').NextConfig} */
const apiInternal = process.env.API_INTERNAL_URL || 'http://localhost:4000';

// The Content-Security-Policy is set per response in src/middleware.ts (a fresh nonce for every page, security M-3).
const securityHeaders = [
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(self)' },
];

const nextConfig = {
  output: 'standalone',
  reactStrictMode: true,
  poweredByHeader: false,
  // every page renders per request (CSP nonce); keep <title> and other metadata in <head> instead of streaming it into the body
  htmlLimitedBots: /.*/,
  // statement uploads: the API proxy defaults to 10 MB per request (the app also sends big drops in batches)
  // and gives up after 30 s, which a backup or restore of a large system needs longer than
  experimental: { middlewareClientMaxBodySize: '64mb', proxyTimeout: 15 * 60_000 },
  // Same-origin API proxy: the browser calls /api/v1/*; Next forwards to the NestJS service.
  async rewrites() {
    return [
      // The internal OAuth exchange is server-to-server only and is NOT proxied for browsers.
      { source: '/api/v1/:path((?!auth/oauth).*)', destination: `${apiInternal}/api/v1/:path` },
      { source: '/api/docs', destination: `${apiInternal}/api/docs` },
    ];
  },
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
};

export default nextConfig;
