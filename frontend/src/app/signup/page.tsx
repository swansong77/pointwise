import { SignupForm } from './signup-form';
import { serverOptions } from '@/lib/server-options';

export const metadata = { title: 'Create account' };
export const dynamic = 'force-dynamic';

export default async function SignupPage() {
  const { signupOpen } = await serverOptions();
  return <SignupForm open={signupOpen} />;
}
