// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { Principal } from '../tenancy/auth.guard';

export type Req = { principal: Principal };

export function parse<T extends z.ZodTypeAny>(schema: T, body: unknown): z.infer<T> {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw new BadRequestException(r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
  return r.data;
}

/** The tenant of the request; never taken from the body or the URL. */
export const tenantOf = (req: Req): string => {
  if (!req.principal?.tenantId) throw new NotFoundException();
  return req.principal.tenantId;
};

/** Masks a sign-in name or mailbox: j***@example.com, ab***. */
export const mask = (s: string | null): string | null => {
  if (!s) return null;
  const at = s.indexOf('@');
  return at > 0 ? `${s[0]}***${s.slice(at)}` : `${s.slice(0, 2)}***`;
};

export const hoursSince = (d: Date | null, now: Date) => (d ? Math.round(((now.getTime() - d.getTime()) / 3_600_000) * 10) / 10 : null);
