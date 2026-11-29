import { Suspense } from 'react';
import Link from 'next/link';
import { AuthCard } from '../auth-layout';
import { LoginForm } from './login-form';
import { enabledOAuthProviders } from '@/lib/auth';
import { serverOptions } from '@/lib/server-options';

export const metadata = { title: 'Sign in' };
export const dynamic = 'force-dynamic';

export default async function LoginPage() {
  const { signupOpen } = await serverOptions();
  return (
    <AuthCard
      title="Sign in"
      subtitle="Welcome back."
      footer={
        signupOpen ? (
          <>
            New here?{' '}
            <Link className="font-medium text-brand-700 hover:underline" href="/signup">
              Create an account
            </Link>
          </>
        ) : (
          <>This server is private: the administrator creates accounts.</>
        )
      }
    >
      <Suspense>
        <LoginForm providers={enabledOAuthProviders()} />
      </Suspense>
    </AuthCard>
  );
}
