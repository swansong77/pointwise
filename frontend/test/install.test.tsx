import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InstallCard } from '../src/components/install-card';
import { NotificationPrefs } from '../src/components/notification-prefs';
import { DISMISS_DAYS, dismiss, installState, isDismissed, isIOS, setIconBadge } from '../src/lib/install';

vi.mock('next-auth/react', () => ({ useSession: () => ({ status: 'authenticated', data: { accessToken: 't', user: { role: 'USER' } } }) }));

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const IPAD_AS_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';

const setUA = (ua: string, touch = 0) => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ua);
  // jsdom has no maxTouchPoints: define it for the test
  Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, get: () => touch });
};

// this test environment has no localStorage; a fresh in-memory one per test
beforeEach(() => {
  const m = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), clear: () => m.clear() });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('which install help a device gets', () => {
  it('nothing once installed; the Install button when the browser offers a prompt; the Share steps on iPhone and iPad', () => {
    expect(installState({ userAgent: IPHONE, maxTouchPoints: 5, standalone: true, hasPrompt: false })).toBe('installed');
    expect(installState({ userAgent: ANDROID, maxTouchPoints: 5, standalone: false, hasPrompt: true })).toBe('prompt');
    expect(installState({ userAgent: IPHONE, maxTouchPoints: 5, standalone: false, hasPrompt: false })).toBe('ios');
    expect(installState({ userAgent: ANDROID, maxTouchPoints: 5, standalone: false, hasPrompt: false })).toBe('none');
  });
  it('tells an iPad (which reports a Mac) from a real Mac by touch', () => {
    expect(isIOS(IPAD_AS_MAC, 5)).toBe(true);
    expect(isIOS(IPAD_AS_MAC, 0)).toBe(false);
  });
  it('"Not now" lasts 30 days', () => {
    const store = new Map<string, string>();
    const s = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    const t0 = Date.UTC(2026, 10, 28);
    expect(isDismissed(t0, s)).toBe(false);
    dismiss(t0, s);
    expect(isDismissed(t0 + (DISMISS_DAYS - 1) * 86_400_000, s)).toBe(true);
    expect(isDismissed(t0 + (DISMISS_DAYS + 1) * 86_400_000, s)).toBe(false);
  });
  it('the icon badge shows the unread count and clears at 0; silent where unsupported', async () => {
    const nav = { setAppBadge: vi.fn().mockResolvedValue(undefined), clearAppBadge: vi.fn().mockResolvedValue(undefined) } as never;
    await setIconBadge(3, nav);
    await setIconBadge(0, nav);
    expect((nav as { setAppBadge: ReturnType<typeof vi.fn> }).setAppBadge).toHaveBeenCalledWith(3);
    expect((nav as { clearAppBadge: ReturnType<typeof vi.fn> }).clearAppBadge).toHaveBeenCalled();
    await expect(setIconBadge(2, {} as never)).resolves.toBeUndefined();
    await expect(setIconBadge(2, { setAppBadge: vi.fn().mockRejectedValue(new Error('no')) } as never)).resolves.toBeUndefined();
  });
});

describe('the install card', () => {
  it('on iPhone shows the Add to Home Screen steps, and "Not now" hides it and remembers', async () => {
    setUA(IPHONE, 5);
    render(<InstallCard />);
    const card = await screen.findByTestId('install-card');
    expect(screen.getByTestId('install-ios-steps').textContent).toMatch(/Add to Home Screen/);
    expect(card.textContent).toMatch(/turns on notifications/);
    expect(screen.queryByRole('button', { name: 'Install PointWise' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(screen.queryByTestId('install-card')).toBeNull());
    cleanup();
    render(<InstallCard />);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('install-card')).toBeNull();
  });
  it('where the browser offers its prompt, the Install button opens it', async () => {
    setUA(ANDROID, 5);
    render(<InstallCard />);
    expect(screen.queryByTestId('install-card')).toBeNull();
    const prompt = vi.fn().mockResolvedValue(undefined);
    const ev = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt, userChoice: Promise.resolve({ outcome: 'accepted' as const }) });
    act(() => void window.dispatchEvent(ev));
    expect(ev.defaultPrevented).toBe(true);
    fireEvent.click(await screen.findByRole('button', { name: 'Install PointWise' }));
    await waitFor(() => expect(prompt).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByTestId('install-card')).toBeNull());
  });
  it('a desktop browser without a prompt gets nothing', async () => {
    setUA('Mozilla/5.0 (X11; Linux x86_64) Firefox/133.0', 0);
    render(<InstallCard />);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('install-card')).toBeNull();
  });
});

describe('push on an iPhone that has not installed the app', () => {
  it('explains how to turn it on instead of saying it is unavailable', async () => {
    setUA(IPHONE, 5);
    const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        String(url).includes('/push/key') ? ok({ publicKey: 'BKey' }) : ok({ offerExpiring: true, cardRenewal: true, bonusDeadline: true, offerAlerts: true, emailDigest: true, expiringDays: 7, benefitPush: false, quietMode: false }),
      ),
    );
    const wrap = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
    wrap(<NotificationPrefs />);
    const note = await screen.findByTestId('push-ios-install');
    expect(note.textContent).toMatch(/Add to Home Screen/);
    expect(note.textContent).toMatch(/16\.4/);
  });
});
