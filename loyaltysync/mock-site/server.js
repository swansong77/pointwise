#!/usr/bin/env node
/**
 * A fictional loyalty program for tests and demos ("Mock Hotel" API + "Mock Airline" web pages). Synthetic data
 * only; it imitates no real program. No dependencies: `node mock-site/server.js` (PORT, default 4199).
 *
 *   OAuth 2 + PKCE: GET/POST /oauth/authorize, POST /oauth/token       API: GET /api/v1/me/account
 *   Web: /web/login, /web/mfa, /web/account, /web/certificates           Control (tests): POST /__control, GET /__stats
 * Web users: demo / demo-pass (signs in), mfa / mfa-pass (asks for code 123456), captcha (CAPTCHA page),
 *            locked (account locked), anything else (wrong password).
 */
const http = require('http');
const crypto = require('crypto');
const PORT = Number(process.env.PORT || 4199);
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

const state = {
  mode: 'normal', // normal | throttle | down | captcha | denied
  account: { balance: 125000, pending: 2000, expiresAt: day(45), accountNumber: 'MH00012345678', status: { level: 'Gold', validThrough: day(50), progress: 22, required: 40 }, certificates: [{ id: 'fn-1', category: 'FREE_NIGHT', name: 'Mock Hotel Free Night (up to 40,000)', expiresAt: day(25), quantity: 1 }] },
  web: { balance: 48200, expires: day(80), account: 'MA9876543', status: 'Silver', statusThrough: day(200), certificates: [{ id: 'cc-1', category: 'COMPANION', expires: day(70), value: '', name: 'Mock Airline Companion Certificate' }, { id: 'tc-1', category: 'TRAVEL_CREDIT', expires: day(20), value: '12500', name: 'Mock Airline Travel Credit' }] },
  codes: new Map(), tokens: new Map(), refresh: new Map(), sessions: new Set(),
  stats: { requests: 0, logins: 0, tokenCalls: 0, apiCalls: 0 },
};

const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'Content-Type': typeof body === 'string' ? 'text/html; charset=utf-8' : 'application/json', ...headers });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};
const read = (req) => new Promise((r) => { let b = ''; req.on('data', (c) => { b += c; if (b.length > 1e6) req.destroy(); }); req.on('end', () => r(b)); });
const form = (b) => Object.fromEntries(new URLSearchParams(b));
const cookie = (req, name) => (req.headers.cookie || '').split(';').map((s) => s.trim().split('=')).find(([k]) => k === name)?.[1];
const html = (t, body) => `<!doctype html><html><head><title>${t}</title></head><body>${body}</body></html>`;
const loginForm = (msg = '') => html('Sign in', `${msg}<form method="post" action="/web/login"><input name="username"><input name="password" type="password"><button type="submit">Sign in</button></form>`);

const server = http.createServer(async (req, res) => {
  state.stats.requests++;
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const p = url.pathname;
  if (p === '/__control' && req.method === 'POST') {
    const b = JSON.parse((await read(req)) || '{}');
    if (b.mode) state.mode = b.mode;
    if (b.account) Object.assign(state.account, b.account);
    if (b.web) Object.assign(state.web, b.web);
    if (b.dropSessions) state.sessions.clear();
    if (b.revokeTokens) { state.tokens.clear(); state.refresh.clear(); }
    return send(res, 200, { mode: state.mode });
  }
  if (p === '/__stats') return send(res, 200, state.stats);
  if (p === '/health') return send(res, 200, { ok: true });
  if (state.mode === 'down') return send(res, 503, html('Down', 'Service unavailable'));
  if (state.mode === 'throttle') return send(res, 429, html('Slow down', 'Too many requests'));
  if (state.mode === 'denied') return send(res, 403, html('Denied', 'Access denied'));

  // ── OAuth ──
  if (p === '/oauth/authorize' && req.method === 'GET') {
    const q = Object.fromEntries(url.searchParams);
    return send(res, 200, html('Authorize', `<p>Allow LoyaltySync to read your Mock Hotel balance?</p><form method="post" action="/oauth/authorize">${['redirect_uri', 'state', 'code_challenge', 'scope'].map((k) => `<input type="hidden" name="${k}" value="${(q[k] || '').replace(/"/g, '&quot;')}">`).join('')}<button type="submit">Allow</button></form>`));
  }
  if (p === '/oauth/authorize' && req.method === 'POST') {
    const b = form(await read(req));
    const code = crypto.randomBytes(12).toString('hex');
    state.codes.set(code, b.code_challenge);
    const to = new URL(b.redirect_uri);
    to.searchParams.set('code', code);
    to.searchParams.set('state', b.state);
    return send(res, 302, '', { Location: to.toString() });
  }
  if (p === '/oauth/token' && req.method === 'POST') {
    state.stats.tokenCalls++;
    const b = form(await read(req));
    const issue = () => {
      const access = crypto.randomBytes(16).toString('hex');
      const refresh = crypto.randomBytes(16).toString('hex');
      state.tokens.set(access, Date.now() + 3600e3);
      state.refresh.set(refresh, true);
      return { access_token: access, refresh_token: refresh, expires_in: 3600, token_type: 'Bearer' };
    };
    if (b.grant_type === 'authorization_code') {
      const challenge = state.codes.get(b.code);
      state.codes.delete(b.code);
      const ok = challenge && crypto.createHash('sha256').update(b.code_verifier || '').digest('base64url') === challenge;
      return ok ? send(res, 200, issue()) : send(res, 400, { error: 'invalid_grant' });
    }
    if (b.grant_type === 'refresh_token') {
      if (!state.refresh.has(b.refresh_token)) return send(res, 400, { error: 'invalid_grant' });
      state.refresh.delete(b.refresh_token); // rotation: each refresh token works once
      return send(res, 200, issue());
    }
    return send(res, 400, { error: 'unsupported_grant_type' });
  }
  if (p === '/api/v1/me/account') {
    state.stats.apiCalls++;
    const tok = (req.headers.authorization || '').replace(/^Bearer /, '');
    if (!state.tokens.has(tok) || state.tokens.get(tok) < Date.now()) return send(res, 401, { error: 'invalid_token' });
    return send(res, 200, state.account);
  }

  // ── Web ──
  const signedIn = state.sessions.has(cookie(req, 'mocksid'));
  if (p === '/web/login' && req.method === 'GET') return send(res, 200, loginForm());
  if (p === '/web/login' && req.method === 'POST') {
    state.stats.logins++;
    const b = form(await read(req));
    if (state.mode === 'captcha' || b.username === 'captcha') return send(res, 200, html('Check', '<div class="g-recaptcha" data-sitekey="x"></div><p>Verify you are human</p>'));
    if (b.username === 'locked') return send(res, 200, html('Locked', '<p>Your account is temporarily locked.</p>'));
    if (b.username === 'mfa' && b.password === 'mfa-pass') return send(res, 200, html('Verify', '<form method="post" action="/web/mfa" data-mfa><p>Enter the code we sent</p><input name="code"><button type="submit">Verify</button></form>'));
    if (b.username === 'demo' && b.password === 'demo-pass') {
      const sid = crypto.randomBytes(12).toString('hex');
      state.sessions.add(sid);
      return send(res, 302, '', { Location: '/web/account', 'Set-Cookie': `mocksid=${sid}; Path=/; HttpOnly; Max-Age=604800` });
    }
    return send(res, 200, loginForm('<p>Wrong username or password.</p>'));
  }
  if (p === '/web/mfa' && req.method === 'POST') {
    const b = form(await read(req));
    if (b.code !== '123456') return send(res, 200, html('Verify', '<form method="post" action="/web/mfa" data-mfa><p>Wrong code. Enter the code we sent</p><input name="code"></form>'));
    const sid = crypto.randomBytes(12).toString('hex');
    state.sessions.add(sid);
    return send(res, 302, '', { Location: '/web/account', 'Set-Cookie': `mocksid=${sid}; Path=/; HttpOnly; Max-Age=604800` });
  }
  if (p === '/web/account') {
    if (!signedIn) return send(res, 200, loginForm());
    if (state.mode === 'captcha') return send(res, 200, html('Check', '<div class="cf-turnstile"></div>'));
    const w = state.web;
    return send(res, 200, html('Account', `<nav data-signed-in>Signed in</nav><div data-balance="${w.balance}" data-expires="${w.expires}" data-account="${w.account}" data-status="${w.status}" data-status-through="${w.statusThrough}">Balance</div>`));
  }
  if (p === '/web/certificates') {
    if (!signedIn) return send(res, 200, loginForm());
    return send(res, 200, html('Certificates', `<nav data-signed-in>Signed in</nav><ul>${state.web.certificates.map((c) => `<li data-cert="${c.id}" data-category="${c.category}" data-expires="${c.expires}" data-value="${c.value}">${c.name}</li>`).join('')}</ul>`));
  }
  return send(res, 404, html('Not found', 'Not found'));
});

if (require.main === module) server.listen(PORT, () => console.log(`mock loyalty site on :${PORT}`));
module.exports = { server, state };
