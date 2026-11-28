import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TwoFactorSettings, groupSecret, recoveryCodesFile } from '../src/components/two-factor-settings';

vi.mock('next-auth/react', () => ({ useSession: () => ({ status: 'authenticated', data: { accessToken: 't', user: { role: 'USER' } } }) }));
vi.mock('qrcode', () => ({ default: { toDataURL: vi.fn(async () => 'data:image/png;base64,QR') } }));

const ok = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const wrap = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
const calls: Array<{ url: string; method?: string; body?: string }> = [];
function stub(handler: (u: string, method?: string) => Response) {
  calls.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method, body: init?.body as string | undefined });
      return handler(String(url), init?.method);
    }),
  );
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const CODES = Array.from({ length: 10 }, (_, i) => `aaaa-bbbb-cc${String(i).padStart(2, 'x')}`);

describe('two-step sign-in settings', () => {
  it('sets up with a QR code drawn on the device, turns on with a code, then shows the recovery codes once', async () => {
    let enabled = false;
    stub((u, m) => {
      if (u.endsWith('/me/two-factor') && !m) return ok({ enabled, pending: false, recoveryCodesLeft: enabled ? 10 : 0 });
      if (u.endsWith('/setup')) return ok({ secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', uri: 'otpauth://totp/PointWise:a%40b.test?secret=JBSW' });
      if (u.endsWith('/enable')) return ((enabled = true), ok({ recoveryCodes: CODES }));
      return ok({});
    });
    wrap(<TwoFactorSettings account="a@b.test" />);
    fireEvent.click(await screen.findByTestId('two-factor-start'));
    expect(await screen.findByAltText(/QR code/)).toHaveAttribute('src', 'data:image/png;base64,QR');
    expect(screen.getByTestId('two-factor-secret').textContent).toBe('JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP');
    const turnOn = screen.getByRole('button', { name: 'Turn on' });
    expect(turnOn).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Enter the 6-digit code/), { target: { value: '123 456' } });
    fireEvent.click(turnOn);
    const box = await screen.findByTestId('recovery-codes');
    expect(box.textContent).toContain('only time they are shown');
    for (const c of CODES) expect(box.textContent).toContain(c);
    expect(JSON.parse(calls.find((c) => c.url.endsWith('/enable'))!.body!)).toEqual({ code: '123 456' });
    fireEvent.click(screen.getByRole('button', { name: 'I saved them' }));
    expect(await screen.findByTestId('recovery-left')).toHaveTextContent('Recovery codes left: 10');
    expect(screen.queryByTestId('recovery-codes')).toBeNull();
  });

  it('a wrong code during setup says so and stays on the setup', async () => {
    stub((u, m) => {
      if (u.endsWith('/me/two-factor') && !m) return ok({ enabled: false, pending: false, recoveryCodesLeft: 0 });
      if (u.endsWith('/setup')) return ok({ secret: 'ABCD', uri: 'otpauth://x' });
      if (u.endsWith('/enable')) return ok({ statusCode: 400, message: 'That code is not right. Check the time on your phone and try the newest code.' }, 400);
      return ok({});
    });
    wrap(<TwoFactorSettings account="a@b.test" />);
    fireEvent.click(await screen.findByTestId('two-factor-start'));
    fireEvent.change(await screen.findByLabelText(/Enter the 6-digit code/), { target: { value: '000000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('not right');
    expect(screen.getByTestId('two-factor-setup')).toBeTruthy();
  });

  it('when on: warns about few recovery codes, and turning off needs a code', async () => {
    stub((u, m) => (u.endsWith('/me/two-factor') && !m ? ok({ enabled: true, pending: false, recoveryCodesLeft: 2 }) : ok({}, 204)));
    wrap(<TwoFactorSettings account="a@b.test" />);
    expect(await screen.findByTestId('recovery-left')).toHaveTextContent('make new ones soon');
    const off = screen.getByRole('button', { name: 'Turn off' });
    expect(off).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Code from your app, or a recovery code'), { target: { value: 'k7wd-3mqa-x9pt' } });
    fireEvent.click(off);
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/disable') && c.body === JSON.stringify({ code: 'k7wd-3mqa-x9pt' }))).toBe(true));
  });

  it('formats the key and the recovery code file', () => {
    expect(groupSecret('ABCDEFGHIJ')).toBe('ABCD EFGH IJ');
    const f = recoveryCodesFile(['a', 'b'], 'x@y.test');
    expect(f).toContain('x@y.test');
    expect(f.split('\n')).toEqual(expect.arrayContaining(['a', 'b']));
  });
});
