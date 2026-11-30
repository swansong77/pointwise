// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * Zero trust at the edge: every /v1 request carries an API key; the key decides the tenant and the scopes. Handlers
 * never take a tenant id from the request — they read req.principal, and every query filters by it.
 */
import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../prisma.service';
import { hashKey, prefixOf, Scope } from './keys';

export interface Principal {
  keyId: string;
  tenantId: string | null;
  scopes: Scope[];
}

export const SCOPES_KEY = 'ls:scopes';
export const Scopes = (...s: Scope[]) => SetMetadata(SCOPES_KEY, s);
export const PUBLIC_KEY = 'ls:public';
export const Public = () => SetMetadata(PUBLIC_KEY, true);

@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, [ctx.getHandler(), ctx.getClass()])) return true;
    const req = ctx.switchToHttp().getRequest<{ headers: Record<string, string | undefined>; principal?: Principal }>();
    const key = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    if (!prefixOf(key)) throw new UnauthorizedException('API key required');
    const row = await this.prisma.apiKey.findUnique({ where: { hash: hashKey(key) }, include: { tenant: { select: { active: true } } } });
    if (!row || row.revokedAt || (row.tenantId && !row.tenant?.active)) throw new UnauthorizedException('Invalid API key');
    const need = this.reflector.getAllAndOverride<Scope[]>(SCOPES_KEY, [ctx.getHandler(), ctx.getClass()]) ?? [];
    const scopes = row.scopes as Scope[];
    if (need.length && !need.every((s) => scopes.includes(s))) throw new ForbiddenException(`Missing scope: ${need.filter((s) => !scopes.includes(s)).join(', ')}`);
    // tenant routes need a tenant key; the operator's admin key has no tenant
    if (!need.includes('admin') && !row.tenantId) throw new ForbiddenException('A tenant API key is required');
    req.principal = { keyId: row.id, tenantId: row.tenantId, scopes };
    if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 60_000) await this.prisma.apiKey.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } });
    return true;
  }
}
