import { redirect } from 'next/navigation';

export default function Page() {
  redirect('/loyalty?tab=overview#expirations');
}
