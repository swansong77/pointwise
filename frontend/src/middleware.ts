import { NextResponse, type NextRequest } from 'next/server';
import { getToken } from 'next-auth/jwt';
import { isFilePath, newNonce, pageCsp, STATIC_CSP } from '@/lib/csp';

/** Pages that need a session; /admin additionally needs ADMIN. A household member's own sign-in only gets /my. */
const PROTECTED = [
  '/my',
  '/dashboard',
  '/cashback',
  '/wallet',
  '/offers',
  '/nearby',
  '/merchants',
  '/categories',
  '/calculator',
  '/notifications',
  '/settings',
  '/admin',
  '/portfolio',
  '/benefits',
  '/spending',
  '/five24',
  '/household',
  '/import',
  '/assistant',
  '/next-card',
  '/travel',
  '/loyalty',
  // added with the section navigation (docs/navigation-review.md); the first three were reachable signed-out before
  '/chief-of-staff',
  '/copilot',
  '/search',
  '/action-center',
  '/cards',
  '/certificates',
  '/planning',
  '/analytics',
];
export const isProtected = (path: string) => path === '/brands' || PROTECTED.some((p) => path === p || path.startsWith(`${p}/`));

/**
 * Every page response gets a fresh CSP nonce (security M-3); Next.js reads it from the request's CSP header and puts it on its own
 * scripts. Route protection is the same as before (it used next-auth's withAuth, which did exactly this check).
 */
export default async function middleware(req: NextRequest) {
  const path = req.nextUrl.pathname;
  // the sign-in check comes first, so a protected page whose address has a dot in it (a merchant "amazon.com") is still checked
  if (isProtected(path)) {
    const t = await getToken({ req, secret: process.env.NEXTAUTH_SECRET });
    const allowed = !!t && t.error !== 'RefreshAccessTokenError' && (!path.startsWith('/admin') || t.role === 'ADMIN');
    if (!allowed) {
      const signIn = new URL('/login', req.url);
      signIn.searchParams.append('callbackUrl', `${path}${req.nextUrl.search}`);
      return NextResponse.redirect(signIn);
    }
    if (t.member && path !== '/my' && !path.startsWith('/my/')) return NextResponse.redirect(new URL('/my', req.url));
  } else if (isFilePath(path)) {
    const res = NextResponse.next();
    res.headers.set('Content-Security-Policy', STATIC_CSP);
    return res;
  }

  const csp = pageCsp(newNonce(), process.env.NODE_ENV === 'development');
  const headers = new Headers(req.headers);
  headers.set('Content-Security-Policy', csp);
  const res = NextResponse.next({ request: { headers } });
  res.headers.set('Content-Security-Policy', csp);
  return res;
}

export const config = {
  // everything except the app's versioned build files, image optimisation and the API proxy (JSON, no CSP needed)
  matcher: ['/((?!_next/static|_next/image|api/).*)'],
};
