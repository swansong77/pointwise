/**
 * Your own browser, for one program account: a persistent profile (so your sign-in is remembered), your installed
 * Google Chrome when there is one, and a visible window. When the program wants you (sign-in, a verification code, an
 * "are you a person" check) the window comes forward, a notification appears and a banner says what to do; the run
 * continues by itself once the page shows you are through. Nothing here types into the page or solves anything.
 */
import { execFile } from 'child_process';
import { existsSync, mkdirSync } from 'fs';
import { HumanHelp, HumanReason } from './platform/connectors/agent/recipe-run';
import { PlaywrightSession } from './platform/connectors/agent/browser';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Pw = { chromium: { launchPersistentContext(dir: string, o: Record<string, unknown>): Promise<any> } };

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

export interface OpenOptions {
  /** tests and CI only: no window (a human cannot help then) */
  headless?: boolean;
  /** start the window in the background until someone is needed */
  minimized?: boolean;
}

export interface LocalSession {
  session: PlaywrightSession;
  page: any;
  context: any;
}

export async function openProfile(dir: string, o: OpenOptions = {}): Promise<LocalSession> {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const pw = require('playwright-core') as Pw;
  const useChrome = !process.env.PLAYWRIGHT_CHROMIUM_PATH && existsSync(CHROME);
  const context = await pw.chromium.launchPersistentContext(dir, {
    headless: !!o.headless,
    ...(useChrome ? { channel: 'chrome' } : { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined }),
    viewport: null,
    locale: 'en-US',
    args: o.minimized && !o.headless ? ['--start-minimized'] : [],
  });
  const page = context.pages()[0] ?? (await context.newPage());
  const session = new PlaywrightSession(page, context, () => context.close(), 45_000);
  return { session, page, context };
}

export function notify(title: string, message: string) {
  if (process.platform !== 'darwin') return;
  const q = (s: string) => s.replace(/["\\]/g, ' ');
  execFile('osascript', ['-e', `display notification "${q(message)}" with title "${q(title)}"`], () => undefined);
}

const BANNER_ID = '__pointwise_sync_banner';

async function banner(page: any, text: string | null) {
  await page
    .evaluate(
      ([id, t]: [string, string | null]) => {
        const old = document.getElementById(id);
        if (!t) return old?.remove();
        const el = old ?? document.createElement('div');
        el.id = id;
        el.textContent = t;
        el.setAttribute('style', 'position:fixed;z-index:2147483647;left:12px;right:12px;bottom:12px;padding:12px 16px;border-radius:8px;background:#1d4ed8;color:#fff;font:15px/1.4 system-ui,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.3);pointer-events:none');
        if (!old) document.documentElement.appendChild(el);
      },
      [BANNER_ID, text],
    )
    .catch(() => undefined);
}

/** Asks you, in the window, and waits (default ten minutes) until `done()` says you are through. */
export function windowHelp(ls: LocalSession, programName: string, timeoutMs = 10 * 60_000, log: (s: string) => void = console.log): HumanHelp {
  return {
    async wait(reason: HumanReason, message: string, done: () => Promise<boolean>): Promise<boolean> {
      log(`  ${programName}: ${message}`);
      await ls.page.bringToFront().catch(() => undefined);
      notify('PointWise Sync', message);
      const until = Date.now() + timeoutMs;
      while (Date.now() < until) {
        await banner(ls.page, `PointWise Sync: ${message}`);
        await new Promise((r) => setTimeout(r, 2000));
        // the banner is taken off before looking, so its own words never count as the page's
        await banner(ls.page, null);
        try {
          if (await done()) {
            log(`  ${programName}: thank you, continuing.`);
            return true;
          }
        } catch {
          // the page is navigating
        }
      }
      log(`  ${programName}: no answer in time (${reason}).`);
      return false;
    },
  };
}
