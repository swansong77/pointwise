import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const push = vi.fn();
const refresh = vi.fn();
const signIn = vi.fn();
let search = new URLSearchParams();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, refresh }),
  useSearchParams: () => search,
}));
vi.mock('next-auth/react', () => ({ signIn: (...args: unknown[]) => signIn(...args) }));

import { LoginForm, signInErrorText } from '@/app/login/login-form';

describe('LoginForm', () => {
  beforeEach(() => {
    push.mockReset();
    signIn.mockReset();
    search = new URLSearchParams();
  });

  it('signs in and redirects to a safe callback', async () => {
    search = new URLSearchParams('callbackUrl=/offers');
    signIn.mockResolvedValue({ ok: true, error: null });
    render(<LoginForm providers={{ google: false, apple: false }} />);
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'a@b.co' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/offers'));
    expect(signIn).toHaveBeenCalledWith('credentials', { email: 'a@b.co', password: 'pw', redirect: false });
  });

  it('shows a generic error on failure and does not redirect', async () => {
    signIn.mockResolvedValue({ ok: false, error: 'CredentialsSignin' });
    render(<LoginForm providers={{ google: false, apple: false }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid email or password');
    expect(push).not.toHaveBeenCalled();
  });

  it('says how long to wait when the account is throttled, instead of "wrong password"', async () => {
    signIn.mockResolvedValue({ ok: false, error: 'TOO_MANY:120' });
    render(<LoginForm providers={{ google: false, apple: false }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many sign-in attempts. Try again in 2 minutes.');
    expect(push).not.toHaveBeenCalled();
  });

  it('words every wait, and anything unexpected stays generic', () => {
    expect(signInErrorText('TOO_MANY:1')).toBe('Too many sign-in attempts. Try again in 1 second.');
    expect(signInErrorText('TOO_MANY:45')).toBe('Too many sign-in attempts. Try again in 45 seconds.');
    expect(signInErrorText('TOO_MANY:61')).toBe('Too many sign-in attempts. Try again in 2 minutes.');
    expect(signInErrorText('TOO_MANY:900')).toBe('Too many sign-in attempts. Try again in 15 minutes.');
    expect(signInErrorText('TOO_MANY:abc')).toBe('Invalid email or password');
    expect(signInErrorText('<b>x</b>')).toBe('Invalid email or password');
  });

  it('shows OAuth buttons only when providers are configured', () => {
    search = new URLSearchParams('error=OAuthSignin');
    render(<LoginForm providers={{ google: true, apple: true }} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Sign-in failed');
    fireEvent.click(screen.getByRole('button', { name: 'Continue with Google' }));
    expect(signIn).toHaveBeenCalledWith('google', { callbackUrl: '/dashboard' });
    fireEvent.click(screen.getByRole('button', { name: 'Continue with Apple' }));
    expect(signIn).toHaveBeenCalledWith('apple', { callbackUrl: '/dashboard' });
  });
});

describe('oauthRefusal', () => {
  it('maps the API answers to the sign-in page codes', async () => {
    const { ApiCallError, oauthRefusal } = await import('@/lib/auth');
    expect(oauthRefusal(new ApiCallError('/auth/oauth', 409))).toBe('EmailNotConfirmed');
    expect(oauthRefusal(new ApiCallError('/auth/oauth', 403, undefined, 'Sign-up is closed on this server. Ask the administrator'))).toBe('SignupClosed');
    // a wrong internal secret is a server problem, not a closed sign-up
    expect(oauthRefusal(new ApiCallError('/auth/oauth', 403, undefined, 'Invalid internal secret'))).toBe('OAuthSignin');
    expect(oauthRefusal(new Error('network'))).toBe('OAuthSignin');
  });
});

describe('two-step sign-in on the sign-in page', () => {
  beforeEach(() => {
    push.mockReset();
    signIn.mockReset();
    search = new URLSearchParams();
  });

  it('asks for the code after a right password, then signs in with the ticket', async () => {
    const { LoginForm: Form } = await import('@/app/login/login-form');
    signIn.mockResolvedValueOnce({ ok: false, error: 'MFA_REQUIRED:ticket-abc' }).mockResolvedValueOnce({ ok: true, error: null });
    render(<Form providers={{ google: false, apple: false }} />);
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'a@b.co' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByTestId('mfa-step')).toBeTruthy();
    expect(screen.queryByLabelText('Password')).toBeNull();
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/dashboard'));
    expect(signIn).toHaveBeenLastCalledWith('credentials', { mfaToken: 'ticket-abc', code: '123456', redirect: false });
  });

  it('a wrong code asks again; an expired ticket starts over from the password', async () => {
    const { LoginForm: Form } = await import('@/app/login/login-form');
    signIn
      .mockResolvedValueOnce({ ok: false, error: 'MFA_REQUIRED:ticket-abc' })
      .mockResolvedValueOnce({ ok: false, error: 'CredentialsSignin' })
      .mockResolvedValueOnce({ ok: false, error: 'MFA_EXPIRED' });
    render(<Form providers={{ google: false, apple: false }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    fireEvent.change(await screen.findByLabelText('Code'), { target: { value: '000000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That code is not right');
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('took too long');
    expect(screen.getByLabelText('Password')).toBeTruthy();
    expect(push).not.toHaveBeenCalled();
  });
});
