'use client';

export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <main id="main" className="page stack">
      <h1>This page stopped working</h1>
      <p>Reload to carry on. If you were in a call, you can join again from the same link.</p>
      <button type="button" className="btn primary" onClick={reset}>
        Reload
      </button>
    </main>
  );
}
