'use client';

import QRCode from 'qrcode';
import { useEffect, useState, type FormEvent } from 'react';
import { Badge, Button, ErrorText, Field, Input, Panel, Spinner } from '@/components/ui';
import { useApiMutation, useAuthedQuery } from '@/lib/queries';

interface Status {
  enabled: boolean;
  pending: boolean;
  recoveryCodesLeft: number;
}

const KEY = ['me', 'two-factor'] as const;

/** The secret in groups of four, easier to type into an app by hand. */
export const groupSecret = (s: string): string => s.replace(/(.{4})/g, '$1 ').trim();

/** A .txt file with the recovery codes, made on this device (nothing is sent anywhere). */
export function recoveryCodesFile(codes: string[], account: string): string {
  return [`PointWise recovery codes for ${account}`, 'Each code works once. Keep them somewhere safe, apart from your phone.', '', ...codes, ''].join('\n');
}

function RecoveryCodes({ codes, account, onDone }: { codes: string[]; account: string; onDone: () => void }) {
  const download = () => {
    const url = URL.createObjectURL(new Blob([recoveryCodesFile(codes, account)], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'pointwise-recovery-codes.txt';
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-4" data-testid="recovery-codes">
      <p className="text-sm font-medium text-slate-800">Save these recovery codes now. This is the only time they are shown.</p>
      <p className="text-sm text-slate-700">If you lose your phone, each code signs you in once. Keep them apart from your phone, for example in a password manager.</p>
      <ul className="grid grid-cols-2 gap-1 font-mono text-sm">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => void navigator.clipboard?.writeText(codes.join('\n'))}>
          Copy
        </Button>
        <Button variant="secondary" onClick={download}>
          Download
        </Button>
        <Button onClick={onDone}>I saved them</Button>
      </div>
    </div>
  );
}

/** A form that asks for a current code before a change (turning off, new recovery codes). */
function CodeForm({ label, action, danger, onSubmit, pending }: { label: string; action: string; danger?: boolean; onSubmit: (code: string) => void; pending: boolean }) {
  const [code, setCode] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit(code);
  };
  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
      <Field label={label} htmlFor={`code-${action}`}>
        <Input id={`code-${action}`} autoComplete="one-time-code" maxLength={20} value={code} onChange={(e) => setCode(e.target.value)} className="w-40" />
      </Field>
      <Button type="submit" variant={danger ? 'danger' : 'secondary'} loading={pending} disabled={code.trim().length < 6}>
        {action}
      </Button>
    </form>
  );
}

/**
 * Two-step sign-in with an authenticator app. The QR code is drawn on this device from the setup address; the secret never leaves the
 * server except in that one answer to the signed-in person.
 */
export function TwoFactorSettings({ account }: { account: string }) {
  const status = useAuthedQuery<Status>([...KEY], '/me/two-factor');
  const [setupData, setSetupData] = useState<{ secret: string; uri: string } | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const setup = useApiMutation<void, { secret: string; uri: string }>(() => ({ path: '/me/two-factor/setup', method: 'POST' }), [[...KEY]]);
  const cancel = useApiMutation<void>(() => ({ path: '/me/two-factor/cancel', method: 'POST' }), [[...KEY]]);
  const enable = useApiMutation<string, { recoveryCodes: string[] }>((c) => ({ path: '/me/two-factor/enable', method: 'POST', body: { code: c } }), [[...KEY]]);
  const renew = useApiMutation<string, { recoveryCodes: string[] }>((c) => ({ path: '/me/two-factor/recovery-codes', method: 'POST', body: { code: c } }), [[...KEY]]);
  const disable = useApiMutation<string>((c) => ({ path: '/me/two-factor/disable', method: 'POST', body: { code: c } }), [[...KEY]]);

  useEffect(() => {
    if (!setupData) {
      setQr(null);
      return;
    }
    QRCode.toDataURL(setupData.uri, { margin: 1, width: 192 }).then(setQr, () => setQr(null));
  }, [setupData]);

  if (status.isLoading) return <Spinner label="Loading two-step sign-in" />;
  const s = status.data;

  let body;
  if (codes) {
    body = <RecoveryCodes codes={codes} account={account} onDone={() => setCodes(null)} />;
  } else if (setupData) {
    body = (
      <div className="space-y-3" data-testid="two-factor-setup">
        <p className="text-sm text-slate-700">
          1. In your authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Bitwarden…), add an account and scan this code.
        </p>
        {qr && <img src={qr} alt="QR code to add PointWise to your authenticator app" width={192} height={192} className="rounded border border-slate-200" />}
        <p className="text-sm text-slate-700">
          Cannot scan? Enter this key instead:{' '}
          <code className="font-mono text-sm" data-testid="two-factor-secret">
            {groupSecret(setupData.secret)}
          </code>
        </p>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            enable.mutate(code, {
              onSuccess: (r) => {
                setSetupData(null);
                setCode('');
                setCodes(r.recoveryCodes);
              },
            });
          }}
        >
          <Field label="2. Enter the 6-digit code it shows" htmlFor="two-factor-code">
            <Input id="two-factor-code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} value={code} onChange={(e) => setCode(e.target.value)} className="w-40" />
          </Field>
          <Button type="submit" loading={enable.isPending} disabled={code.replace(/\s/g, '').length !== 6}>
            Turn on
          </Button>
          <Button
            type="button"
            variant="ghost"
            onClick={() =>
              cancel.mutate(undefined, {
                onSuccess: () => {
                  setSetupData(null);
                  setCode('');
                },
              })
            }
          >
            Cancel
          </Button>
        </form>
        <ErrorText error={enable.error} />
      </div>
    );
  } else if (s?.enabled) {
    body = (
      <div className="space-y-4">
        <p className="text-sm text-slate-700">
          <Badge tone="green">On</Badge> <span className="ml-1">Signing in with your password also asks for a code from your app.</span>
        </p>
        <p className="text-sm text-slate-700" data-testid="recovery-left">
          Recovery codes left: <strong>{s.recoveryCodesLeft}</strong>
          {s.recoveryCodesLeft <= 3 && ' — make new ones soon.'}
        </p>
        <CodeForm
          label="Code from your app"
          action="Make new recovery codes"
          pending={renew.isPending}
          onSubmit={(c) => renew.mutate(c, { onSuccess: (r) => setCodes(r.recoveryCodes) })}
        />
        <CodeForm label="Code from your app, or a recovery code" action="Turn off" danger pending={disable.isPending} onSubmit={(c) => disable.mutate(c)} />
        <ErrorText error={renew.error || disable.error} />
      </div>
    );
  } else {
    body = (
      <div className="space-y-3">
        <p className="text-sm text-slate-700">
          <Badge tone="slate">Off</Badge>{' '}
          <span className="ml-1">Add a second step to your password: a 6-digit code from an app on your phone. A stolen password alone is then not enough.</span>
        </p>
        <Button onClick={() => setup.mutate(undefined, { onSuccess: (r) => setSetupData(r) })} loading={setup.isPending} data-testid="two-factor-start">
          Set up two-step sign-in
        </Button>
        <ErrorText error={setup.error} />
      </div>
    );
  }

  return (
    <Panel title="Two-step sign-in" data-testid="two-factor">
      {body}
      <p className="mt-3 text-xs text-slate-500">Signing in with Google or Apple uses their own protection and does not ask for this code.</p>
    </Panel>
  );
}
