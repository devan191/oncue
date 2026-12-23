'use client';

import { type AgentSettings, type UserView, VOICES } from '@interject/contracts';
import { type FormEvent, useState } from 'react';
import { type ApiFailure, api } from '@/lib/api';
import { Field, Switch, TextArea } from '../ui/Field';
import { Pebble, type PebbleMood } from '../ui/Pebble';

const WHEN: Array<{ id: AgentSettings['proactivity']; label: string; hint: string }> = [
  { id: 'quiet', label: 'Only when spoken to', hint: 'The calmest choice for big meetings.' },
  {
    id: 'balanced',
    label: 'When nobody else answers',
    hint: 'Takes a question that is left hanging, and points out important mistakes.',
  },
  { id: 'active', label: 'Whenever it can help', hint: 'Speaks up more readily, in gaps.' },
];

const wordList = (text: string) => [
  ...new Set(
    text
      .split(/[,;\n]/)
      .map((w) => w.trim())
      .filter(Boolean),
  ),
];
/** A problem with one entry is reported under its number. */
const vocabularyProblem = (error: ApiFailure | null) =>
  Object.keys(error?.fields ?? {}).some((k) => k.startsWith('assistant.vocabulary.'))
    ? 'Keep each entry under 50 characters, and separate them with commas.'
    : undefined;

export function Assistant({ user, onChange }: { user: UserView; onChange: () => Promise<void> }) {
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [error, setError] = useState<ApiFailure | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [mood, setMood] = useState<PebbleMood>('idle');
  const a = user.assistant;

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (k: string) => String(f.get(k) ?? '');
    setState('saving');
    setError(null);
    try {
      await api.updateMe({
        assistant: {
          ...a,
          name: text('name'),
          voice: text('voice'),
          proactivity: text('proactivity') as AgentSettings['proactivity'],
          canInterrupt: f.get('canInterrupt') === 'on',
          autoJoin: f.get('autoJoin') === 'on',
          webSearch: f.get('webSearch') === 'on',
          brief: { ...a.brief, context: text('context'), boundaries: text('boundaries') },
          vocabulary: wordList(text('vocabulary')),
        },
      });
      await onChange();
      setState('saved');
      setMood('waiting');
      setTimeout(() => setMood('idle'), 900);
    } catch (err) {
      setError(err as ApiFailure);
      setState('idle');
    }
  }
  const problem = (k: string) => error?.fields[`assistant.${k}`];

  return (
    <>
      <section className="card assistant-face">
        <Pebble size={96} mood={mood} />
        <div className="stack-sm">
          <h2>{(name ?? a.name) || 'Your assistant'}</h2>
          <p className="soft small">
            These settings apply to every new meeting. You can change what it knows for each one.
          </p>
        </div>
      </section>
      <form className="stack" onSubmit={submit} onChange={() => setState('idle')} noValidate>
        <section className="card stack">
          <Field
            label="Name"
            name="name"
            defaultValue={a.name}
            maxLength={30}
            onChange={(e) => setName(e.target.value)}
            hint="Short, and not the name of anybody in your meetings. People say it to get its attention."
            error={problem('name')}
          />
          <label className="field">
            <span>Voice</span>
            <select name="voice" defaultValue={a.voice}>
              {VOICES.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label}
                </option>
              ))}
            </select>
          </label>
        </section>
        <section className="card">
          <h2>When it speaks</h2>
          <fieldset className="group rows">
            <legend className="hidden-label">When it speaks</legend>
            {WHEN.map((w) => (
              <label key={w.id} className="choice">
                <input type="radio" name="proactivity" value={w.id} defaultChecked={a.proactivity === w.id} />
                <span>
                  <b>{w.label}</b>
                  <small>{w.hint}</small>
                </span>
              </label>
            ))}
            <Switch
              label="May cut in"
              hint="Only to stop a costly mistake that is about to happen."
              name="canInterrupt"
              defaultChecked={a.canInterrupt}
            />
            <Switch
              label="Joins by itself"
              hint="Comes in with the first person. Otherwise you bring it in from the call."
              name="autoJoin"
              defaultChecked={a.autoJoin}
            />
          </fieldset>
        </section>
        <section className="card stack">
          <h2>What it knows</h2>
          <TextArea
            label="Background"
            name="context"
            defaultValue={a.brief.context}
            maxLength={6000}
            placeholder="Your team, current projects, owners and dates."
            hint="It may repeat anything written here to everyone in the meeting."
            error={problem('brief.context')}
          />
          <TextArea
            label="Words to get right"
            name="vocabulary"
            defaultValue={(a.vocabulary ?? []).join(', ')}
            maxLength={2500}
            style={{ minHeight: '3.25rem' }}
            placeholder="Priyanka, LiveKit, kubectl, Zerodha"
            hint="Names and terms that are easily misheard, separated by commas. Everybody in a meeting is known already."
            error={problem('vocabulary') ?? vocabularyProblem(error)}
          />
          <TextArea
            label="Topics to decline"
            name="boundaries"
            defaultValue={a.brief.boundaries}
            maxLength={1000}
            style={{ minHeight: '3.25rem' }}
            placeholder="Budget, hiring"
            error={problem('brief.boundaries')}
          />
          <Switch
            label="Looks things up on the web"
            hint="When a question needs it. The search words go to Tavily, a search service, and the links appear in the chat. Never while it stands in for you."
            name="webSearch"
            defaultChecked={a.webSearch}
          />
        </section>
        {error && (
          <p className="problem" role="alert">
            {error.message}
          </p>
        )}
        <button type="submit" className="btn primary" disabled={state === 'saving'}>
          {state === 'saved' ? 'Saved' : 'Save'}
        </button>
      </form>
    </>
  );
}
