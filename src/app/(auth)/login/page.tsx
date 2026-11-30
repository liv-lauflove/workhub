import { LoginForm } from '@/features/auth/components/login-form';

export const metadata = {
  title: 'Masuk | Workhub',
  description: 'Masuk ke dashboard Workhub Task & Performance',
};

export default async function LoginPage({ searchParams }: PageProps<'/login'>) {
  const { error } = await searchParams;
  return <LoginForm oauthFailed={error === 'oauth_failed'} />;
}
