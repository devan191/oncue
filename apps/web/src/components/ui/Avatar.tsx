import type { CSSProperties } from 'react';

const initials = (name: string) => {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? (parts.at(-1)?.[0] ?? '') : '')).toUpperCase();
};

interface Props {
  name: string;
  photo?: string | null | undefined;
  slot?: number;
  size?: string;
}

export function Avatar({ name, photo, slot = 0, size }: Props) {
  return (
    <span
      className={`avatar tint-${slot % 6}`}
      style={size ? ({ '--size': size } as CSSProperties) : undefined}
      aria-hidden="true"
    >
      {initials(name)}
      {/* Over the initials, which stay if the picture cannot be loaded. */}
      {/* biome-ignore lint/performance/noImgElement: already the right size, and served by our own API */}
      {photo && <img key={photo} src={photo} alt="" decoding="sync" onError={(e) => e.currentTarget.remove()} />}
    </span>
  );
}
