import Link from 'next/link';

export function Mark({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <defs>
        <linearGradient id="mark" x1="0" y1="0" x2="0.7" y2="1">
          <stop offset="0" stopColor="#ff9a5a" />
          <stop offset="1" stopColor="#ff2d6f" />
        </linearGradient>
      </defs>
      <path d="M32 0c23 0 32 9 32 32S55 64 32 64 0 55 0 32 9 0 32 0Z" fill="url(#mark)" />
      <path
        d="M31 13c11-1 20 7 20 18 0 12-8 20-19 20-3 0-6-.6-8.5-1.7L15 52l2.3-8.2C14.5 40.5 13 36 13 31.5 13 21 20.5 14 31 13Z"
        fill="#fff"
      />
      <path d="M24 28v7M32 24v15M40 28v7" stroke="#ff3d66" strokeWidth="4.5" strokeLinecap="round" />
    </svg>
  );
}

export function Brand() {
  return (
    <Link href="/" className="brand">
      <Mark />
      OnCue
    </Link>
  );
}
