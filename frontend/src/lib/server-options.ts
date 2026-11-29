/** Server-side only: called from server components. */
export interface ServerOptions {
  signupOpen: boolean;
  mailEnabled: boolean;
}

/** What the API says about this server (sign-up open, mail on). If it cannot be reached the pages assume the defaults. */
export async function serverOptions(): Promise<ServerOptions> {
  try {
    const res = await fetch(`${process.env.API_INTERNAL_URL || 'http://localhost:4000'}/api/v1/auth/options`, { cache: 'no-store' });
    if (res.ok) {
      const o = (await res.json()) as Partial<ServerOptions>;
      return { signupOpen: o.signupOpen !== false, mailEnabled: o.mailEnabled !== false };
    }
  } catch {
    /* fall through */
  }
  return { signupOpen: true, mailEnabled: true };
}
