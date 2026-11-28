/**
 * Content-Security-Policy (security M-3). Pages get a fresh nonce per request and 'strict-dynamic', so no inline script runs unless
 * Next.js itself put it there, and scripts those scripts load (Plaid Link, on demand) are allowed. Inline styles stay allowed: React
 * style attributes need them and they cannot run code.
 */
const PLAID = 'https://cdn.plaid.com';

/** The policy for HTML pages. `dev` adds 'unsafe-eval', which the Next.js dev server needs (never in production). */
export function pageCsp(nonce: string, dev = false): string {
  return [
    "default-src 'self'",
    // 'self' and the Plaid host are fallbacks for browsers without 'strict-dynamic' (CSP level 2); newer browsers ignore them
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' ${PLAID}` + (dev ? " 'unsafe-eval'" : ''),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "connect-src 'self' https://production.plaid.com https://sandbox.plaid.com",
    `frame-src ${PLAID}`,
    // the service worker (/sw.js); stated on its own because 'strict-dynamic' would otherwise drop 'self' for workers
    "worker-src 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self' https://accounts.google.com https://appleid.apple.com",
  ].join('; ');
}

/** The policy for files served as they are (the offline page, the service worker, icons): their own scripts only, nothing inline. */
export const STATIC_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
].join('; ');

/** 16 random bytes, base64: a new one for every page response. */
export function newNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** Paths served as files (they have an extension): they get STATIC_CSP and no nonce. */
export const isFilePath = (path: string): boolean => /\/[^/]*\.[^/]+$/.test(path);
