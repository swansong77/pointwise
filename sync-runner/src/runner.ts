/**
 * The runner loop: for each paired service, wait for a job (long poll), run its recipe in that account's own browser
 * profile, report what was read (or the signal), repeat. One job at a time per service. The service decided that the
 * run may happen at all (consent, terms, caps, backoff); this side only runs it, in the open, with you in charge of
 * anything the program asks.
 */
import { appendFileSync } from 'fs';
import { ServiceApi, ApiError } from './api';
import { openProfile, windowHelp } from './browser';
import { SyncSignalError } from './platform/core/types';
import { parseRecipe, Recipe } from './platform/connectors/agent/recipe';
import { addOffer, ensureSignedIn, readPages } from './platform/connectors/agent/recipe-run';
import { LOG, loadConfig, profileDir, RunnerConfig, ServiceName } from './settings';

export interface Job {
  id: string;
  kind: 'READ' | 'ACTION';
  linkId: string;
  provider: string;
  member: string;
  deadline: string;
  hintFields: string[];
  action: { type: string; key: string } | null;
  recipe: unknown;
  /**
   * Present only when the member asked PointWise Sync to fill in their sign-in: the credential from the service's vault,
   * for this job. It is used for this one sign-in and dropped; never written to disk, the log or the result.
   */
  signIn?: { username: string; password: string };
}

export interface JobResult {
  records: Array<{ kind: string; data: Record<string, unknown> }>;
  signal: string | null;
  message: string | null;
  signedIn: boolean;
  confirmed: boolean;
  missing: string[];
}

export function logLine(s: string) {
  const line = `${new Date().toISOString()} ${s}`;
  console.log(line);
  try {
    appendFileSync(LOG, line + '\n');
  } catch {
    // the log is a convenience
  }
}

export interface RunOptions {
  headless?: boolean;
  /** how long to wait for you in the window */
  humanTimeoutMs?: number;
  /** the job's sign-in to fill in (see Job.signIn) */
  credentials?: { username: string; password: string } | null;
}

/** Runs one recipe in the profile and returns what the service expects back. Used by the loop and by `sync.sh test`. */
export async function runRecipe(recipe: Recipe, profile: string, spec: { kind: 'READ' | 'ACTION'; hintFields: string[]; action?: { type: string; key: string } | null }, o: RunOptions = {}, log = logLine): Promise<JobResult> {
  const out: JobResult = { records: [], signal: null, message: null, signedIn: false, confirmed: false, missing: [] };
  const ls = await openProfile(profile, { headless: o.headless, minimized: true });
  const human = o.headless ? null : windowHelp(ls, recipe.name, o.humanTimeoutMs, log);
  const now = new Date();
  try {
    await ensureSignedIn(ls.session, recipe, {
      human,
      credentials: o.credentials ?? null,
      now,
      onLogin: async (ok) => {
        if (ok) out.signedIn = true;
      },
    });
    if (spec.kind === 'READ') {
      const r = await readPages(ls.session, recipe, { human, hintFields: spec.hintFields, now });
      out.records = r.records.map((x) => ({ kind: x.kind, data: x.data }));
      out.missing = r.missing;
    } else {
      if (!spec.action) throw new Error('no action in the job');
      out.confirmed = (await addOffer(ls.session, recipe, spec.action.key, { human, now })).confirmed;
    }
  } catch (e) {
    if (e instanceof SyncSignalError) {
      out.signal = e.signal;
      out.message = e.message.slice(0, 300);
    } else {
      out.signal = 'UNAVAILABLE';
      out.message = `runner: ${(e as Error).message}`.slice(0, 300);
    }
  } finally {
    await ls.session.close().catch(() => undefined);
  }
  return out;
}

async function once(service: ServiceName, api: ServiceApi, cfg: RunnerConfig, o: RunOptions): Promise<boolean> {
  const { job } = await api.get<{ job: Job | null }>('/v1/runner/jobs?wait=25', 40_000);
  if (!job) return false;
  let recipe: Recipe;
  try {
    recipe = parseRecipe(job.recipe);
  } catch (e) {
    await api.post(`/v1/runner/jobs/${job.id}/result`, { signal: 'UNAVAILABLE', message: (e as Error).message.slice(0, 300) });
    return true;
  }
  logLine(`${service}: ${job.kind === 'READ' ? 'reading' : `adding offer ${job.action?.key} at`} ${recipe.name} for ${job.member}${job.signIn ? ' (fills in the saved sign-in if asked)' : ''}`);
  const credentials = job.signIn ?? null;
  delete job.signIn;
  const r = await runRecipe(recipe, profileDir(cfg, service, job.provider, job.linkId), { kind: job.kind, hintFields: job.hintFields, action: job.action }, { ...o, credentials });
  if (r.signal) logLine(`${service}: ${recipe.name}: ${r.signal} (${r.message})${r.message?.startsWith('Recipe needs teaching') ? ` — run: bash sync.sh teach ${job.provider}` : ''}`);
  else logLine(`${service}: ${recipe.name}: ${job.kind === 'READ' ? `${r.records.length} record(s)` : r.confirmed ? 'offer added' : 'offer not confirmed'}${r.missing.length ? `; not found: ${r.missing.join(', ')}` : ''}`);
  try {
    await api.post(`/v1/runner/jobs/${job.id}/result`, r);
  } catch (e) {
    logLine(`${service}: could not report the result: ${(e as Error).message}`);
  }
  return true;
}

/** Runs until stopped. A service that is down is retried every 30 seconds; an unpaired runner stops that loop. */
export async function runLoop(o: RunOptions = {}, stop: () => boolean = () => false): Promise<void> {
  const cfg = loadConfig();
  const services = (Object.keys(cfg.pairings) as ServiceName[]).filter((s) => cfg.pairings[s]);
  if (!services.length) throw new Error('This computer is not paired with LoyaltySync or BenefitSync yet. Run: bash sync.sh setup');
  logLine(`PointWise Sync started for ${services.join(' and ')} (log: ${LOG})`);
  await Promise.all(
    services.map(async (s) => {
      const p = cfg.pairings[s]!;
      const api = new ServiceApi(p.url, p.token);
      while (!stop()) {
        try {
          await once(s, api, cfg, o);
        } catch (e) {
          if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
            logLine(`${s}: this runner is no longer paired (${e.message}). Run: bash sync.sh setup`);
            return;
          }
          logLine(`${s}: ${(e as Error).message}; trying again in 30 seconds`);
          await new Promise((r) => setTimeout(r, 30_000));
        }
      }
    }),
  );
}
