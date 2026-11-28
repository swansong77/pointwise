'use client';

import { useEffect, useState } from 'react';

/**
 * Installing PointWise as an app, per device:
 *   installed   already opened from the Home Screen / as an installed app: nothing to offer
 *   prompt      the browser offered its own install prompt (Chrome and Edge on Android and desktop): show an Install button
 *   ios         iPhone or iPad in the browser: no install prompt exists there, show the Share → Add to Home Screen steps
 *   none        nothing to offer (other browsers, or the browser has not offered a prompt)
 */
export type InstallState = 'installed' | 'prompt' | 'ios' | 'none';

export interface DeviceFacts {
  userAgent: string;
  /** an iPad on iPadOS 13+ reports a Mac user agent; touch points tell them apart */
  maxTouchPoints: number;
  /** display-mode standalone, or Safari's navigator.standalone */
  standalone: boolean;
  /** the browser fired beforeinstallprompt */
  hasPrompt: boolean;
}

export function isIOS(ua: string, maxTouchPoints = 0): boolean {
  return /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && maxTouchPoints > 1);
}

export function installState(d: DeviceFacts): InstallState {
  if (d.standalone) return 'installed';
  if (d.hasPrompt) return 'prompt';
  if (isIOS(d.userAgent, d.maxTouchPoints)) return 'ios';
  return 'none';
}

export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true || (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches);
}

/** Push needs the app on the Home Screen on iPhone and iPad (iOS/iPadOS 16.4 or later). */
export function iosNeedsInstallForPush(): boolean {
  return typeof navigator !== 'undefined' && isIOS(navigator.userAgent, navigator.maxTouchPoints ?? 0) && !isStandalone();
}

// ── "Not now" for the install card ─────────────────────────────────────────────────

const DISMISS_KEY = 'pw-install-dismissed';
export const DISMISS_DAYS = 30;

export function isDismissed(now = Date.now(), store: Pick<Storage, 'getItem'> | null = safeStorage()): boolean {
  const at = Number(store?.getItem(DISMISS_KEY) ?? 0);
  return at > 0 && now - at < DISMISS_DAYS * 86_400_000;
}

export function dismiss(now = Date.now(), store: Pick<Storage, 'setItem'> | null = safeStorage()): void {
  try {
    store?.setItem(DISMISS_KEY, String(now));
  } catch {
    /* private mode: the card comes back next time */
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

// ── the browser's install prompt ───────────────────────────────────────────────────

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice?: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

// Captured once for the whole app (started from the providers), because the browser can offer it on any page, including
// the sign-in page, before the card that uses it is on screen.
let captured: InstallPromptEvent | null = null;
let installedNow = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

export function captureInstallPrompt(): void {
  if (typeof window === 'undefined' || (window as Window & { __pwInstall?: boolean }).__pwInstall) return;
  (window as Window & { __pwInstall?: boolean }).__pwInstall = true;
  window.addEventListener('beforeinstallprompt', (e) => {
    // keep the browser's own mini-bar from appearing; the app offers its own button instead
    e.preventDefault();
    captured = e as InstallPromptEvent;
    notify();
  });
  window.addEventListener('appinstalled', () => {
    installedNow = true;
    captured = null;
    notify();
  });
}

/** The install prompt the browser offered (if any), and whether the app is installed now. */
export function useInstallPrompt() {
  const [, rerender] = useState(0);
  const [standalone, setStandalone] = useState(false);
  useEffect(() => {
    captureInstallPrompt();
    setStandalone(isStandalone());
    const l = () => rerender((n) => n + 1);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);
  const install = async () => {
    const ev = captured;
    if (!ev) return;
    await ev.prompt();
    const choice = await ev.userChoice?.catch(() => undefined);
    // a prompt can be used once
    captured = null;
    if (choice?.outcome === 'accepted') installedNow = true;
    notify();
  };
  return { hasPrompt: !!captured, installed: standalone || installedNow, install };
}

// ── the unread count on the app icon ───────────────────────────────────────────────

type BadgeNavigator = Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };

/** Shows the unread count on the installed app's icon where the device supports it (iOS 16.4+, Chrome); 0 clears it. */
export async function setIconBadge(count: number, nav: BadgeNavigator | undefined = typeof navigator !== 'undefined' ? navigator : undefined): Promise<void> {
  if (!nav?.setAppBadge) return;
  try {
    if (count > 0) await nav.setAppBadge(count);
    else await (nav.clearAppBadge ? nav.clearAppBadge() : nav.setAppBadge(0));
  } catch {
    /* not allowed here (e.g. not installed): nothing to show */
  }
}
