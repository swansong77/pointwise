'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui';
import { dismiss, installState, isDismissed, useInstallPrompt, type InstallState } from '@/lib/install';

/**
 * Offers to put PointWise on the Home Screen: an Install button where the browser has an install prompt (Chrome and Edge on
 * Android and desktop), the Share → Add to Home Screen steps on iPhone and iPad, nothing once it is installed or after "Not now"
 * (for 30 days). Push notifications on iPhone need the app installed, which the card says.
 */
export function InstallCard() {
  const { hasPrompt, installed, install } = useInstallPrompt();
  const [state, setState] = useState<InstallState>('none');
  const [hidden, setHidden] = useState(true);
  useEffect(() => {
    setHidden(isDismissed());
  }, []);
  useEffect(() => {
    setState(installState({ userAgent: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints ?? 0, standalone: installed, hasPrompt }));
  }, [installed, hasPrompt]);
  if (hidden || state === 'installed' || state === 'none') return null;
  const notNow = () => {
    dismiss();
    setHidden(true);
  };
  return (
    <section aria-labelledby="install-title" className="rounded-xl border border-brand-200 bg-brand-50 p-4 text-sm text-slate-800" data-testid="install-card">
      <h2 id="install-title" className="text-base font-semibold text-slate-900">
        Use PointWise as an app
      </h2>
      {state === 'prompt' ? (
        <p className="mt-1">Put it on your Home Screen with its own icon, for notifications and the offline card guide.</p>
      ) : (
        <>
          <p className="mt-1">Put it on your Home Screen with its own icon. On iPhone and iPad this is also what turns on notifications.</p>
          <ol className="mt-2 list-decimal space-y-1 pl-5" data-testid="install-ios-steps">
            <li>
              Tap the <strong>Share</strong> button.
            </li>
            <li>
              Tap <strong>Add to Home Screen</strong> (keep <strong>Open as Web App</strong> on), then <strong>Add</strong>.
            </li>
            <li>Open PointWise from its new icon from now on.</li>
          </ol>
        </>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {state === 'prompt' && <Button onClick={() => void install()}>Install PointWise</Button>}
        <Button variant="secondary" onClick={notNow}>
          Not now
        </Button>
      </div>
    </section>
  );
}
