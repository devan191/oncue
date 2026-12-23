import type { CSSProperties } from 'react';

interface Props<T extends string> {
  label: string;
  value: T;
  options: ReadonlyArray<{ id: T; label: string; dot?: boolean }>;
  onChange: (id: T) => void;
}

/** A macOS-style segmented control. */
export function Segments<T extends string>({ label, value, options, onChange }: Props<T>) {
  const index = Math.max(
    0,
    options.findIndex((o) => o.id === value),
  );
  return (
    <fieldset className="segments" style={{ '--count': options.length, '--index': index } as CSSProperties}>
      <legend className="hidden-label">{label}</legend>
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={o.id === value} onClick={() => onChange(o.id)}>
          {o.label}
          {o.dot && (
            <span className="dot">
              <span className="hidden-label">new</span>
            </span>
          )}
        </button>
      ))}
    </fieldset>
  );
}
