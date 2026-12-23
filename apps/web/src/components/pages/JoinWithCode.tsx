'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';

/** Accepts a code, a code without dashes, or a whole link pasted from a chat. */
export function readCode(text: string): string | null {
  const last = text.trim().toLowerCase().split(/[?#]/)[0]?.split('/').filter(Boolean).at(-1) ?? '';
  const letters = last.replace(/[^a-z]/g, '');
  return letters.length === 10 ? `${letters.slice(0, 3)}-${letters.slice(3, 7)}-${letters.slice(7)}` : null;
}

export function JoinWithCode() {
  const router = useRouter();
  const [text, setText] = useState('');
  const [wrong, setWrong] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const code = readCode(text);
    if (code) router.push(`/m/${code}`);
    else setWrong(true);
  };
  return (
    <form className="join-code" onSubmit={submit}>
      <input
        className="input"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setWrong(false);
        }}
        placeholder="Meeting code or link"
        aria-label="Meeting code or link"
        aria-invalid={wrong}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
      />
      <button type="submit" className="btn" disabled={!text.trim()}>
        Join
      </button>
      {wrong && (
        <p className="problem small" role="alert">
          That isn’t a meeting code. It looks like abc-defg-hjk.
        </p>
      )}
    </form>
  );
}
