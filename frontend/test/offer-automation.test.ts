import { describe, expect, it } from 'vitest';
import { actionable, centsText, decisionPhrase, describeRule, dollarsToCents, progressLine, RULE_EXAMPLES, scoreTone, syncFinished } from '@/lib/offer-automation';
import { checkPage, hostMatches, issuerForHost, joinFrames, lastDigits, normalizeServer, pageAddScript, pageTextScript, sha256Hex, statementLinksScript, tokenLooksValid, trimText } from '../../extension-offers/src/capture';
import { ISSUERS } from '../../extension-offers/src/issuers.generated';

describe('offer automation helpers', () => {
  it('names the decision for a score', () => {
    expect(decisionPhrase(98)).toBe('Should Prioritize');
    expect(decisionPhrase(70)).toBe('Should Add');
    expect(decisionPhrase(40)).toBe('Should Review');
    expect(decisionPhrase(15)).toBe('Should Ignore');
    expect(decisionPhrase(null)).toBe('Not Scored');
    expect(scoreTone(90)).toBe('green');
    expect(scoreTone(40)).toBe('amber');
    expect(scoreTone(10)).toBe('slate');
    expect(scoreTone(null)).toBe('slate');
  });

  it('parses dollars into cents and back', () => {
    expect(dollarsToCents('$25')).toBe(2500);
    expect(dollarsToCents('1,200.50')).toBe(120050);
    expect(dollarsToCents('abc')).toBeNull();
    expect(dollarsToCents('1.234')).toBeNull();
    expect(centsText('2500')).toBe('$25.00');
    expect(centsText('travel')).toBe('travel');
  });

  it('describes rules in plain words', () => {
    expect(describeRule({ kind: 'ALWAYS', matcher: 'MERCHANT', matcherValue: 'Hilton' })).toBe('Always add offers from Hilton');
    expect(describeRule({ kind: 'NEVER', matcher: 'CATEGORY', matcherValue: 'gambling' })).toBe('Never add gambling offers');
    expect(describeRule({ kind: 'ALWAYS', matcher: 'MIN_VALUE', matcherValue: '2500' })).toBe('Always add offers worth $25.00 or more');
    expect(describeRule({ kind: 'ALWAYS', matcher: 'OFFER_TYPE', matcherValue: 'STATEMENT_CREDIT' })).toBe('Always add statement credit offers');
    expect(describeRule({ kind: 'NEVER', matcher: 'KEYWORD', matcherValue: 'lottery' })).toBe('Never add offers mentioning “lottery”');
    expect(describeRule({ kind: 'ALWAYS', matcher: 'SPEND_HISTORY', matcherValue: '' })).toMatch(/already spend/);
    expect(RULE_EXAMPLES.map((r) => r.label)).toEqual(expect.arrayContaining(['Always Add Hilton Offers', 'Never Add Gambling Offers', 'Never Add Crypto Offers', 'Never Add Subscription Offers', 'Always Add Offers Over $25']));
  });

  it('knows when a sync is finished and what can be added', () => {
    expect(syncFinished(undefined)).toBe(true);
    expect(syncFinished({ runs: [], done: false })).toBe(false);
    expect(progressLine({ processed: 2, found: 14, added: 3, errors: 1, warnings: 0 }, 3)).toBe('2 of 3 account(s) processed · 14 offer(s) found · 3 added · 1 error(s) · 0 warning(s)');
    expect(actionable({ status: 'AVAILABLE', decision: 'RECOMMENDED' })).toBe(true);
    expect(actionable({ status: 'AVAILABLE', decision: 'IGNORED' })).toBe(false);
    expect(actionable({ status: 'ENROLLED', decision: 'ENROLLED' })).toBe(false);
  });
});

describe('Cards extension helpers (offers, statements)', () => {
  it('matches issuer domains and subdomains only', () => {
    expect(hostMatches('www.chase.com', ['chase.com'])).toBe(true);
    expect(hostMatches('secure.bankofamerica.com', ['bankofamerica.com'])).toBe(true);
    expect(hostMatches('chase.com.evil.test', ['chase.com'])).toBe(false);
    expect(hostMatches('notchase.com', ['chase.com'])).toBe(false);
    expect(issuerForHost('global.americanexpress.com', ISSUERS)?.name).toBe('American Express');
    expect(issuerForHost('onlinebanking.53.com', ISSUERS)?.code).toBe('FIFTH_THIRD');
    expect(issuerForHost('example.com', ISSUERS)).toBeNull();
    expect(ISSUERS.length).toBeGreaterThanOrEqual(39);
  });

  it('only reads secure pages on a known bank, and keeps statement links off where the terms forbid scripts', () => {
    expect(checkPage('https://secure.chase.com/offers', ISSUERS)).toMatchObject({ ok: true });
    const chase = checkPage('https://www.chase.com/x', ISSUERS);
    expect(chase.ok && chase.issuer.scripted).toBe(false);
    if (chase.ok) expect(chase.issuer.termsNote.length).toBeGreaterThan(20);
    expect(checkPage('http://www.chase.com/', ISSUERS)).toMatchObject({ ok: false });
    expect(checkPage('https://example.com/', ISSUERS)).toMatchObject({ ok: false });
    expect(checkPage('not a url', ISSUERS)).toMatchObject({ ok: false });
  });

  it('accepts https servers (and http only on this computer or the home network) and plausible tokens', () => {
    expect(normalizeServer('https://pointwise.example/anything')).toBe('https://pointwise.example');
    expect(normalizeServer('http://localhost:4000/x')).toBe('http://localhost:4000');
    expect(normalizeServer('http://192.168.1.20:3000/x')).toBe('http://192.168.1.20:3000');
    expect(normalizeServer('http://pointwise.example')).toBeNull();
    expect(normalizeServer('nonsense')).toBeNull();
    expect(tokenLooksValid('pw_pat_' + 'a'.repeat(30))).toBe(true);
    expect(tokenLooksValid('pw_pat_short')).toBe(false);
    expect(tokenLooksValid('other_' + 'a'.repeat(30))).toBe(false);
  });

  it('trims and hashes page text, and masks card numbers', async () => {
    expect(trimText('  a  b \n\n  c  ')).toBe('a b\nc');
    expect(trimText('x'.repeat(70_000))).toHaveLength(60_000);
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(lastDigits('4111 1111 1111 1234')).toBe('11234');
    expect(lastDigits('')).toBeNull();
  });

  it('lists only links that look like statements, reading text and addresses but no fields', () => {
    document.body.innerHTML = `
      <table><tr><td>Nov 30, 2026</td><td><a href="https://bank.example/st/11">Download</a></td></tr></table>
      <a href="https://bank.example/st/10.pdf">Statement Oct 31, 2026</a>
      <a href="https://bank.example/rewards">Rewards</a>
      <a href="http://bank.example/st/9.pdf">Statement (insecure)</a>
      <input value="Statement 1234567890">`;
    const links = statementLinksScript();
    expect(links.map((l) => l.href)).toEqual(['https://bank.example/st/11', 'https://bank.example/st/10.pdf']);
    expect(links[0].label).toContain('Nov 30, 2026');
    expect(JSON.stringify(links)).not.toContain('1234567890');
  });

  it('reads visible text only: no form fields, scripts or passwords', () => {
    document.body.innerHTML = '<div>Hilton: Spend $500, get $100 back</div><input type="password" value="hunter2"><script>secret()</script><textarea>private</textarea>';
    const text = pageTextScript().text;
    expect(text).toContain('Hilton');
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('secret');
    expect(text).not.toContain('private');
  });

  it('reads one element per line, open shadow roots and collapsed accordion panels, but nothing else hidden', () => {
    document.body.innerHTML = `
      <section><h3>$300 Digital Entertainment Credit</h3><div>Earned this Year: $275</div><span>$0 Earned Dec</span></section>
      <button aria-expanded="false" aria-controls="more">Show more</button><div id="more" style="display:none"><p>$120 Uber One Credit</p><p>$109 Earned</p></div>
      <div style="display:none">Hidden promo $999</div>
      <amex-card id="host"></amex-card>`;
    const root = document.getElementById('host')!.attachShadow({ mode: 'open' });
    root.innerHTML = '<div>Shake Shack</div><div>Earn 10% back on purchases, up to a total of $4</div><div>Expires 12/20/26</div>';
    const r = pageTextScript();
    const lines = r.text.split('\n');
    expect(lines).toEqual(expect.arrayContaining(['$300 Digital Entertainment Credit', 'Earned this Year: $275', '$0 Earned Dec', '$109 Earned', 'Shake Shack', 'Expires 12/20/26']));
    expect(r.text).not.toContain('Hidden promo');
    expect(r).toMatchObject({ shadowRoots: 1, collapsed: 1 });
  });

  it('reads amounts and words laid out as separate boxes as separate words', () => {
    document.body.innerHTML = '<div><span style="display:inline-block">$0</span><span style="display:inline-block">Earned</span><span style="display:inline-block">Dec</span></div><div><span style="display:inline-flex">$25</span><span style="display:inline-flex">To Go</span></div><div><b>Door</b>Dash</div>';
    expect(pageTextScript().text.split('\n')).toEqual(['$0 Earned Dec', '$25 To Go', 'DoorDash']);
  });

  it("reads an account picker's chosen card only, never its other options", () => {
    document.body.innerHTML = '<label>Card</label><select><option>Sapphire Reserve (...4321)</option><option selected>Freedom Unlimited (...5678)</option></select><div>Chase Offers</div>';
    const text = pageTextScript().text;
    expect(text).toContain('Freedom Unlimited (...5678)');
    expect(text).not.toContain('4321');
  });

  it("keeps only frames on the bank's own domains, top frame first", () => {
    const f = (host: string, text: string) => ({ text, host, path: '/benefits', shadowRoots: 0, collapsed: 1 });
    const j = joinFrames([f('global.americanexpress.com', 'top'), f('ads.example.com', 'ad'), undefined, f('www.americanexpress.com', 'tracker')], ['americanexpress.com']);
    expect(j).toEqual({ text: 'top\ntracker', path: '/benefits', facts: { frames: 2, shadowRoots: 0, collapsed: 2, textLength: 11 } });
  });

  it('presses only the Add button of the approved offer and reports the rest', () => {
    document.body.innerHTML = `
      <section><p>Hilton - Spend $500, get $100</p><button id="h">Add to Card</button></section>
      <section><p>Corner Coffee - $2 back</p><button id="c">Add to Card</button></section>
      <section><p>Marriott - $50 back</p><button id="m">Added</button></section>
      <section><p>Twin Shop - $5</p><button>Add</button></section><section><p>Twin Shop - $9</p><button>Add</button></section>`;
    const clicked: string[] = [];
    document.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => clicked.push(b.id || b.parentElement!.textContent!.slice(0, 8))));
    const r = pageAddScript([
      { externalId: 'a', cardKey: 'k', merchantText: 'Hilton' },
      { externalId: 'b', cardKey: 'k', merchantText: 'Marriott' },
      { externalId: 'c', cardKey: 'k', merchantText: 'Nowhere' },
      { externalId: 'd', cardKey: 'k', merchantText: 'Twin Shop' },
      { externalId: 'e', cardKey: 'k', merchantText: ' ' },
    ]);
    expect(r.map((x) => x.outcome)).toEqual(['SUCCESS', 'ALREADY_ADDED', 'FAILURE', 'FAILURE', 'FAILURE']);
    expect(clicked).toEqual(['h']);
    expect(r[3].message).toMatch(/More than one/);
    expect(r[2].message).toMatch(/not found/);
  });
});

describe('BenefitSync gap refusal', () => {
  it('offers "sync anyway" only when BenefitSync refused because of its minimum gap', async () => {
    const { gapRefusal } = await import('../src/lib/offer-automation');
    expect(gapRefusal({ accountId: 'a', remote: { status: 'SKIPPED', decision: 'last sync 7.0 h ago (minimum 12 h)' } })).toBe(true);
    expect(gapRefusal({ accountId: 'a', remote: { status: 'SKIPPED', decision: 'backing off until 2026-12-01T02:26:53Z' } })).toBe(false);
    // BenefitSync says a back-off after an outage may be overridden
    expect(gapRefusal({ accountId: 'a', remote: { status: 'SKIPPED', decision: 'backing off until 2026-12-01T02:26:53Z (the site was not available)', overridable: true } })).toBe(true);
    expect(gapRefusal({ accountId: 'a', remote: { status: 'SKIPPED', decision: '1 syncs today (cap 1)' } })).toBe(false);
    expect(gapRefusal({ accountId: 'a', remote: { status: 'OK', decision: 'reusing session' } })).toBe(false);
    expect(gapRefusal({ accountId: null, remote: { status: 'SKIPPED', decision: 'last sync 1 h ago (minimum 12 h)' } })).toBe(false);
    expect(gapRefusal({ accountId: 'a', remote: null })).toBe(false);
  });
});
