import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { generateKeyPairSync, JsonWebKey, sign as cryptoSign } from 'crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { OAuthVerifierService } from '../../src/auth/oauth-verify';
import { configureApp } from '../../src/bootstrap';

const intOauthKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const intOauthJwk = { ...(intOauthKeys.publicKey.export({ format: 'jwk' }) as JsonWebKey), kid: 'int-k1', alg: 'RS256', use: 'sig' };

export function makeTestGoogleIdToken(sub: string, email: string): string {
  const head = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'int-k1' })).toString('base64url');
  const body = Buffer.from(JSON.stringify({ iss: 'https://accounts.google.com', aud: process.env.GOOGLE_CLIENT_ID || 'int-google-client', sub, email, email_verified: true, exp: Math.floor(Date.now() / 1000) + 300 })).toString('base64url');
  const sig = cryptoSign('sha256', Buffer.from(`${head}.${body}`), intOauthKeys.privateKey).toString('base64url');
  return `${head}.${body}.${sig}`;
}

export async function createApp(): Promise<INestApplication> {
  process.env.GOOGLE_CLIENT_ID ??= 'int-google-client';
  const mod = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(OAuthVerifierService)
    .useFactory({
      inject: [ConfigService],
      factory: (cfg: ConfigService) => new OAuthVerifierService(cfg, async () => ({ keys: [intOauthJwk], maxAgeSec: 300 })),
    })
    .compile();
  const app = mod.createNestApplication({ logger: ['error'], forceCloseConnections: true });
  configureApp(app);
  await app.init();
  return app;
}

export const api = (app: INestApplication) => request(app.getHttpServer());
export const uniqueEmail = (prefix = 'user') => `${prefix}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}@test.local`;

export async function register(app: INestApplication, email = uniqueEmail()) {
  const res = await api(app).post('/api/v1/auth/register').send({ email, password: 'integration-pass-1', name: 'Test' }).expect(201);
  return { email, token: res.body.accessToken as string, refresh: res.body.refreshToken as string, userId: res.body.user.id as string };
}

export async function login(app: INestApplication, email: string, password: string) {
  const res = await api(app).post('/api/v1/auth/login').send({ email, password }).expect(200);
  return res.body.accessToken as string;
}

export const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
