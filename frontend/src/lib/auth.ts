import type { NextAuthOptions } from 'next-auth';
import type { JWT } from 'next-auth/jwt';
import CredentialsProvider from 'next-auth/providers/credentials';
import GoogleProvider from 'next-auth/providers/google';
import AppleProvider from 'next-auth/providers/apple';

const API = () => process.env.API_INTERNAL_URL || 'http://localhost:4000';

interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: {
    id: string;
    email: string;
    name: string | null;
    role: 'USER' | 'ADMIN';
    member?: { profileId: string; nickname: string; visibility: 'OWN' | 'HOUSEHOLD'; household: string };
  };
}

/** First IP from forwarding headers of the incoming browser request (set by the edge proxy). */
export function clientIpFrom(headers: Record<string, unknown> | undefined): string | undefined {
  const raw = headers?.['x-forwarded-for'] ?? headers?.['x-real-ip'];
  const first = typeof raw === 'string' ? raw.split(',')[0].trim() : undefined;
  return first && /^[0-9a-fA-F:.]{2,45}$/.test(first) ? first : undefined;
}

async function post<T>(path: string, body: unknown, headers: Record<string, string> = {}): Promise<T> {
  // Server-to-server: identify as the trusted NextAuth server so the API rate-limits by the
  // end user's IP (x-client-ip) instead of this container's IP.
  const internal: Record<string, string> = process.env.INTERNAL_API_SECRET ? { 'x-internal-secret': process.env.INTERNAL_API_SECRET } : {};
  const res = await fetch(`${API()}/api/v1${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...internal, ...headers },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { message?: unknown } | null;
    throw new ApiCallError(path, res.status, retryAfterOf(res), typeof body?.message === 'string' ? body.message : undefined);
  }
  return (await res.json()) as T;
}

export class ApiCallError extends Error {
  constructor(
    path: string,
    readonly status: number,
    readonly retryAfter?: number,
    readonly apiMessage?: string,
  ) {
    super(`${path} failed: ${status}`);
  }
}

/** Seconds from a Retry-After header (the API sends whole seconds). */
function retryAfterOf(res: Response): number | undefined {
  const n = Number(res.headers.get('retry-after'));
  return Number.isFinite(n) && n > 0 ? Math.ceil(n) : undefined;
}

/** Why the API refused a Google/Apple sign-in, as the error code the sign-in page understands. */
export function oauthRefusal(e: unknown): 'EmailNotConfirmed' | 'SignupClosed' | 'OAuthSignin' {
  if (e instanceof ApiCallError && e.status === 409) return 'EmailNotConfirmed';
  // (a 403 for a wrong internal secret is a server misconfiguration, not a closed sign-up)
  if (e instanceof ApiCallError && e.status === 403 && /sign-up is closed/i.test(e.apiMessage ?? '')) return 'SignupClosed';
  return 'OAuthSignin';
}

interface MfaChallenge {
  mfaRequired: true;
  mfaToken: string;
}
/** Sign-in errors for the two-step page: "MFA_REQUIRED:<ticket>" (ask for the code) and "MFA_EXPIRED" (start again). */
export const MFA_REQUIRED = 'MFA_REQUIRED';
export const MFA_EXPIRED = 'MFA_EXPIRED';

/** What a sign-in error tells the browser: a wait (per-account or per-address limit) is passed on as "TOO_MANY:<seconds>". */
export const TOO_MANY = 'TOO_MANY';

function fromPair(pair: TokenPair): JWT {
  return {
    sub: pair.user.id,
    email: pair.user.email,
    name: pair.user.name,
    role: pair.user.role,
    member: pair.user.member,
    accessToken: pair.accessToken,
    refreshToken: pair.refreshToken,
    // refresh 60s before expiry
    accessTokenExpires: Date.now() + (pair.expiresIn - 60) * 1000,
  };
}

/** Exchange the backend refresh token for a new pair (rotation). */
export async function refreshAccessToken(token: JWT): Promise<JWT> {
  try {
    const pair = await post<TokenPair>('/auth/refresh', { refreshToken: token.refreshToken });
    return { ...token, ...fromPair(pair), error: undefined };
  } catch {
    return { ...token, error: 'RefreshAccessTokenError' };
  }
}

const providers: NextAuthOptions['providers'] = [
  CredentialsProvider({
    id: 'credentials',
    name: 'Email',
    credentials: {
      email: { label: 'Email', type: 'email' },
      password: { label: 'Password', type: 'password' },
      // second step when the account has two-step sign-in: the ticket from the first step and the code from the app
      mfaToken: { label: 'Ticket', type: 'text' },
      code: { label: 'Code', type: 'text' },
      // passkey sign-in: the challenge and the browser's signed answer (JSON)
      passkeyChallengeId: { label: 'Passkey challenge', type: 'text' },
      passkeyResponse: { label: 'Passkey response', type: 'text' },
    },
    async authorize(credentials, req) {
      const ip = clientIpFrom(req?.headers as Record<string, unknown> | undefined);
      const fwd: Record<string, string> = ip ? { 'x-client-ip': ip } : {};
      try {
        let res: TokenPair | MfaChallenge;
        if (credentials?.passkeyChallengeId && credentials.passkeyResponse) {
          let response: unknown;
          try {
            response = JSON.parse(credentials.passkeyResponse);
          } catch {
            return null;
          }
          res = await post<TokenPair>('/auth/passkey', { challengeId: credentials.passkeyChallengeId, response }, fwd);
        } else if (credentials?.mfaToken && credentials.code) res = await post<TokenPair>('/auth/login/mfa', { mfaToken: credentials.mfaToken, code: credentials.code }, fwd);
        else if (credentials?.email && credentials.password)
          res = await post<TokenPair | MfaChallenge>('/auth/login', { email: credentials.email, password: credentials.password }, fwd);
        else return null;
        // password right, code next: the sign-in page asks for it and comes back with the ticket
        if ('mfaRequired' in res) throw new Error(`${MFA_REQUIRED}:${res.mfaToken}`);
        const pair = res;
        return { id: pair.user.id, email: pair.user.email, name: pair.user.name, pair } as never;
      } catch (e) {
        if (e instanceof Error && e.message.startsWith(`${MFA_REQUIRED}:`)) throw e;
        // the ticket ran out (5 minutes): start again from the password
        if (e instanceof ApiCallError && e.status === 401 && /took too long/i.test(e.apiMessage ?? '')) throw new Error(MFA_EXPIRED);
        // too many attempts: say how long to wait instead of "wrong password" (NextAuth hands the message to signIn())
        if (e instanceof ApiCallError && e.status === 429) throw new Error(`${TOO_MANY}:${e.retryAfter ?? 60}`);
        return null;
      }
    },
  }),
];

if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
  providers.push(GoogleProvider({ clientId: process.env.GOOGLE_CLIENT_ID, clientSecret: process.env.GOOGLE_CLIENT_SECRET }));
}
if (process.env.APPLE_ID && process.env.APPLE_SECRET) {
  providers.push(AppleProvider({ clientId: process.env.APPLE_ID, clientSecret: process.env.APPLE_SECRET }));
}

export const enabledOAuthProviders = () => ({
  google: !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
  apple: !!(process.env.APPLE_ID && process.env.APPLE_SECRET),
});

export const authOptions: NextAuthOptions = {
  providers,
  session: { strategy: 'jwt', maxAge: 30 * 24 * 60 * 60 },
  pages: { signIn: '/login' },
  callbacks: {
    // Google/Apple: ask the API first, so a refusal (unconfirmed address, sign-up closed) lands on the sign-in page with a reason
    async signIn({ user, account }) {
      if (!account || account.provider === 'credentials') return true;
      try {
        (user as unknown as { pair: TokenPair }).pair = await post<TokenPair>('/auth/oauth', {
          provider: account.provider,
          providerAccountId: account.providerAccountId,
          email: user.email,
          name: user.name ?? undefined,
          idToken: account.id_token,
        });
        return true;
      } catch (e) {
        return `/login?error=${oauthRefusal(e)}`;
      }
    },
    async jwt({ token, user, account }) {
      // Initial sign-in
      if (user && account) {
        if (account.provider === 'credentials') {
          return fromPair((user as unknown as { pair: TokenPair }).pair);
        }
        // OAuth: the pair from signIn() above; exchange again only if it is missing
        const early = (user as unknown as { pair?: TokenPair }).pair;
        if (early) return fromPair(early);
        const pair = await post<TokenPair>('/auth/oauth', {
          provider: account.provider,
          providerAccountId: account.providerAccountId,
          email: user.email,
          name: user.name ?? undefined,
          idToken: account.id_token,
        });
        return fromPair(pair);
      }
      if (token.accessTokenExpires && Date.now() < token.accessTokenExpires) return token;
      return refreshAccessToken(token);
    },
    async session({ session, token }) {
      session.accessToken = token.accessToken;
      session.error = token.error;
      session.user = { id: token.sub as string, email: token.email ?? '', name: token.name ?? null, role: token.role ?? 'USER', member: token.member };
      return session;
    },
  },
  events: {
    async signOut({ token }) {
      if (token?.refreshToken) await post('/auth/logout', { refreshToken: token.refreshToken }).catch(() => undefined);
    },
  },
};
