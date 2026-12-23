'use client';

import type { AgentSettings, UserView } from '@interject/contracts';
import Link from 'next/link';
import { type FormEvent, useState } from 'react';
import type { ApiFailure } from '@/lib/api';
import { Field, Switch, TextArea } from '../ui/Field';
import { Segments } from '../ui/Segments';

type Role = 'participant' | 'delegate' | 'none';
interface Values {
  title: string;
  scheduledFor: string | null;
  waitingRoom: boolean;
  agent: AgentSettings;
}
interface Props {
  user: UserView;
  /** What to start from. */
  initial?: Values;
  /** Words on the button. */
  action?: string;
  onSave: (v: Values) => Promise<void>;
  onCancel: () => void;
}

/** "2026-01-05T10:00" in the reader's own time, which is what the browser's date field speaks. */
function toLocal(date: Date): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
export function nextHour(): Date {
  const d = new Date();
  d.setHours(d.getHours() + 1, 0, 0, 0);
  return d;
}

export function MeetingForm({ user, initial, action, onSave, onCancel }: Props) {
  const base = initial?.agent ?? user.assistant;
  const [role, setRole] = useState<Role>(!base.enabled ? 'none' : base.mode);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiFailure | null>(null);
  const name = base.name;
  const start = initial ? initial.scheduledFor : nextHour().toISOString();

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (k: string, fallback = '') => String(f.get(k) ?? fallback);
    setBusy(true);
    setError(null);
    try {
      const when = text('when');
      await onSave({
        title: text('title') || 'Meeting',
        scheduledFor: when ? new Date(when).toISOString() : null,
        waitingRoom: f.get('waitingRoom') === 'on',
        agent: {
          ...base,
          enabled: role !== 'none',
          mode: role === 'delegate' ? 'delegate' : 'participant',
          principalName: role === 'delegate' ? base.principalName || user.name : base.principalName,
          brief: {
            ...base.brief,
            update: text('update', base.brief.update),
            context: text('context', base.brief.context),
          },
        },
      });
    } catch (err) {
      setError(err as ApiFailure);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate style={{ display: 'contents' }}>
      <div className="sheet-body stack">
        <Field
          label="Title"
          name="title"
          defaultValue={initial?.title ?? ''}
          placeholder="Daily standup"
          maxLength={120}
          error={error?.fields.title}
        />
        <Field
          label="Starts"
          name="when"
          type="datetime-local"
          defaultValue={start ? toLocal(new Date(start)) : ''}
          hint="The link works before and after this time too."
          error={error?.fields.scheduledFor}
        />
        <div className="stack-sm">
          <p style={{ fontWeight: 550, fontSize: '0.9375rem' }}>{name}</p>
          <Segments
            label={`What ${name} does`}
            value={role}
            options={[
              { id: 'participant', label: 'Takes part' },
              { id: 'delegate', label: 'Stands in for me' },
              { id: 'none', label: 'Stays out' },
            ]}
            onChange={setRole}
          />
          <p className="small soft">
            {role === 'participant' && `${name} joins with the first person and answers when asked.`}
            {role === 'delegate' &&
              `${name} joins even if you never do, says it is an AI, and answers from what you write here. If you join, it steps back.`}
            {role === 'delegate' && (
              <>
                {' '}
                <Link href="/settings/voice">Let it speak in your voice</Link>
              </>
            )}
            {role === 'none' && 'No AI, no captions and no transcript.'}
          </p>
        </div>
        {role === 'delegate' && (
          <TextArea
            label="Your update"
            name="update"
            defaultValue={base.brief.update}
            maxLength={2000}
            placeholder="Yesterday I merged the search index. Today I’m on ranking. No blockers."
          />
        )}
        {role !== 'none' && (
          <TextArea
            label="What it should know"
            name="context"
            defaultValue={base.brief.context}
            maxLength={6000}
            hint={`${name} may repeat anything written here to the whole meeting.`}
          />
        )}
        <Switch
          label="Waiting room"
          hint="Guests wait until you let them in. If you’re not there, nobody gets in."
          name="waitingRoom"
          defaultChecked={initial?.waitingRoom ?? user.defaults.waitingRoom}
        />
        {error && (
          <p className="problem" role="alert">
            {error.message}
          </p>
        )}
      </div>
      <footer className="sheet-foot">
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={busy}>
          {action ?? (initial ? 'Save changes' : 'Create meeting')}
        </button>
      </footer>
    </form>
  );
}
