'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { type FormEvent, useEffect, useState } from 'react';
import { type ApiFailure, api } from '@/lib/api';
import { Field } from '../ui/Field';
import { Segments } from '../ui/Segments';

/** Only paths on this site: a full URL here would turn sign-in into an open redirect. */
const safeNext = (next: string | null) => (next && /^\/(?![/\\])/.test(next) ? next : '/meetings');

export function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const [mode, setMode] = useState<'in' | 'up'>('in');
  const [needsCode, setNeedsCode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiFailure | null>(null);
  const creating = mode === 'up';

  useEffect(() => {
    api.options().then(
      (o) => setNeedsCode(o.signupCode),
      () => {},
    );
  }, []);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (k: string) => String(f.get(k) ?? '');
    setBusy(true);
    setError(null);
    try {
      const login = { email: text('email'), password: text('password') };
      await (creating ? api.signup({ ...login, name: text('name'), code: text('code') }) : api.login(login));
      router.replace(safeNext(params.get('next')));
    } catch (err) {
      setError(err as ApiFailure);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="card stack" noValidate>
      <h1>{creating ? 'Create your account' : 'Welcome back'}</h1>
      <Segments
        label="Sign in or create an account"
        value={mode}
        options={[
          { id: 'in', label: 'Sign in' },
          { id: 'up', label: 'New account' },
        ]}
        onChange={(m) => {
          setMode(m);
          setError(null);
        }}
      />
      {creating && (
        <Field
          label="Your name"
          name="name"
          autoComplete="name"
          hint="Others see this in meetings."
          error={error?.fields.name}
        />
      )}
      <Field label="Email" name="email" type="email" autoComplete="email" error={error?.fields.email} />
      <Field
        label="Password"
        name="password"
        type="password"
        autoComplete={creating ? 'new-password' : 'current-password'}
        hint={creating ? 'At least 10 characters.' : undefined}
        error={error?.fields.password}
      />
      {creating && needsCode && (
        <Field label="Invite code" name="code" hint="Ask whoever runs this site." error={error?.fields.code} />
      )}
      {error && Object.keys(error.fields).length === 0 && (
        <p className="problem" role="alert">
          {error.message}
        </p>
      )}
      <button className="btn primary large" type="submit" disabled={busy} style={{ width: '100%' }}>
        {creating ? 'Create account' : 'Sign in'}
      </button>
      <p className="small soft">You only need an account to host. Guests join with a link.</p>
    </form>
  );
}
