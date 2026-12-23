import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoginForm } from '@/components/pages/LoginForm';
import { Brand } from '@/components/ui/Brand';

export const metadata: Metadata = { title: 'Sign in' };

export default function LoginPage() {
  return (
    <>
      <header className="bar">
        <Brand />
      </header>
      <main id="main" className="login">
        <Suspense>
          <LoginForm />
        </Suspense>
      </main>
    </>
  );
}
