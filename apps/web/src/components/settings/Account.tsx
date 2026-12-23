'use client';

import type { SessionView, UserView } from '@interject/contracts';
import { Desktop, DeviceMobile } from '@phosphor-icons/react';
import { type FormEvent, useCallback, useState } from 'react';
import { type ApiFailure, api } from '@/lib/api';
import { leave, useLoad } from '@/lib/use-load';
import { day } from '@/lib/voices';
import { Field } from '../ui/Field';
import { Sheet } from '../ui/Sheet';

type Dialog = 'email' | 'password' | 'delete';
const TITLE: Record<Dialog, string> = {
  email: 'Change email',
  password: 'Change password',
  delete: 'Delete your account?',
};

export function Account({ user, onChange }: { user: UserView; onChange: () => Promise<void> }) {
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [said, setSaid] = useState('');
  const load = useCallback(() => api.sessions(), []);
  const { data: sessions, reload } = useLoad(load, { key: 'sessions' });
  const done = async (message: string) => {
    setDialog(null);
    setSaid(message);
    await Promise.all([onChange(), reload()]);
  };

  return (
    <>
      <section className="card">
        <h2>Signing in</h2>
        <div className="rows">
          <Row label="Email" value={user.email}>
            <button type="button" className="btn small" onClick={() => setDialog('email')}>
              Change
            </button>
          </Row>
          <Row label="Password">
            <button type="button" className="btn small" onClick={() => setDialog('password')}>
              Change
            </button>
          </Row>
        </div>
        {said && (
          <p className="small soft" role="status">
            {said}
          </p>
        )}
      </section>
      <section className="card">
        <h2>Signed in on</h2>
        <ul className="rows">
          {(sessions ?? []).map((s) => (
            <Device key={s.id} session={s} />
          ))}
        </ul>
        <div className="row">
          {(sessions?.length ?? 0) > 1 && (
            <button
              type="button"
              className="btn small"
              onClick={() => api.signOutOthers().then(() => done('Signed out everywhere else.'))}
            >
              Sign out everywhere else
            </button>
          )}
          <button type="button" className="btn small" onClick={() => api.logout().finally(() => leave('/'))}>
            Sign out
          </button>
        </div>
      </section>
      <section className="card">
        <Row label="Delete account" hint="Your meetings, notes and transcripts go with it.">
          <button type="button" className="btn small danger" onClick={() => setDialog('delete')}>
            Delete
          </button>
        </Row>
      </section>
      <Sheet title={dialog ? TITLE[dialog] : ''} open={dialog !== null} onClose={() => setDialog(null)}>
        {dialog && <Secure dialog={dialog} onCancel={() => setDialog(null)} onDone={done} />}
      </Sheet>
    </>
  );
}

function Row({
  label,
  hint,
  value,
  children,
}: {
  label: string;
  hint?: string;
  value?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="set-row">
      <span>
        <b>{label}</b>
        {hint && <small>{hint}</small>}
      </span>
      <span className="set-value">
        {value && <span className="soft">{value}</span>}
        {children}
      </span>
    </div>
  );
}

function Device({ session: s }: { session: SessionView }) {
  const Icon = /iPhone|iPad|Android/.test(s.device) ? DeviceMobile : Desktop;
  return (
    <li className="set-row device">
      <Icon size={22} />
      <span>
        <b>{s.device}</b>
        <small>{s.current ? 'This device' : `Since ${day(s.since).replace(/^[TY]/, (c) => c.toLowerCase())}`}</small>
      </span>
    </li>
  );
}

/** Three small forms with one thing in common: they need the password. */
function Secure({ dialog, onCancel, onDone }: { dialog: Dialog; onCancel: () => void; onDone: (m: string) => void }) {
  const [error, setError] = useState<ApiFailure | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (k: string) => String(f.get(k) ?? '');
    setBusy(true);
    setError(null);
    try {
      if (dialog === 'email') {
        await api.changeEmail({ email: text('email'), password: text('password') });
        onDone('Email changed.');
      } else if (dialog === 'password') {
        await api.changePassword({ current: text('current'), next: text('next') });
        onDone('Password changed. Your other devices were signed out.');
      } else {
        await api.deleteAccount(text('password'));
        leave('/');
      }
    } catch (err) {
      setError(err as ApiFailure);
      setBusy(false);
    }
  }
  const problem = (k: string) => error?.fields[k];
  return (
    <form onSubmit={submit} noValidate style={{ display: 'contents' }}>
      <div className="sheet-body stack">
        {dialog === 'delete' && (
          <p>
            All your meetings, notes and transcripts are deleted, and calls that are running end. This can’t be undone.
          </p>
        )}
        {dialog === 'email' && (
          <Field label="New email" name="email" type="email" autoComplete="email" error={problem('email')} />
        )}
        <Field
          label={dialog === 'password' ? 'Current password' : 'Password'}
          name={dialog === 'password' ? 'current' : 'password'}
          type="password"
          autoComplete="current-password"
          error={problem('current') ?? problem('password')}
        />
        {dialog === 'password' && (
          <Field
            label="New password"
            name="next"
            type="password"
            autoComplete="new-password"
            hint="At least 10 characters."
            error={problem('next')}
          />
        )}
        {error && Object.keys(error.fields).length === 0 && (
          <p className="problem" role="alert">
            {error.message}
          </p>
        )}
      </div>
      <footer className="sheet-foot">
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className={dialog === 'delete' ? 'btn danger' : 'btn primary'} disabled={busy}>
          {dialog === 'delete' ? 'Delete account' : 'Save'}
        </button>
      </footer>
    </form>
  );
}
