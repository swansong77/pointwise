import { Inject, Injectable, Optional, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createPublicKey, JsonWebKey, verify as cryptoVerify } from 'crypto';

export const OAUTH_JWKS_FETCHER = 'OAUTH_JWKS_FETCHER';

export type OAuthProvider = 'google' | 'apple';

export interface OAuthTokenExpectation {
  sub: string;
  email: string;
}

export interface VerifiedOAuthClaims {
  sub: string;
  email: string;
  emailVerified: boolean;
  iss: string;
  aud: string | string[];
}

interface JwkEntry extends JsonWebKey {
  kid?: string;
  alg?: string;
  use?: string;
  kty?: string;
}

export type JwksFetcher = (url: string) => Promise<{ keys: JwkEntry[]; maxAgeSec?: number }>;

const PROVIDER_CONFIG: Record<OAuthProvider, { jwksUrl: string; issuers: string[]; clientEnv: string }> = {
  google: {
    jwksUrl: 'https://www.googleapis.com/oauth2/v3/certs',
    issuers: ['https://accounts.google.com', 'accounts.google.com'],
    clientEnv: 'GOOGLE_CLIENT_ID',
  },
  apple: {
    jwksUrl: 'https://appleid.apple.com/auth/keys',
    issuers: ['https://appleid.apple.com'],
    clientEnv: 'APPLE_ID',
  },
};

function decodeB64Url(s: string): Buffer {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64');
}

function parseJson<T>(buf: Buffer): T {
  return JSON.parse(buf.toString('utf8')) as T;
}

function parseMaxAge(cacheControl: string | null): number {
  const m = cacheControl?.match(/max-age=(\d+)/i);
  const n = m ? Number(m[1]) : 300;
  return Number.isFinite(n) && n > 0 ? Math.min(n, 3600) : 300;
}

async function defaultFetchJwks(url: string): Promise<{ keys: JwkEntry[]; maxAgeSec?: number }> {
  const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new UnauthorizedException(`Unable to fetch OAuth signing keys (${res.status})`);
  const body = (await res.json()) as { keys?: JwkEntry[] };
  if (!Array.isArray(body?.keys)) throw new UnauthorizedException('Malformed OAuth JWKS response');
  return { keys: body.keys, maxAgeSec: parseMaxAge(res.headers.get('cache-control')) };
}

/**
 * Verifies Google and Apple OIDC `id_token`s directly in NestJS using provider JWKS
 * and Node 22 native `node:crypto` RSA/ECDSA verification (closes Security M-1).
 */
@Injectable()
export class OAuthVerifierService {
  private readonly cache = new Map<string, { keys: JwkEntry[]; expiresAt: number }>();

  constructor(
    private readonly config: ConfigService,
    @Optional() @Inject(OAUTH_JWKS_FETCHER) private readonly fetchJwks: JwksFetcher = defaultFetchJwks,
  ) {}

  private async getKey(provider: OAuthProvider, kid: string): Promise<JwkEntry> {
    const { jwksUrl } = PROVIDER_CONFIG[provider];
    const now = Date.now();
    let entry = this.cache.get(jwksUrl);
    if (!entry || entry.expiresAt <= now) {
      const fresh = await this.fetchJwks(jwksUrl);
      entry = { keys: fresh.keys, expiresAt: now + (fresh.maxAgeSec ?? 300) * 1000 };
      this.cache.set(jwksUrl, entry);
    }
    let key = entry.keys.find((k) => k.kid === kid);
    if (!key) {
      // Key rotation: bust cache once and retry before rejecting.
      const fresh = await this.fetchJwks(jwksUrl);
      entry = { keys: fresh.keys, expiresAt: now + (fresh.maxAgeSec ?? 300) * 1000 };
      this.cache.set(jwksUrl, entry);
      key = entry.keys.find((k) => k.kid === kid);
    }
    if (!key) throw new UnauthorizedException('OAuth signing key not recognized');
    return key;
  }

  async verify(provider: OAuthProvider, idToken: string, expected: OAuthTokenExpectation, nowSec = Math.floor(Date.now() / 1000)): Promise<VerifiedOAuthClaims> {
    const cfg = PROVIDER_CONFIG[provider];
    const audience = this.config.get<string>(cfg.clientEnv)?.trim();
    if (!audience) {
      throw new UnauthorizedException(`${cfg.clientEnv} is not configured for OAuth id_token verification`);
    }

    const parts = idToken.split('.');
    if (parts.length !== 3 || parts.some((p) => !p)) {
      throw new UnauthorizedException('Invalid OAuth id_token format');
    }
    const [headerB64, payloadB64, sigB64] = parts;
    let header: { alg?: string; kid?: string };
    let payload: Record<string, unknown>;
    try {
      header = parseJson(decodeB64Url(headerB64));
      payload = parseJson(decodeB64Url(payloadB64));
    } catch {
      throw new UnauthorizedException('Malformed OAuth id_token payload');
    }

    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
      throw new UnauthorizedException('Unsupported OAuth id_token algorithm or missing kid');
    }

    const jwk = await this.getKey(provider, header.kid);
    const pubKey = createPublicKey({ key: jwk, format: 'jwk' });
    const signed = Buffer.from(`${headerB64}.${payloadB64}`, 'utf8');
    const sig = decodeB64Url(sigB64);
    if (!cryptoVerify('sha256', signed, pubKey, sig)) {
      throw new UnauthorizedException('Invalid OAuth id_token signature');
    }

    const iss = typeof payload.iss === 'string' ? payload.iss : '';
    if (!cfg.issuers.includes(iss)) {
      throw new UnauthorizedException('Invalid OAuth id_token issuer');
    }

    const aud = payload.aud;
    const audOk = typeof aud === 'string' ? aud === audience : Array.isArray(aud) && aud.includes(audience);
    if (!audOk) {
      throw new UnauthorizedException('Invalid OAuth id_token audience');
    }

    const exp = typeof payload.exp === 'number' ? payload.exp : 0;
    if (exp <= nowSec - 30) {
      throw new UnauthorizedException('Expired OAuth id_token');
    }

    const sub = typeof payload.sub === 'string' ? payload.sub : '';
    if (!sub || sub !== expected.sub) {
      throw new UnauthorizedException('OAuth id_token subject mismatch');
    }

    const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
    if (!email || email !== expected.email.trim().toLowerCase()) {
      throw new UnauthorizedException('OAuth id_token email mismatch');
    }

    const ev = payload.email_verified;
    const emailVerified = ev === true || ev === 'true';
    if (!emailVerified) {
      throw new UnauthorizedException('OAuth provider email is not verified');
    }

    return { sub, email, emailVerified, iss, aud: aud as string | string[] };
  }
}
