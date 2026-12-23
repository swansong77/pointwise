// GENERATED from sync-platform/src by sync-platform/scripts/sync-into.js. Do not edit here; edit sync-platform and run `npm run platform:sync`.
/**
 * Hosted pages, served by the sync service itself, where the member gives consent, types credentials (agent tier),
 * authorizes OAuth (API and email tiers) and answers approvals (MFA codes, CAPTCHA resumes). Each URL carries a
 * short-lived signed token; the tenant only ever passes the URL along and never sees what the member types.
 */
import { Body, Controller, Get, Header, Inject, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { PlatformConfig as Config, CONFIG } from '../config';
import { PROVIDER_CATALOG, ProviderCatalog, Tier } from '../core/types';
import { SYNC_DOMAIN, SyncDomain } from '../sync/domain';
import { AuditService } from '../audit/audit.service';
import { ConnectorContext, Engine } from '../connectors/sdk/connector';
import { CONNECTOR_REGISTRY, ConnectorRegistry } from '../connectors/sdk/registry';
import { authorizeUrl, OAuthConfig, pkcePair } from '../connectors/sdk/oauth';
import { PrismaService } from '../prisma.service';
import { SyncService } from '../sync/sync.service';
import { Public } from '../tenancy/auth.guard';
import { readToken, signToken } from '../tenancy/keys';
import { SECRET_VAULT, SecretVault } from '../vault/vault';
import { FILL_SIGN_IN } from '../runner/runner.service';
import { mask } from './util';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);


function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>:root{--bg:#fff;--fg:#111;--muted:#555;--line:#ddd;--accent:#1d4ed8}@media(prefers-color-scheme:dark){:root{--bg:#111;--fg:#eee;--muted:#aaa;--line:#333;--accent:#93b4ff}}
body{font:16px/1.5 system-ui,sans-serif;background:var(--bg);color:var(--fg);margin:0;padding:16px}main{max-width:480px;margin:0 auto}label{display:block;margin:12px 0 4px}input[type=text],input[type=password]{width:100%;box-sizing:border-box;padding:10px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--fg)}
button{margin-top:16px;padding:10px 16px;border:0;border-radius:6px;background:var(--accent);color:#fff;font-size:16px}p.note{color:var(--muted);font-size:14px}.ok{color:#15803d}.warn{color:#b45309}</style></head><body><main>${body}</main></body></html>`;
}

@Controller()
@Public()
export class ConnectController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sync: SyncService,
    private readonly audit: AuditService,
    @Inject(CONNECTOR_REGISTRY) private readonly registry: ConnectorRegistry,
    @Inject(SECRET_VAULT) private readonly vault: SecretVault,
    @Inject(CONFIG) private readonly cfg: Config,
    @Inject(PROVIDER_CATALOG) private readonly catalog: ProviderCatalog,
    @Inject(SYNC_DOMAIN) private readonly domain: SyncDomain,
  ) {}

  private extrasFor(provider: string, tier: Tier) {
    const actions = this.registry.get(provider, tier)?.meta.actions ?? [];
    return (this.domain.consentExtras ?? []).filter((x) => actions.includes(x.action));
  }

  /** recipe connectors: LOCAL (the member's own browser) or HEADLESS, from the provider's policy or the recipe */
  private async engineOf(provider: string, tier: Tier): Promise<Engine | undefined> {
    const c = this.registry.get(provider, tier);
    if (!c?.meta.engines) return undefined;
    const p = await this.prisma.providerPolicy.findUnique({ where: { provider_tier: { provider, tier } } });
    return (p?.engine as Engine | null) ?? c.meta.defaultEngine;
  }

  private consentText() {
    return `I allow ${this.cfg.displayName} to read this account, read-only, at a careful pace. I can disconnect at any time.`;
  }

  private redirectUri() {
    return `${this.cfg.publicUrl}/oauth/callback`;
  }

  private ctxFor(link: { id: string; tenantId: string; memberId: string; username: string | null; vaultRefs: unknown }, engine?: Engine): ConnectorContext {
    const ctx: ConnectorContext = {
      tenantId: link.tenantId,
      linkId: link.id,
      memberId: link.memberId,
      username: link.username,
      vault: this.vault,
      vaultRefs: { ...((link.vaultRefs ?? {}) as Record<string, string>) },
      saveRef: async (name, ref) => {
        ctx.vaultRefs[name] = ref;
        await this.prisma.providerLink.update({ where: { id: link.id }, data: { vaultRefs: ctx.vaultRefs } });
      },
      now: new Date(),
      hintFields: [],
      permissions: [],
      engine,
      onLogin: async () => undefined,
      audit: (action, outcome, detail) => this.audit.log({ tenantId: link.tenantId, actor: 'member', action, linkId: link.id, outcome, detail }),
    };
    return ctx;
  }

  private async activate(link: { id: string; tenantId: string; provider: string }) {
    await this.prisma.providerLink.update({ where: { id: link.id }, data: { status: 'ACTIVE' } });
    // connecting again is what a "reconnect" request asked for
    await this.prisma.humanApproval.updateMany({ where: { linkId: link.id, status: 'OPEN', kind: 'CONSENT' }, data: { status: 'COMPLETED', resolvedAt: new Date() } });
    // the first run is soon but not instant, and spread like every other run
    await this.prisma.linkSyncState.upsert({ where: { linkId: link.id }, create: { linkId: link.id, nextRunAt: new Date(Date.now() + 60_000 + Math.floor(Math.random() * 240_000)) }, update: { failureCount: 0, backoffUntil: null, disabledReason: null } });
  }

  @Get('connect/:token')
  @Header('Content-Type', 'text/html; charset=utf-8')
  async connectPage(@Param('token') token: string) {
    const t = readToken<{ l: string }>(this.cfg.masterKey, 'connect', token);
    const link = t ? await this.prisma.providerLink.findUnique({ where: { id: t.l }, include: { member: true } }) : null;
    if (!link) return page('Link expired', '<h1>This link has expired</h1><p>Start the connection again from the app.</p>');
    const name = this.catalog.info(link.provider).name;
    const extras = this.extrasFor(link.provider, link.tier as Tier)
      .map((x) => `<p><label><input type="checkbox" name="perm_${esc(x.permission)}" value="yes"> ${esc(x.text)}</label></p>`)
      .join('');
    const local = (await this.engineOf(link.provider, link.tier as Tier)) === 'LOCAL';
    const hasCred = !!(link.vaultRefs as Record<string, string> | null)?.credential;
    const creds =
      link.tier === 'AGENT' && local
        ? `<p class="note">${esc(name)} is read in your own browser, on your own computer, by PointWise Sync. You sign in there yourself the first time (and whenever the program asks again), including any verification code or "are you a person" check.</p>
<p><label><input type="checkbox" name="fill" value="yes"${(link.permissions ?? []).includes(FILL_SIGN_IN) ? ' checked' : ''}> Let PointWise Sync fill in my sign-in, so scheduled reads work without me</label></p>
<label for="u">Username or member number</label><input id="u" type="text" name="username" autocomplete="username" value="${esc(link.username ?? '')}">
<label for="p">Password</label><input id="p" type="password" name="password" autocomplete="current-password"${hasCred ? ' placeholder="leave empty to keep the saved one"' : ''}>
<p class="note">Only with the box ticked: your password is encrypted in ${esc(this.cfg.displayName)}'s vault and handed only to your paired PointWise Sync, for the read it is doing, over HTTPS or on this computer. It is never written to disk there, never logged, never shown to the app that sent you here and never given to an AI model. A CAPTCHA or verification code still waits for you. Untick the box to delete the saved password.</p>`
        : link.tier === 'AGENT'
        ? `<label for="u">Username or member number</label><input id="u" type="text" name="username" autocomplete="username" value="${esc(link.username ?? '')}" required><label for="p">Password</label><input id="p" type="password" name="password" autocomplete="current-password"${hasCred ? ' placeholder="leave empty to keep the saved one"' : ' required'}>
<p class="note">${hasCred ? 'PointWise handed over your saved sign-in for this account; review and confirm consent below to activate syncing, or enter a new password to replace it. ' : ''}Your password is encrypted in ${esc(this.cfg.displayName)}'s vault. It is never shown to the app that sent you here, never logged and never given to an AI model. ${esc(this.cfg.displayName)} signs in only when no saved session works, never more than the safety limits allow, and stops and asks you on any CAPTCHA or verification code.</p>`
        : `<p class="note">You will continue to ${esc(link.tier === 'EMAIL' ? 'your email provider' : name)} to allow read-only access.${link.tier === 'EMAIL' ? ' Only messages from known loyalty programs are read; message text is not stored.' : ''}</p>`;
    return page(
      `Connect ${name}`,
      `<h1>Connect ${esc(name)}</h1><p>For ${esc(link.member.displayName)}.</p><form method="post"><p><label><input type="checkbox" name="consent" value="yes" required> ${esc(this.consentText())}</label></p>${extras}${creds}<button type="submit">${link.tier === 'AGENT' ? 'Connect' : 'Continue'}</button></form>`,
    );
  }

  @Post('connect/:token')
  async connect(@Param('token') token: string, @Body() body: Record<string, string>, @Res() res: Response) {
    const html = (s: string) => res.type('html').send(s);
    const t = readToken<{ l: string }>(this.cfg.masterKey, 'connect', token);
    const link = t ? await this.prisma.providerLink.findUnique({ where: { id: t.l } }) : null;
    if (!link) return html(page('Link expired', '<h1>This link has expired</h1>'));
    if (body.consent !== 'yes') return html(page('Consent needed', '<h1>Consent is needed</h1><p>Go back and tick the box to continue.</p>'));
    const connector = this.registry.get(link.provider, link.tier as Tier);
    if (!connector) return html(page('Unavailable', '<h1>This connection is not available</h1>'));
    const permissions = this.extrasFor(link.provider, link.tier as Tier).filter((x) => body[`perm_${x.permission}`] === 'yes').map((x) => x.permission);
    await this.prisma.providerLink.update({ where: { id: link.id }, data: { consentAt: new Date(), consentText: this.consentText(), permissions } });
    await this.audit.log({ tenantId: link.tenantId, actor: 'member', action: 'APPROVAL', provider: link.provider, linkId: link.id, outcome: 'CONSENTED', detail: { permissions } });
    const engine = await this.engineOf(link.provider, link.tier as Tier);
    const ctx = this.ctxFor(link, engine);
    if (link.tier === 'AGENT' && engine === 'LOCAL') {
      // the member's own browser keeps its own session; a headless session saved earlier is dropped. The password stays
      // only when the member asked PointWise Sync to fill in their sign-in (a new one replaces it; empty keeps it).
      const fill = body.fill === 'yes';
      const username = (body.username ?? '').trim().slice(0, 200);
      const fresh = fill && !!username && !!body.password;
      if (fill && !fresh && !ctx.vaultRefs.credential) return html(page('Missing details', '<h1>Enter your username and password</h1><p>PointWise Sync needs them to fill in your sign-in. Or go back and untick the box to sign in yourself.</p>'));
      for (const name of fresh || !fill ? ['credential', 'session'] : ['session'])
        if (ctx.vaultRefs[name]) {
          await this.vault.delete(link.tenantId, { ref: ctx.vaultRefs[name] }).catch(() => undefined);
          delete ctx.vaultRefs[name];
        }
      delete ctx.vaultRefs.sessionExpiresAt;
      const perms = fill ? [...permissions.filter((x) => x !== FILL_SIGN_IN), FILL_SIGN_IN] : permissions.filter((x) => x !== FILL_SIGN_IN);
      await this.prisma.providerLink.update({ where: { id: link.id }, data: { vaultRefs: ctx.vaultRefs, permissions: perms, ...(fresh ? { username } : !fill ? { username: null } : {}) } });
      await connector.connect(ctx, fresh ? { username, password: body.password } : {});
      await this.audit.log({ tenantId: link.tenantId, actor: 'member', action: 'APPROVAL', provider: link.provider, linkId: link.id, outcome: 'LOCAL_RUNNER', detail: { fillSignIn: fill } });
      if (fresh) await this.audit.log({ tenantId: link.tenantId, actor: 'member', action: 'SECRET_WRITE', provider: link.provider, linkId: link.id, outcome: 'CREDENTIAL_STORED' });
      await this.activate(link);
      return html(page('Connected', `<h1 class="ok">Connected</h1><p>${esc(this.catalog.info(link.provider).name)} will be read by PointWise Sync on your computer. ${fill ? 'It fills in your sign-in itself; a CAPTCHA or verification code still waits for you in its window.' : 'When its window asks, sign in there.'} You can close this page.</p>`));
    }
    if (link.tier === 'AGENT') {
      const username = (body.username ?? '').trim().slice(0, 200);
      const keepSaved = !body.password && !!ctx.vaultRefs.credential;
      if (keepSaved && username && link.username && username !== link.username) return html(page('Missing details', '<h1>Enter the password for the new username</h1><p>The saved password belongs to the username you had before.</p>'));
      if (!keepSaved && (!username || !body.password)) return html(page('Missing details', '<h1>Enter your username and password</h1>'));
      if (!keepSaved) {
        if (ctx.vaultRefs.credential) await this.vault.delete(link.tenantId, { ref: ctx.vaultRefs.credential }).catch(() => undefined);
        delete ctx.vaultRefs.credential;
        await connector.connect(ctx, { username, password: body.password });
        await this.prisma.providerLink.update({ where: { id: link.id }, data: { username } });
        await this.audit.log({ tenantId: link.tenantId, actor: 'member', action: 'SECRET_WRITE', provider: link.provider, linkId: link.id, outcome: 'CREDENTIAL_STORED' });
      }
      await this.activate(link);
      return html(page('Connected', `<h1 class="ok">Connected</h1><p>${esc(this.catalog.info(link.provider).name)} (${esc(mask(username || link.username || ''))}) will sync shortly. You can close this page.</p>`));
    }
    const oauth = (connector as unknown as { oauth?: OAuthConfig }).oauth;
    if (!oauth) return html(page('Unavailable', '<h1>This connection is not available</h1>'));
    const { verifier, challenge } = pkcePair();
    const ref = await this.vault.put(link.tenantId, 'pkce', verifier);
    await ctx.saveRef('pkce', ref.ref);
    const state = signToken(this.cfg.masterKey, 'oauth', { l: link.id }, 15 * 60);
    return res.redirect(302, authorizeUrl(oauth, state, challenge, this.redirectUri()));
  }

  @Get('oauth/callback')
  async callback(@Query('state') state: string, @Query('code') code: string, @Query('error') error: string, @Res() res: Response) {
    const html = (s: string) => res.type('html').send(s);
    const t = readToken<{ l: string }>(this.cfg.masterKey, 'oauth', state);
    const link = t ? await this.prisma.providerLink.findUnique({ where: { id: t.l } }) : null;
    if (!link) return html(page('Link expired', '<h1>This link has expired</h1>'));
    if (error || !code) return html(page('Not connected', '<h1 class="warn">Not connected</h1><p>Access was not granted. You can start again from the app.</p>'));
    const connector = this.registry.get(link.provider, link.tier as Tier);
    const ctx = this.ctxFor(link);
    if (!connector || !ctx.vaultRefs.pkce) return html(page('Link expired', '<h1>This link has expired</h1>'));
    const verifier = await this.vault.get(link.tenantId, { ref: ctx.vaultRefs.pkce });
    try {
      await connector.connect(ctx, { code, codeVerifier: verifier, redirectUri: this.redirectUri() });
    } catch {
      return html(page('Not connected', '<h1 class="warn">Not connected</h1><p>The provider did not accept the authorization. Start again from the app.</p>'));
    } finally {
      await this.vault.delete(link.tenantId, { ref: ctx.vaultRefs.pkce }).catch(() => undefined);
      delete ctx.vaultRefs.pkce;
      await this.prisma.providerLink.update({ where: { id: link.id }, data: { vaultRefs: ctx.vaultRefs } });
    }
    await this.audit.log({ tenantId: link.tenantId, actor: 'member', action: 'SECRET_WRITE', provider: link.provider, linkId: link.id, outcome: 'GRANT_STORED' });
    await this.activate(link);
    return html(page('Connected', `<h1 class="ok">Connected</h1><p>${esc(link.tier === 'EMAIL' ? 'Your mailbox' : this.catalog.info(link.provider).name)} will sync shortly. You can close this page.</p>`));
  }

  @Get('approve/:token')
  @Header('Content-Type', 'text/html; charset=utf-8')
  async approvePage(@Param('token') token: string) {
    const t = readToken<{ a: string }>(this.cfg.masterKey, 'approve', token);
    const a = t ? await this.prisma.humanApproval.findUnique({ where: { id: t.a }, include: { link: true } }) : null;
    if (!a || a.status !== 'OPEN') return page('Nothing to do', '<h1>Nothing to do</h1><p>This request was already handled or has expired.</p>');
    const name = this.catalog.info(a.link.provider).name;
    if (a.kind === 'CONSENT') {
      const connect = `${this.cfg.publicUrl}/connect/${signToken(this.cfg.masterKey, 'connect', { l: a.linkId }, 30 * 60)}`;
      return page(`Reconnect ${name}`, `<h1>Reconnect ${esc(name)}</h1><p>${esc(a.prompt)}</p><p><a href="${esc(connect)}">Reconnect</a></p>`);
    }
    if (a.kind === 'MFA' && a.live && a.liveUntil && a.liveUntil > new Date())
      return page(`${name}: verification code`, `<h1>${esc(name)}: verification code</h1><p>${esc(a.prompt)}</p><p class="note">The sign-in is waiting for it now (until ${esc(a.liveUntil.toISOString().slice(11, 16))} UTC).</p><form method="post"><label for="c">Verification code</label><input id="c" type="text" name="code" inputmode="numeric" autocomplete="one-time-code" required><button type="submit">Submit code</button></form>`);
    const local = (await this.engineOf(a.link.provider, a.link.tier as Tier)) === 'LOCAL';
    if (local) return page(`${name}: action needed`, `<h1>${esc(name)}: action needed</h1><p>${esc(a.prompt)}</p><p class="note">Make sure PointWise Sync is running on your computer. After you press Resume, its window opens on ${esc(name)}: complete the step there.</p><form method="post"><button type="submit">Resume</button></form>`);
    const field = a.kind === 'MFA' ? '<label for="c">Verification code</label><input id="c" type="text" name="code" inputmode="numeric" autocomplete="one-time-code" required>' : '<p class="note">Sign in to the program once in your own browser (that usually clears the check), then come back and resume.</p>';
    return page(`${name}: action needed`, `<h1>${esc(name)}: action needed</h1><p>${esc(a.prompt)}</p><form method="post">${field}<button type="submit">${a.kind === 'MFA' ? 'Submit code' : 'Resume'}</button></form>`);
  }

  @Post('approve/:token')
  async approve(@Param('token') token: string, @Body() body: Record<string, string>, @Res() res: Response) {
    const html = (s: string) => res.type('html').send(s);
    const t = readToken<{ a: string }>(this.cfg.masterKey, 'approve', token);
    const a = t ? await this.prisma.humanApproval.findUnique({ where: { id: t.a }, include: { link: true } }) : null;
    if (!a || a.status !== 'OPEN' || a.kind === 'CONSENT') return html(page('Nothing to do', '<h1>Nothing to do</h1>'));
    if (a.kind === 'MFA' && a.live) {
      // the browser is still open: hand the code to the waiting run, do not start another
      const r = await this.sync.submitLiveCode(a.id, null, body.code ?? '');
      if (r === 'BAD_CODE') return html(page('Code needed', '<h1>Enter the code you received</h1>'));
      if (r === 'ACCEPTED') return html(page('Thank you', '<h1 class="ok">Thank you</h1><p>The sign-in continues with your code. You can close this page.</p>'));
      return html(page('Too late', '<h1 class="warn">That sign-in stopped waiting</h1><p>Open the link from the app again to try once more.</p>'));
    }
    const local = (await this.engineOf(a.link.provider, a.link.tier as Tier)) === 'LOCAL';
    const code = a.kind === 'MFA' && !local ? (body.code ?? '').replace(/\s/g, '').slice(0, 12) : null;
    if (a.kind === 'MFA' && !local && !/^[A-Za-z0-9]{4,12}$/.test(code ?? '')) return html(page('Code needed', '<h1>Enter the code you received</h1>'));
    await this.prisma.humanApproval.update({ where: { id: a.id }, data: { status: 'COMPLETED', resolvedAt: new Date() } });
    await this.prisma.providerLink.update({ where: { id: a.linkId }, data: { status: 'ACTIVE' } });
    await this.prisma.linkSyncState.updateMany({ where: { linkId: a.linkId }, data: { backoffUntil: null } });
    await this.audit.log({ tenantId: a.tenantId, actor: 'member', action: a.kind === 'MFA' ? 'MFA' : 'CAPTCHA', provider: a.link.provider, linkId: a.linkId, outcome: 'MEMBER_COMPLETED' });
    const r = await this.sync.runOrQueue(a.linkId, 'RESUME', { mfaCode: code });
    if (r.status === 'QUEUED') return html(page('Resumed', '<h1 class="ok">Resumed</h1><p>PointWise Sync opens a window on your computer: complete the step there. You can close this page.</p>'));
    const ok = r.status === 'OK' || r.status === 'PARTIAL';
    return html(page(ok ? 'Done' : 'Not yet', ok ? '<h1 class="ok">Done</h1><p>Your balances are up to date. You can close this page.</p>' : `<h1 class="warn">Not yet</h1><p>The program still did not let us in (${esc(r.signal ?? r.decision)}). Nothing more will be tried automatically until you act.</p>`));
  }
}
