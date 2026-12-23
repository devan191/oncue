'use client';

import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';

interface Props {
  /** Accessible name of the button. */
  label: string;
  button: ReactNode;
  className?: string;
  place?: string;
  children: ReactNode;
}

const itemsIn = (root: HTMLElement | null) => [...(root?.querySelectorAll<HTMLElement>('.menu button, .menu a') ?? [])];

/** A button with a pop-up menu: arrow keys move, Escape and a click elsewhere close it. */
export function Menu({ label, button, className = 'icon-btn', place = 'down end', children }: Props) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    itemsIn(root.current)[0]?.focus({ preventScroll: true });
    const away = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);

  const close = () => {
    setOpen(false);
    root.current?.querySelector('button')?.focus();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (!open) return;
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const all = itemsIn(root.current);
    all[(all.indexOf(document.activeElement as HTMLElement) + step + all.length) % all.length]?.focus();
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: only listens to keys from the controls inside it
    <div className="menu-anchor" ref={root} onKeyDown={onKeyDown}>
      <button
        type="button"
        className={className}
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        {button}
      </button>
      {open && (
        // biome-ignore lint/a11y/useKeyWithClickEvents: closing follows from activating an item, by key or pointer
        // biome-ignore lint/a11y/noStaticElementInteractions: see above
        <div
          id={id}
          className={`menu ${place}`}
          onClick={(e) => (e.target as HTMLElement).closest('button, a') && setOpen(false)}
        >
          {children}
        </div>
      )}
    </div>
  );
}
