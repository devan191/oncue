'use client';

import { type CSSProperties, useId } from 'react';

interface Props {
  label: string;
  value: number;
  min?: number;
  max?: number;
  disabled?: boolean;
  /** What the value is called, when the number says little. */
  show?: string;
  onChange: (v: number) => void;
}

export function Slider({ label, value, min = 0, max = 100, disabled, show, onChange }: Props) {
  const id = useId();
  const at = (v: number) => `${((v - min) / (max - min)) * 100}%`;
  // Ranges that go both ways fill from the middle.
  const zero = min < 0 ? 0 : min;
  const fill = {
    '--from': at(Math.min(value, zero)),
    '--to': at(Math.max(value, zero)),
  } as CSSProperties;
  return (
    <div className="slider">
      <label htmlFor={id}>{label}</label>
      <output htmlFor={id} className="tabular">
        {show ?? value}
      </output>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        value={value}
        disabled={disabled}
        style={fill}
        onChange={(e) => onChange(Number(e.target.value))}
        onDoubleClick={() => onChange(zero)}
      />
    </div>
  );
}
