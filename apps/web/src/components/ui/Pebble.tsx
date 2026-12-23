'use client';

import { useEffect, useRef } from 'react';

export type PebbleMood = 'idle' | 'thinking' | 'waiting' | 'speaking' | 'muted';

interface Props {
  /** CSS pixels. The canvas is square. */
  size: number;
  mood?: PebbleMood;
  /** 0 to 1, read once per frame. */
  level?: () => number;
}

/** How each state moves: speed of drift, how lumpy the outline is, resting size. */
const MOOD: Record<PebbleMood, { speed: number; wobble: number; size: number; alpha: number }> = {
  idle: { speed: 0.35, wobble: 0.05, size: 0.62, alpha: 1 },
  thinking: { speed: 1.5, wobble: 0.1, size: 0.56, alpha: 1 },
  waiting: { speed: 0.7, wobble: 0.07, size: 0.68, alpha: 1 },
  speaking: { speed: 1, wobble: 0.09, size: 0.62, alpha: 1 },
  muted: { speed: 0.12, wobble: 0.03, size: 0.5, alpha: 0.4 },
};
const LAYERS = [
  { from: '#ffc04d', to: '#ff7a45', turn: 0.9, scale: 1.16, alpha: 0.38 },
  { from: '#ff7a45', to: '#ff2d6f', turn: -0.7, scale: 1.07, alpha: 0.55 },
  { from: '#ff9a5a', to: '#ff2d6f', turn: 0.5, scale: 0.96, alpha: 1 },
];
const POINTS = 28;
/** The canvas reaches past its box, so a loud voice never gets cut off at the edge. */
const BLEED = 1.24;

/**
 * Nova's face: a soft pebble that swells with its voice, stirs while it thinks and settles when it
 * listens. State is always written next to it as well; the shape alone is decoration.
 */
export function Pebble({ size, mood = 'idle', level }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef({ mood, level });
  live.current = { mood, level };

  useEffect(() => {
    const el = canvas.current;
    const g = el?.getContext('2d');
    if (!el || !g) return;
    const ratio = Math.min(3, window.devicePixelRatio || 1);
    el.width = el.height = Math.round(size * BLEED * ratio);
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const now = { ...MOOD[live.current.mood], voice: 0 };
    let phase = 1.7;
    let last = 0;
    let frame = 0;
    let seen = true;

    const draw = (t: number) => {
      frame = 0;
      const dt = Math.min(0.05, (t - last) / 1000);
      last = t;
      const target = MOOD[live.current.mood];
      // Ease towards the new state, so changes look like one shape reacting, not a swap.
      const k = still ? 1 : 1 - Math.exp(-dt * 7);
      for (const key of ['speed', 'wobble', 'size', 'alpha'] as const) now[key] += (target[key] - now[key]) * k;
      const voice = Math.min(1, live.current.level?.() ?? 0);
      now.voice += (voice - now.voice) * (voice > now.voice ? Math.min(1, dt * 26) : Math.min(1, dt * 9));
      if (!still) phase += dt * now.speed * (1 + now.voice);

      const c = el.width / 2;
      const radius = (c / BLEED) * now.size * (1 + now.voice * 0.22);
      g.clearRect(0, 0, el.width, el.height);
      for (const [i, layer] of LAYERS.entries()) {
        const wobble = now.wobble * (1 + now.voice * 0.6) * (i === 2 ? 0.8 : 1.25);
        const drift = phase * layer.turn;
        const pts = Array.from({ length: POINTS }, (_, n) => {
          const a = (n / POINTS) * Math.PI * 2;
          // Two and three soft lobes, sliding against each other. More would look spiky.
          const lobes = Math.sin(2 * a + drift + i) + 0.7 * Math.sin(3 * a - drift * 1.4 + i * 2);
          const r = radius * layer.scale * (1 + wobble * lobes);
          return [c + Math.cos(a) * r, c + Math.sin(a) * r] as const;
        });
        g.beginPath();
        for (let n = 0; n < POINTS; n++) {
          const [x, y] = pts[n] as readonly [number, number];
          const [nx, ny] = pts[(n + 1) % POINTS] as readonly [number, number];
          if (n === 0) {
            const [px, py] = pts[POINTS - 1] as readonly [number, number];
            g.moveTo((px + x) / 2, (py + y) / 2);
          }
          g.quadraticCurveTo(x, y, (x + nx) / 2, (y + ny) / 2);
        }
        const fill = g.createLinearGradient(c - radius, c - radius, c + radius * 0.6, c + radius);
        fill.addColorStop(0, layer.from);
        fill.addColorStop(1, layer.to);
        g.globalAlpha = layer.alpha * now.alpha;
        g.fillStyle = fill;
        g.fill();
      }
      g.globalAlpha = 1;
      if (seen && (!still || Math.abs(target.size - now.size) > 0.001)) frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    // Out of sight it rests, and carries on where it was.
    const watch = new IntersectionObserver(([e]) => {
      seen = e?.isIntersecting ?? true;
      if (seen && !frame) frame = requestAnimationFrame(draw);
    });
    watch.observe(el);
    // With reduced motion there is no loop, so redraw when the state changes.
    const poll = still ? setInterval(() => (frame = requestAnimationFrame(draw)), 400) : undefined;
    return () => {
      watch.disconnect();
      cancelAnimationFrame(frame);
      clearInterval(poll);
    };
  }, [size]);

  const side = size * BLEED;
  const margin = (size - side) / 2;
  // biome-ignore lint/a11y/noAriaHiddenOnFocusable: a canvas is not focusable, and the state is written next to it
  return <canvas ref={canvas} className="pebble" style={{ width: side, height: side, margin }} aria-hidden="true" />;
}
