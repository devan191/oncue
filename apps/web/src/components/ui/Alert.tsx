'use client';

import { type ReactNode, useEffect, useRef } from 'react';

export interface Question {
  title: string;
  text: string;
  /** What the button does, in the same words as the title. */
  action: string;
  run: () => unknown;
}

/** Asks before something that cannot be undone. Cancel has the focus, so Enter alone does no harm. */
export function Alert({ ask, onDone }: { ask: Question | null; onDone: () => void }): ReactNode {
  const dialog = useRef<HTMLDialogElement>(null);
  // Kept while the dialog fades out, so its words do not vanish first.
  const last = useRef<Question | null>(null);
  if (ask) last.current = ask;
  const shown = last.current;
  useEffect(() => {
    if (ask) dialog.current?.showModal();
    else dialog.current?.close();
  }, [ask]);
  return (
    <dialog ref={dialog} className="sheet alert" aria-label={shown?.title ?? ''} onClose={onDone}>
      <h2>{shown?.title}</h2>
      <p>{shown?.text}</p>
      <div>
        <button type="button" className="btn" onClick={onDone}>
          Cancel
        </button>
        <button
          type="button"
          className="btn danger"
          onClick={() => {
            onDone();
            void shown?.run();
          }}
        >
          {shown?.action}
        </button>
      </div>
    </dialog>
  );
}
