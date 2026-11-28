import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isFilePath, newNonce, pageCsp, STATIC_CSP } from '../src/lib/csp';

const token = vi.fn();
vi.mock('next-auth/jwt', () => ({ getToken: (...a: unknown[]) => token(...a) }));
import middleware, { isProtected } from '../src/middleware';

const req = (path: string) => new NextRequest(new URL(path, 'https://pw.test'));
const scriptSrc = (csp: string) => csp.split('; ').find((d) => d.startsWith('script-src '))!;

describe('Content-Security-Policy (M-3)', () => {
  it('pages allow scripts only by nonce (strict-dynamic), never inline or eval in production', () => {
    const csp = pageCsp('abc123');
    expect(scriptSrc(csp)).toBe("script-src 'self' 'nonce-abc123' 'strict-dynamic' https://cdn.plaid.com");
    expect(scriptSrc(csp)).not.toContain('unsafe-inline');
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("worker-src 'self'");
    expect(scriptSrc(pageCsp('n', true))).toContain("'unsafe-eval'");
  });

  it('files served as they are allow only their own scripts', () => {
    expect(scriptSrc(STATIC_CSP)).toBe("script-src 'self'");
  });

  it('every nonce is new and long enough', () => {
    const seen = new Set(Array.from({ length: 200 }, newNonce));
    expect(seen.size).toBe(200);
    for (const n of seen) expect(atob(n)).toHaveLength(16);
  });

  it('tells files from pages', () => {
    expect(isFilePath('/offline.html')).toBe(true);
    expect(isFilePath('/sw.js')).toBe(true);
    expect(isFilePath('/dashboard')).toBe(false);
    expect(isFilePath('/')).toBe(false);
  });
});

describe('middleware', () => {
  beforeEach(() => token.mockReset());

  it('gives each page its own nonce, on the response and on the request Next.js renders', async () => {
    const a = await middleware(req('/login'));
    const b = await middleware(req('/login'));
    const ca = a.headers.get('content-security-policy')!;
    expect(ca).toMatch(/'nonce-[A-Za-z0-9+/=]{24}'/);
    expect(ca).not.toBe(b.headers.get('content-security-policy'));
    // NextResponse.next({ request: { headers } }) passes the request header on as x-middleware-request-*
    expect(a.headers.get('x-middleware-request-content-security-policy')).toBe(ca);
  });

  it('gives plain files the static policy', async () => {
    const res = await middleware(req('/offline.html'));
    expect(res.headers.get('content-security-policy')).toBe(STATIC_CSP);
  });

  it('sends signed-out visitors of protected pages to sign-in with the way back', async () => {
    token.mockResolvedValue(null);
    const res = await middleware(req('/wallet?tab=cards'));
    expect(res.status).toBe(307);
    const to = new URL(res.headers.get('location')!);
    expect(to.pathname).toBe('/login');
    expect(to.searchParams.get('callbackUrl')).toBe('/wallet?tab=cards');
  });

  it('checks sign-in even when a protected address has a dot in it', async () => {
    token.mockResolvedValue(null);
    const res = await middleware(req('/merchants/amazon.com'));
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toContain('/login');
  });

  it('keeps /admin for administrators, a failed refresh signed out, and members on /my', async () => {
    token.mockResolvedValue({ role: 'USER' });
    expect((await middleware(req('/admin'))).status).toBe(307);
    token.mockResolvedValue({ role: 'ADMIN' });
    expect((await middleware(req('/admin'))).headers.get('content-security-policy')).toContain('nonce-');
    token.mockResolvedValue({ role: 'ADMIN', error: 'RefreshAccessTokenError' });
    expect((await middleware(req('/dashboard'))).headers.get('location')).toContain('/login');
    token.mockResolvedValue({ role: 'USER', member: { profileId: 'p' } });
    expect(new URL((await middleware(req('/wallet'))).headers.get('location')!).pathname).toBe('/my');
    expect((await middleware(req('/my/settings'))).status).toBe(200);
  });

  it('protects the same pages as before', () => {
    for (const p of ['/my', '/dashboard', '/wallet/x', '/admin/backup', '/brands', '/spending', '/travel']) expect(isProtected(p)).toBe(true);
    for (const p of ['/', '/login', '/signup', '/verify-email', '/join/abc', '/brandsx', '/walletx', '/share-target', '/offline.html']) expect(isProtected(p)).toBe(false);
  });
});
