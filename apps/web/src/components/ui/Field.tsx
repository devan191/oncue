import { type ComponentProps, type ReactNode, useId } from 'react';

type Common = { label: string; hint?: ReactNode; error?: string | undefined };

export function Field({ label, hint, error, ...input }: Common & ComponentProps<'input'>) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input {...input} id={id} aria-invalid={Boolean(error)} aria-describedby={`${id}-note`} />
      <Note id={`${id}-note`} hint={hint} error={error} />
    </div>
  );
}

export function TextArea({ label, hint, error, ...input }: Common & ComponentProps<'textarea'>) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <textarea {...input} id={id} aria-invalid={Boolean(error)} aria-describedby={`${id}-note`} />
      <Note id={`${id}-note`} hint={hint} error={error} />
    </div>
  );
}

function Note({ id, hint, error }: { id: string; hint?: ReactNode; error?: string | undefined }) {
  if (!hint && !error) return <span id={id} hidden />;
  return (
    <span id={id} className={error ? 'problem' : 'hint'}>
      {error ?? hint}
    </span>
  );
}

export function Switch({ label, hint, ...input }: { label: string; hint?: ReactNode } & ComponentProps<'input'>) {
  const note = useId();
  return (
    <label className="switch-row">
      <span>
        <b>{label}</b>
        {hint && <small id={note}>{hint}</small>}
      </span>
      {/* biome-ignore lint/a11y/useAriaPropsForRole: a checkbox already reports whether it is on */}
      <input type="checkbox" role="switch" aria-describedby={hint ? note : undefined} {...input} />
    </label>
  );
}
