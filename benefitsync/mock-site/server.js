#!/usr/bin/env node
/**
 * "Mock Bank": a fictional card issuer for BenefitSync tests and demos. Synthetic data only; it imitates no real
 * issuer. No dependencies: `node mock-site/server.js` (PORT, default 4299).
 *
 *   OAuth 2 + PKCE: GET/POST /oauth/authorize, POST /oauth/token        API: GET /api/v1/cards
 *   Web: /web/login, /web/mfa, /web/benefits, /web/offers, POST /web/offers/add      Control: POST /__control, GET /__stats
 * Web users: demo / demo-pass (signs in), mfa / mfa-pass (asks for code 123456), captcha (CAPTCHA page).
 */
const http = require('http');
const crypto = require('crypto');
const PORT = Number(process.env.PORT || 4299);
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

function fresh() {
  return {
    mode: 'normal', // normal | throttle | down | captcha | denied | captcha-on-add
    cards: [
      {
        id: 'card-gold-1',
        product: 'MOCK_GOLD',
        last4: '4321',
        anniversary: '2024-03-15',
        credits: [
          { name: 'Ride credit', usedCents: 500, totalCents: 1500, enrolled: true },
          { name: 'Dining credit', usedCents: 0, totalCents: 5000 },
        ],
        offers: [
          { id: 'off-coffee', merchant: 'Mock Coffee', title: 'Spend $20, get $5 back', spendCents: 2000, rewardCents: 500, expiresAt: day(20), state: 'AVAILABLE' },
          { id: 'off-books', merchant: 'Mock Books', title: '10% back up to $15', percentBp: 1000, capCents: 1500, expiresAt: day(40), state: 'AVAILABLE' },
          { id: 'off-shoes', merchant: 'Mock Shoes', title: 'Spend $100, get $25 back', spendCents: 10000, rewardCents: 2500, expiresAt: day(5), state: 'ADDED' },
        ],
      },
    ],
    codes: new Map(),
    tokens: new Map(),
    refresh: new Map(),
    sessions: new Set(),
    stats: { requests: 0, logins: 0, adds: 0, tokenCalls: 0 },
  };
}
let state = fresh();

const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'Content-Type': typeof body === 'string' ? 'text/html; charset=utf-8' : 'application/json', ...headers });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};
const read = (req) => new Promise((r) => { let b = ''; req.on('data', (c) => { b += c; if (b.length > 1e6) req.destroy(); }); req.on('end', () => r(b)); });
const form = (b) => Object.fromEntries(new URLSearchParams(b));
const cookie = (req, name) => (req.headers.cookie || '').split(';').map((s) => s.trim().split('=')).find(([k]) => k === name)?.[1];
const html = (t, body) => `<!doctype html><html><head><title>${t}</title></head><body>${body}</body></html>`;
const loginForm = (msg = '') => html('Sign in', `${msg}<form method="post" action="/web/login"><input name="username"><input name="password" type="password"><button type="submit">Sign in</button></form>`);
const esc = (s) => String(s ?? '').replace(/"/g, '&quot;');

const server = http.createServer(async (req, res) => {
  state.stats.requests++;
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const p = url.pathname;
  if (p === '/__control' && req.method === 'POST') {
    const b = JSON.parse((await read(req)) || '{}');
    if (b.reset) state = fresh();
    if (b.mode) state.mode = b.mode;
    if (b.credit) Object.assign(state.cards[0].credits.find((c) => c.name === b.credit.name) || {}, b.credit);
    if (b.offerState) state.cards[0].offers.find((o) => o.id === b.offerState.id).state = b.offerState.state;
    if (b.dropSessions) state.sessions.clear();
    return send(res, 200, { mode: state.mode });
  }
  if (p === '/__stats') return send(res, 200, state.stats);
  if (p === '/health') return send(res, 200, { ok: true });
  if (state.mode === 'down') return send(res, 503, html('Down', 'Service unavailable'));
  if (state.mode === 'throttle') return send(res, 429, html('Slow down', 'Too many requests'));
  if (state.mode === 'denied') return send(res, 403, html('Denied', 'Access denied'));

  // OAuth
  if (p === '/oauth/authorize' && req.method === 'GET') {
    const q = Object.fromEntries(url.searchParams);
    return send(res, 200, html('Authorize', `<p>Allow BenefitSync to read your Mock Bank cards and offers?</p><form method="post" action="/oauth/authorize">${['redirect_uri', 'state', 'code_challenge'].map((k) => `<input type="hidden" name="${k}" value="${esc(q[k])}">`).join('')}<button type="submit">Allow</button></form>`));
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
      return { access_token: access, refresh_token: refresh, expires_in: 3600 };
    };
    if (b.grant_type === 'authorization_code') {
      const ch = state.codes.get(b.code);
      state.codes.delete(b.code);
      return ch && crypto.createHash('sha256').update(b.code_verifier || '').digest('base64url') === ch ? send(res, 200, issue()) : send(res, 400, { error: 'invalid_grant' });
    }
    if (b.grant_type === 'refresh_token') {
      if (!state.refresh.has(b.refresh_token)) return send(res, 400, { error: 'invalid_grant' });
      state.refresh.delete(b.refresh_token);
      return send(res, 200, issue());
    }
    return send(res, 400, { error: 'unsupported_grant_type' });
  }
  if (p === '/api/v1/cards') {
    const tok = (req.headers.authorization || '').replace(/^Bearer /, '');
    if (!state.tokens.has(tok) || state.tokens.get(tok) < Date.now()) return send(res, 401, { error: 'invalid_token' });
    return send(res, 200, state.cards);
  }

  // Web
  const signed = state.sessions.has(cookie(req, 'mbsid'));
  if (p === '/web/login' && req.method === 'GET') return send(res, 200, loginForm());
  if (p === '/web/login' && req.method === 'POST') {
    state.stats.logins++;
    const b = form(await read(req));
    if (state.mode === 'captcha' || b.username === 'captcha') return send(res, 200, html('Check', '<div class="g-recaptcha"></div><p>Verify you are human</p>'));
    if (b.username === 'mfa' && b.password === 'mfa-pass') return send(res, 200, html('Verify', '<form method="post" action="/web/mfa" data-mfa><p>Enter the code we sent</p><input name="code"><button type="submit">Verify</button></form>'));
    if (b.username === 'demo' && b.password === 'demo-pass') {
      const sid = crypto.randomBytes(12).toString('hex');
      state.sessions.add(sid);
      return send(res, 302, '', { Location: '/web/benefits', 'Set-Cookie': `mbsid=${sid}; Path=/; HttpOnly; Max-Age=604800` });
    }
    return send(res, 200, loginForm('<p>Wrong username or password.</p>'));
  }
  if (p === '/web/mfa' && req.method === 'POST') {
    const b = form(await read(req));
    if (b.code !== '123456') return send(res, 200, html('Verify', '<form method="post" action="/web/mfa" data-mfa><p>Wrong code. Enter the code we sent</p><input name="code"></form>'));
    const sid = crypto.randomBytes(12).toString('hex');
    state.sessions.add(sid);
    return send(res, 302, '', { Location: '/web/benefits', 'Set-Cookie': `mbsid=${sid}; Path=/; HttpOnly; Max-Age=604800` });
  }
  if (!signed && p.startsWith('/web/')) return send(res, 200, loginForm());
  if (state.mode === 'captcha' && p.startsWith('/web/')) return send(res, 200, html('Check', '<div class="cf-turnstile"></div>'));
  if (p === '/web/benefits') {
    const body = state.cards
      .map((c) => `<section data-card="${c.id}" data-product="${c.product}" data-last4="${c.last4}" data-anniversary="${c.anniversary}"><ul>${c.credits.map((b) => `<li data-credit="${esc(b.name)}" data-cardref="${c.id}" data-used="${b.usedCents}" data-total="${b.totalCents}"${b.enrolled === undefined ? '' : ` data-enrolled="${b.enrolled}"`}>${esc(b.name)}</li>`).join('')}</ul></section>`)
      .join('');
    return send(res, 200, html('Benefits', `<nav data-signed-in>Signed in</nav>${body}`));
  }
  if (p === '/web/offers' && req.method === 'GET') {
    const items = state.cards.flatMap((c) => c.offers.map((o) => `<li data-offer="${o.id}" data-cardref="${c.id}" data-merchant="${esc(o.merchant)}" data-title="${esc(o.title)}" data-spend="${o.spendCents ?? ''}" data-reward="${o.rewardCents ?? ''}" data-percent="${o.percentBp ?? ''}" data-cap="${o.capCents ?? ''}" data-expires="${o.expiresAt ?? ''}" data-state="${o.state}"><form method="post" action="/web/offers/add"><input type="hidden" name="offer" value="${o.id}"><button type="submit">Add to card</button></form></li>`));
    return send(res, 200, html('Offers', `<nav data-signed-in>Signed in</nav><ul>${items.join('')}</ul>`));
  }
  if (p === '/web/offers/add' && req.method === 'POST') {
    state.stats.adds++;
    if (state.mode === 'captcha-on-add') return send(res, 200, html('Check', '<div class="g-recaptcha"></div>'));
    const b = form(await read(req));
    const o = state.cards.flatMap((c) => c.offers).find((x) => x.id === b.offer);
    if (o && o.state === 'AVAILABLE') o.state = 'ADDED';
    return send(res, 302, '', { Location: '/web/offers' });
  }
  return send(res, 404, html('Not found', 'Not found'));
});

if (require.main === module) server.listen(PORT, () => console.log(`mock issuer on :${PORT}`));
module.exports = { server, get state() { return state; }, reset: () => { state = fresh(); } };
