/** A tiny fictional site for the platform's engine tests: sign-in, MFA, a data page and one action (add). */
import { createServer, Server } from 'http';
import { AddressInfo } from 'net';

export interface SiteState {
  mode: 'normal' | 'throttle' | 'captcha';
  added: Set<string>;
  logins: number;
  actions: number;
  sessions: Set<string>;
  failConfirm: boolean;
}

export async function startSite(): Promise<{ base: string; state: SiteState; stop: () => Promise<void> }> {
  const state: SiteState = { mode: 'normal', added: new Set(), logins: 0, actions: 0, sessions: new Set(), failConfirm: false };
  const login = '<form method="post" action="/login"><input name="u"><input name="p" type="password"><button type="submit">Go</button></form>';
  const server: Server = createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      const u = new URL(req.url!, 'http://x');
      const form = Object.fromEntries(new URLSearchParams(b));
      const sid = (req.headers.cookie ?? '').match(/sid=(\w+)/)?.[1];
      const signed = !!sid && state.sessions.has(sid);
      const html = (s: string, code = 200, h: Record<string, string> = {}) => res.writeHead(code, { 'Content-Type': 'text/html', ...h }).end(`<html><body>${s}</body></html>`);
      if (state.mode === 'throttle') return html('Too many requests', 429);
      if (u.pathname === '/login' && req.method === 'GET') return html(login);
      if (u.pathname === '/login') {
        state.logins++;
        if (form.u === 'mfa') return html('<form method="post" action="/mfa" data-mfa><input name="code"></form>');
        if (form.u !== 'demo' || form.p !== 'pw') return html(login);
        const s = String(state.logins);
        state.sessions.add(s);
        return html('', 302, { Location: '/data', 'Set-Cookie': `sid=${s}; Max-Age=600` });
      }
      if (u.pathname === '/mfa') {
        if (form.code !== '999999') return html('<form method="post" action="/mfa" data-mfa>Enter the code we sent</form>');
        state.sessions.add('m');
        return html('', 302, { Location: '/data', 'Set-Cookie': 'sid=m; Max-Age=600' });
      }
      if (!signed) return html(login);
      if (state.mode === 'captcha') return html('<div class="g-recaptcha"></div>');
      if (u.pathname === '/data') return html(`<ul>${['o1', 'o2', 'o3'].map((k) => `<li data-key="${k}" data-added="${state.added.has(k)}">${k}</li>`).join('')}</ul>`);
      if (u.pathname === '/add') {
        state.actions++;
        if (!state.failConfirm) state.added.add(form.key);
        return html('', 302, { Location: '/data' });
      }
      html('nope', 404);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, state, stop: () => new Promise((r) => server.close(() => r())) };
}
