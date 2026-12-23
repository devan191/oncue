'use client';

import type { UserView } from '@interject/contracts';
import { type FormEvent, useRef, useState } from 'react';
import { type ApiFailure, api } from '@/lib/api';
import { shrink } from '@/lib/effects/backdrops';
import { Avatar } from '../ui/Avatar';
import { Field } from '../ui/Field';

export function Profile({ user, onChange }: { user: UserView; onChange: () => Promise<void> }) {
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [error, setError] = useState<ApiFailure | null>(null);
  const [photoProblem, setPhotoProblem] = useState('');
  const [uploading, setUploading] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (k: string) => String(f.get(k) ?? '');
    setState('saving');
    setError(null);
    try {
      await api.updateMe({ name: text('name'), title: text('title'), pronouns: text('pronouns') });
      await onChange();
      setState('saved');
    } catch (err) {
      setError(err as ApiFailure);
      setState('idle');
    }
  }
  async function photo(run: () => Promise<unknown>) {
    setPhotoProblem('');
    setUploading(true);
    try {
      await run();
      await onChange();
    } catch (err) {
      const known = (err as ApiFailure).message;
      setPhotoProblem((err as ApiFailure).status === undefined ? 'That file could not be read as a picture.' : known);
    }
    setUploading(false);
  }

  return (
    <>
      <section className="card photo-card">
        <Avatar name={user.name} photo={user.photo} size="6.5rem" />
        <div className="stack-sm">
          <h2>{user.name}</h2>
          <p className="soft small">Your photo is shown when your camera is off.</p>
          <div className="row">
            <button type="button" className="btn small" disabled={uploading} onClick={() => input.current?.click()}>
              {user.photo ? 'Change photo' : 'Add a photo'}
            </button>
            {user.photo && (
              <button type="button" className="btn small" disabled={uploading} onClick={() => photo(api.removePhoto)}>
                Remove
              </button>
            )}
          </div>
          {photoProblem && (
            <p className="problem small" role="alert">
              {photoProblem}
            </p>
          )}
        </div>
        <input
          ref={input}
          type="file"
          accept="image/*"
          hidden
          aria-label="Your photo"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void photo(async () => api.setPhoto(await shrink(file, 512, 512)));
          }}
        />
      </section>
      <form className="card stack" onSubmit={submit} onChange={() => setState('idle')} noValidate>
        <Field
          label="Name"
          name="name"
          defaultValue={user.name}
          maxLength={60}
          error={error?.fields.name && 'Enter your name'}
        />
        <Field
          label="What you do"
          name="title"
          defaultValue={user.title}
          maxLength={60}
          placeholder="Product designer"
          hint="Shown under your name in the list of people."
        />
        <Field label="Pronouns" name="pronouns" defaultValue={user.pronouns} maxLength={30} placeholder="she/her" />
        {error && !error.fields.name && (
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
