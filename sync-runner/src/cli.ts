#!/usr/bin/env node
/**
 * PointWise Sync, the command line behind `bash sync.sh`:
 *
 *   setup                      guided: pick your programs, turn each on, pair this computer, start the runner
 *   providers                  every recipe, and whether it is on and where it runs
 *   enable <P> [--engine E]    turn one provider on (shows its terms note; you type yes)
 *   disable <P>                turn it off again
 *   engine <P> local|headless|default
 *   test <P> [--headless]      run a recipe once in your browser and print what it read (nothing is saved)
 *   teach <P> | teach new      record a recipe by pointing at the values on the page
 *   pair                       pair this computer with both services
 *   runner run|start|stop|status
 *   agent install|remove       start the runner at login (macOS launchd)
 *   status
 */
import { execFileSync, spawn } from 'child_process';
import { existsSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { ApiError, ServiceApi } from './api';
import { ask, yes } from './prompt';
import { parseRecipe, Recipe } from './platform/connectors/agent/recipe';
import { runLoop, runRecipe } from './runner';
import { ensureHome, HOME, loadConfig, LOG, PID, profileDir, REPO, saveConfig, serviceInfo, ServiceName, SERVICES } from './settings';
import { teach } from './teach';

const VERSION = '0.1.0';
const LABEL = 'com.pointwise.sync-runner';
const PLIST = join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
const c = (n: number) => (s: string) => (process.stdout.isTTY ? `\x1b[${n}m${s}\x1b[0m` : s);
const bold = c(1);
const green = c(32);
const yellow = c(33);
const red = c(31);
const dim = c(2);

interface Row {
  provider: string;
  name: string;
  service: ServiceName;
  verified: boolean;
  source: 'starter' | 'recorded';
  prohibited: boolean;
  termsNote: string;
  defaultEngine: 'LOCAL' | 'HEADLESS';
  engine: 'LOCAL' | 'HEADLESS' | null;
  enabled: boolean;
  acceptedBy: string | null;
  acceptedAt: string | null;
  pages: string[];
}

const admin = (s: ServiceName) => new ServiceApi(serviceInfo(s).url, serviceInfo(s).adminKey);
const effective = (r: Row) => r.engine ?? r.defaultEngine;

async function rows(): Promise<Row[]> {
  const out: Row[] = [];
  for (const s of SERVICES) {
    try {
      out.push(...(await admin(s).get<Row[]>('/v1/admin/recipes')).map((r) => ({ ...r, service: s })));
    } catch (e) {
      console.log(yellow(`! ${s}: ${(e as Error).message}`));
    }
  }
  return out;
}

async function find(p: string): Promise<Row> {
  const code = p.toUpperCase();
  const r = (await rows()).find((x) => x.provider === code);
  if (!r) throw new Error(`No recipe for ${code} yet. Record one first: bash sync.sh teach ${code}   (every program: bash sync.sh providers)`);
  return r;
}

/** The service's catalog: every program it knows, with or without a recipe. */
async function catalogOf(s: ServiceName): Promise<Array<{ code: string; name: string }>> {
  try {
    return (await admin(s).get<Array<{ code: string; name: string }>>('/v1/admin/catalog')).filter((x) => !x.code.startsWith('MOCK_'));
  } catch {
    return [];
  }
}

/** Programs in the catalogs with no recipe yet: listed so every program can be set up (recorded with teach). */
async function printRecordable(list: Row[]) {
  for (const s of SERVICES) {
    const have = new Set(list.filter((r) => r.service === s).map((r) => r.provider));
    const rest = (await catalogOf(s)).filter((x) => !have.has(x.code));
    if (!rest.length) continue;
    console.log(bold(`\n${s === 'loyaltysync' ? 'More loyalty programs' : 'More banks and card issuers'}, no recipe yet`) + dim('  (record one: bash sync.sh teach <CODE>)'));
    for (const x of rest) console.log(`       ${x.name.padEnd(36)} ${dim(x.code)}`);
  }
}

function printRows(list: Row[]) {
  let i = 0;
  for (const s of SERVICES) {
    const mine = list.filter((r) => r.service === s);
    if (!mine.length) continue;
    console.log(bold(`\n${s === 'loyaltysync' ? 'LoyaltySync (loyalty programs)' : 'BenefitSync (card benefits and offers)'}`));
    for (const r of mine) {
      i++;
      const state = r.enabled ? green('on ') : dim('off');
      const where = effective(r) === 'LOCAL' ? 'your browser' : 'headless';
      const flags = [r.verified ? '' : yellow('unverified'), r.source === 'recorded' ? 'taught' : '', r.prohibited ? red('terms forbid automation') : ''].filter(Boolean).join(', ');
      console.log(`  ${String(i).padStart(2)}. ${state}  ${r.name.padEnd(32)} ${dim(r.provider.padEnd(16))} ${where.padEnd(13)} ${flags}`);
    }
  }
}

// ───────── turning providers on ─────────

async function enable(r: Row, engine?: 'LOCAL' | 'HEADLESS'): Promise<boolean> {
  console.log(`\n${bold(r.name)} ${dim(`(${r.provider}, ${r.service})`)}`);
  console.log(`  Terms: ${r.termsNote}`);
  if (r.prohibited) console.log(red(`  Warning: ${r.name}'s terms explicitly forbid automated access. The program may lock or close an account it finds automated.`));
  if (!r.verified) console.log(yellow('  This recipe is a starter that has not been checked on the real site: run `bash sync.sh test ' + r.provider + '` afterwards.'));
  console.log(`  It runs ${effective(engine ? { ...r, engine } : r) === 'LOCAL' ? 'in your own browser on this computer (you sign in there, or tick "fill in my sign-in" on the Connect page to use the saved password)' : 'headless in the service (your password is kept in its vault)'}.`);
  const a = await ask(`  Type ${bold('yes')} to turn on ${r.name} for your own accounts: `);
  if (a.toLowerCase() !== 'yes') {
    console.log(dim('  Left off.'));
    return false;
  }
  const date = new Date().toISOString().slice(0, 10);
  await admin(r.service).put(`/v1/admin/providers/${r.provider}/AGENT`, { termsReviewed: true, termsNote: `Turned on by the owner with sync.sh on ${date}, accepting the terms risk for their own accounts. ${r.termsNote}`.slice(0, 500), acceptedBy: 'owner (sync.sh)', ...(engine ? { engine } : {}) });
  console.log(green(`  ${r.name} is on.`));
  return true;
}

async function disable(r: Row) {
  await admin(r.service).put(`/v1/admin/providers/${r.provider}/AGENT`, { termsReviewed: false });
  console.log(`${r.name} is off. Its connections stop syncing; nothing is deleted.`);
}

// ───────── pairing ─────────

async function pair(services: ServiceName[] = SERVICES): Promise<void> {
  const cfg = loadConfig();
  for (const s of services) {
    const info = serviceInfo(s);
    const have = cfg.pairings[s];
    if (have) {
      try {
        await new ServiceApi(have.url, have.token).get('/v1/runner/recipes');
        console.log(green(`  ${s}: this computer is paired`));
        continue;
      } catch (e) {
        if (!(e instanceof ApiError) || (e.status !== 401 && e.status !== 403)) throw e;
      }
    }
    const { code } = await admin(s).post<{ code: string }>('/v1/admin/runners/pair-code', {});
    const r = await new ServiceApi(info.url, null).post<{ runnerId: string; token: string }>('/v1/runner/pair', { code, name: cfg.name, version: VERSION });
    cfg.pairings[s] = { url: info.url, runnerId: r.runnerId, token: r.token };
    saveConfig(cfg);
    console.log(green(`  ${s}: paired this computer ("${cfg.name}")`));
  }
}

function runnerApi(s: ServiceName): ServiceApi {
  const p = loadConfig().pairings[s];
  if (!p) throw new Error('This computer is not paired yet. Run: bash sync.sh pair');
  return new ServiceApi(p.url, p.token);
}

async function recipeFor(r: Row): Promise<Recipe> {
  if (!loadConfig().pairings[r.service]) await pair([r.service]);
  return parseRecipe(await runnerApi(r.service).get(`/v1/runner/recipes/${r.provider}`));
}

// ───────── the runner process ─────────

const pidAlive = () => {
  if (!existsSync(PID)) return null;
  const pid = Number(readFileSync(PID, 'utf8'));
  try {
    process.kill(pid, 0);
    return pid;
  } catch {
    return null;
  }
};
const agentLoaded = () => {
  if (process.platform !== 'darwin' || !existsSync(PLIST)) return false;
  try {
    execFileSync('launchctl', ['print', `gui/${process.getuid?.()}/${LABEL}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

function startRunner() {
  if (agentLoaded()) {
    execFileSync('launchctl', ['kickstart', '-k', `gui/${process.getuid?.()}/${LABEL}`]);
    return console.log(green('PointWise Sync restarted (login agent).'));
  }
  if (pidAlive()) return console.log('PointWise Sync is already running.');
  ensureHome();
  const out = openSync(LOG, 'a');
  const child = spawn(process.execPath, [__filename, 'runner', 'run'], { detached: true, stdio: ['ignore', out, out] });
  writeFileSync(PID, String(child.pid));
  child.unref();
  console.log(green(`PointWise Sync is running in the background (log: ${LOG}).`));
}

function stopRunner() {
  if (agentLoaded()) {
    execFileSync('launchctl', ['bootout', `gui/${process.getuid?.()}/${LABEL}`]);
    console.log('PointWise Sync stopped and will not start at login. (bash sync.sh agent install turns that back on.)');
  }
  const pid = pidAlive();
  if (pid) {
    process.kill(pid, 'SIGTERM');
    console.log('PointWise Sync stopped.');
  }
  if (existsSync(PID)) unlinkSync(PID);
}

function installAgent() {
  if (process.platform !== 'darwin') throw new Error('The login agent is for macOS. Elsewhere: run `bash sync.sh runner run` under your own service manager.');
  stopRunner();
  mkdirSync(join(homedir(), 'Library', 'LaunchAgents'), { recursive: true });
  const x = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  writeFileSync(
    PLIST,
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>${x(process.execPath)}</string><string>${x(__filename)}</string><string>runner</string><string>run</string></array>
  <key>WorkingDirectory</key><string>${x(REPO)}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>60</integer>
  <key>StandardOutPath</key><string>${x(LOG)}</string>
  <key>StandardErrorPath</key><string>${x(LOG)}</string>
</dict>
</plist>
`,
  );
  execFileSync('launchctl', ['bootstrap', `gui/${process.getuid?.()}`, PLIST]);
  console.log(green(`PointWise Sync starts at login now (${PLIST}).`));
}

function removeAgent() {
  if (agentLoaded()) execFileSync('launchctl', ['bootout', `gui/${process.getuid?.()}/${LABEL}`]);
  if (existsSync(PLIST)) unlinkSync(PLIST);
  console.log('The login agent is removed.');
}

async function runnerStatus() {
  const pid = pidAlive();
  console.log(`  runner: ${agentLoaded() ? green('starts at login (launchd)') : pid ? green(`running (pid ${pid})`) : yellow('not running')}  ${dim(`log ${LOG}`)}`);
  const cfg = loadConfig();
  for (const s of SERVICES) {
    const p = cfg.pairings[s];
    if (!p) {
      console.log(`  ${s}: ${dim('not paired')}`);
      continue;
    }
    try {
      const list = await admin(s).get<Array<{ id: string; lastSeenAt: string | null; revokedAt: string | null }>>('/v1/admin/runners');
      const me = list.find((x) => x.id === p.runnerId);
      const seen = me?.lastSeenAt ? Math.round((Date.now() - new Date(me.lastSeenAt).getTime()) / 1000) : null;
      console.log(`  ${s}: paired${me?.revokedAt ? red(' (unpaired by the operator)') : ''}${seen !== null ? `, last seen ${seen}s ago` : ''}`);
    } catch (e) {
      console.log(`  ${s}: paired ${dim(`(${(e as Error).message})`)}`);
    }
  }
}

// ───────── commands ─────────

async function setup() {
  console.log(bold('PointWise Sync setup'));
  console.log('Reads your own loyalty and card accounts automatically, at a careful pace. Each program is turned on one by one, by you.\n');
  for (const s of SERVICES) {
    const ok = await admin(s).healthy();
    console.log(`  ${s}: ${ok ? green('running') : red('not reachable')} ${dim(serviceInfo(s).url)}`);
    if (!ok) throw new Error('Start the stack first: bash start.sh');
  }
  let list = await rows();
  printRows(list);
  await printRecordable(list);
  console.log(dim('\nA program in the "no recipe yet" lists: record it first with bash sync.sh teach <CODE>, then turn it on here.'));
  const picked = (await ask(`\nWhich ones do you have? Numbers separated by spaces (Enter to keep things as they are): `)).split(/[\s,]+/).filter(Boolean);
  for (const n of picked) {
    const r = list[Number(n) - 1];
    if (!r) {
      console.log(yellow(`  ${n}: no such number`));
      continue;
    }
    if (r.enabled) {
      console.log(dim(`  ${r.name} is already on.`));
      continue;
    }
    await enable(r);
  }
  list = await rows();
  const local = list.filter((r) => r.enabled && effective(r) === 'LOCAL');
  if (local.length) {
    console.log(bold('\nThis computer'));
    console.log(`  ${local.map((r) => r.name).join(', ')} ${local.length === 1 ? 'runs' : 'run'} in your own browser here, so this computer is paired with the services.`);
    await pair(SERVICES.filter((s) => local.some((r) => r.service === s)));
    if (process.platform === 'darwin' && (await yes('  Start PointWise Sync automatically when you log in?', true))) installAgent();
    else startRunner();
  }
  console.log(bold('\nLast step'));
  console.log('  Open PointWise → Settings → Integrations and connect each membership.');
  if (local.length) console.log('  The first time a program is read, a browser window opens here: sign in there yourself (verification codes too).');
  console.log(`  Check a recipe any time: ${bold('bash sync.sh test <PROVIDER>')}   Fix one: ${bold('bash sync.sh teach <PROVIDER>')}`);
}

async function testCmd(p: string, headless: boolean) {
  const r = await find(p);
  const recipe = await recipeFor(r);
  console.log(`Reading ${recipe.name} once in ${headless ? 'a headless browser' : 'your browser'}${headless ? '' : ' (sign in there if it asks)'}. Nothing is saved.`);
  const res = await runRecipe(recipe, profileDir(loadConfig(), r.service, r.provider), { kind: 'READ', hintFields: [] }, { headless }, (s) => console.log(s));
  for (const x of res.records) console.log(`  ${green(x.kind)} ${JSON.stringify(x.data)}`);
  if (res.missing.length) console.log(yellow(`  not found: ${res.missing.join(', ')}`));
  if (res.signal) console.log(red(`  stopped: ${res.signal} (${res.message})`));
  if (res.signal || res.missing.length) console.log(`  To fix the recipe: ${bold(`bash sync.sh teach ${r.provider}`)}`);
  process.exitCode = res.signal ? 1 : 0;
}

/** What teach mode needs for a program with no recipe yet: its sign-in page, and that its terms were not reviewed. */
async function newMeta(service: ServiceName, provider: string, name: string): Promise<Parameters<typeof teach>[0]> {
  const url = await ask(`${name}: the sign-in page address (https://…): `);
  const host = new URL(url).hostname.split('.').slice(-2).join('.');
  return { service, provider, name, hosts: [host], loginUrl: url, defaultEngine: 'LOCAL', termsNote: `${name}'s terms of use were not reviewed for automated access. Turning this on is your decision, for your own account.`, prohibited: false, base: null };
}

async function teachCmd(p: string | undefined) {
  let meta: Parameters<typeof teach>[0];
  let service: ServiceName;
  if (!p || p === 'new') {
    const s = await ask('For which service? 1 LoyaltySync (a loyalty program), 2 BenefitSync (a card issuer) [1]: ');
    service = s === '2' ? 'benefitsync' : 'loyaltysync';
    const catalog = await admin(service).get<Array<{ code: string; name: string }>>('/v1/admin/catalog');
    console.log(dim(catalog.map((x) => `${x.code} (${x.name})`).join(', ')));
    const provider = (await ask('Provider code from the list above: ')).toUpperCase();
    const info = catalog.find((x) => x.code === provider);
    if (!info) throw new Error(`${provider} is not in ${service}'s catalog`);
    meta = await newMeta(service, provider, info.name);
  } else {
    const code = p.toUpperCase();
    const r = (await rows()).find((x) => x.provider === code);
    if (r) {
      service = r.service;
      const base = await recipeFor(r);
      meta = { service, provider: base.provider, name: base.name, hosts: base.hosts, loginUrl: base.login.url, defaultEngine: base.defaultEngine, termsNote: base.termsNote, prohibited: base.prohibited, base };
    } else {
      // a catalog program with no recipe yet: record its first one
      let found: { service: ServiceName; name: string } | null = null;
      for (const s of SERVICES) {
        const x = (await catalogOf(s)).find((c) => c.code === code);
        if (x) found = { service: s, name: x.name };
        if (found) break;
      }
      if (!found) throw new Error(`${code} is in neither catalog. See: bash sync.sh providers`);
      service = found.service;
      console.log(`${found.name} has no recipe yet: this records its first one.`);
      meta = await newMeta(service, code, found.name);
    }
  }
  const res = await teach(meta, profileDir(loadConfig(), service, meta.provider));
  if (!res) return console.log('Nothing saved.');
  if (await yes(`Upload the recipe to ${service} now (it replaces the starter)?`, true)) {
    try {
      await admin(service).put(`/v1/admin/recipes/${res.recipe.provider}`, res.recipe);
      console.log(green('Uploaded. The next sync uses it.'));
    } catch (e) {
      console.log(red(`Not uploaded: ${(e as Error).message}`));
    }
  } else console.log(`Upload later: curl -X PUT -H "Authorization: Bearer $LS_ADMIN_KEY" -H 'content-type: application/json' --data @${res.file} ${serviceInfo(service).url}/v1/admin/recipes/${res.recipe.provider}`);
}

async function status() {
  console.log(bold('Services'));
  for (const s of SERVICES) console.log(`  ${s}: ${(await admin(s).healthy()) ? green('running') : red('not reachable')} ${dim(serviceInfo(s).url)}`);
  const list = await rows();
  const on = list.filter((r) => r.enabled);
  console.log(bold('Providers'));
  console.log(on.length ? on.map((r) => `  ${green('on')}  ${r.name} ${dim(`(${effective(r) === 'LOCAL' ? 'your browser' : 'headless'})`)}`).join('\n') : dim('  none turned on yet (bash sync.sh setup)'));
  console.log(bold('This computer'));
  await runnerStatus();
}

const HELP = `PointWise Sync: automatic status updates for your loyalty programs and cards

  bash sync.sh setup                      guided: pick your programs, turn each on, pair this computer
  bash sync.sh providers                  every recipe: on or off, where it runs, verified or not
  bash sync.sh enable <P> [--engine E]    turn one provider on (shows its terms note; you type yes)
  bash sync.sh disable <P>                turn it off again (nothing is deleted)
  bash sync.sh engine <P> local|headless|default
  bash sync.sh test <P> [--headless]      read once and print what was read (nothing is saved)
  bash sync.sh teach <P> | teach new      record a recipe by pointing at the values on the page
  bash sync.sh pair                       pair this computer with LoyaltySync and BenefitSync
  bash sync.sh runner run|start|stop|status
  bash sync.sh agent install|remove       start the runner at login (macOS)
  bash sync.sh status

  <P> is a provider code from \`bash sync.sh providers\` (for example HH_HONORS, AMEX).
  local = your own browser on this computer (you sign in, or it fills in your saved sign-in if you allowed that)
  headless = Chromium inside the service (your password in its vault)`;

function help() {
  console.log(HELP);
}

async function main() {
  const [cmd, a, b] = process.argv.slice(2);
  const flag = (n: string) => process.argv.includes(n);
  const engineArg = (v?: string) => (v ? (v.toLowerCase() === 'local' ? 'LOCAL' : v.toLowerCase() === 'headless' ? 'HEADLESS' : null) : undefined);
  switch (cmd) {
    case 'setup':
      return setup();
    case 'providers': {
      const list = await rows();
      printRows(list);
      return printRecordable(list);
    }
    case 'enable': {
      if (!a) throw new Error('Which provider? bash sync.sh enable <PROVIDER>');
      const i = process.argv.indexOf('--engine');
      const e = engineArg(i > 0 ? process.argv[i + 1] : undefined);
      if (e === null) throw new Error('--engine is local or headless');
      const r = await find(a);
      if ((await enable(r, e)) && effective(e ? { ...r, engine: e } : r) === 'LOCAL') {
        await pair([r.service]);
        if (!pidAlive() && !agentLoaded()) console.log(`Start the runner: ${bold('bash sync.sh runner start')}`);
      }
      return;
    }
    case 'disable':
      if (!a) throw new Error('Which provider? bash sync.sh disable <PROVIDER>');
      return disable(await find(a));
    case 'engine': {
      const r = await find(a ?? '');
      const e = b === 'default' ? null : engineArg(b);
      if (e === undefined || (e === null && b !== 'default')) throw new Error('bash sync.sh engine <PROVIDER> local|headless|default');
      await admin(r.service).put(`/v1/admin/providers/${r.provider}/AGENT`, { engine: e });
      console.log(`${r.name} runs ${(e ?? r.defaultEngine) === 'LOCAL' ? 'in your own browser on this computer' : 'headless in the service'}. Existing connections may ask you to reconnect (a headless run needs your password; a local one does not).`);
      return;
    }
    case 'test':
      if (!a) throw new Error('Which provider? bash sync.sh test <PROVIDER>');
      return testCmd(a, flag('--headless'));
    case 'teach':
      return teachCmd(a);
    case 'pair':
      return pair();
    case 'runner':
      if (a === 'run') return runLoop({ headless: flag('--headless') });
      if (a === 'start') return startRunner();
      if (a === 'stop') return stopRunner();
      return runnerStatus();
    case 'agent':
      if (a === 'install') return installAgent();
      if (a === 'remove') return removeAgent();
      throw new Error('bash sync.sh agent install|remove');
    case 'status':
      return status();
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      return help();
    default:
      throw new Error(`Unknown command ${cmd}. bash sync.sh help`);
  }
}

main().catch((e) => {
  console.error(red(`✗ ${(e as Error).message}`));
  process.exit(1);
});

export { HOME };
