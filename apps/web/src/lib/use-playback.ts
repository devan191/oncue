'use client';

import type { SimulationResult } from '@interject/engine/sim';
import { useCallback, useEffect, useRef, useState } from 'react';

/** A playhead over a finished simulation, with optional speech from the browser's own voices. */
export function usePlayback(
  result: Pick<SimulationResult, 'durationMs' | 'segments'>,
  options: {
    autoPlay?: boolean;
    sound?: boolean;
    from?: number;
    /** At least this many milliseconds between two updates. */
    every?: number;
    /** Stands still without being stopped, for as long as nobody can see it. */
    paused?: boolean;
  } = {},
) {
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const last = useRef(0);
  const said = useRef(0);
  const { sound = false, autoPlay = false, from = 0, every = 0, paused = false } = options;

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new result restarts playback
  useEffect(() => {
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    said.current = from;
    setTime(autoPlay && still ? result.durationMs : from);
    setPlaying(autoPlay && !still);
  }, [result]);

  useEffect(() => {
    if (!playing || paused) return;
    let frame = 0;
    last.current = performance.now();
    const step = (now: number) => {
      frame = requestAnimationFrame(step);
      if (now - last.current < every) return;
      const delta = Math.min(100, now - last.current);
      last.current = now;
      setTime((t) => Math.min(result.durationMs, t + delta));
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [playing, paused, every, result]);

  useEffect(() => {
    if (time >= result.durationMs) setPlaying(false);
  }, [time, result]);

  useEffect(() => {
    if (!sound || !playing || !('speechSynthesis' in window)) return;
    const speakers = [...new Set(result.segments.map((s) => s.speaker))];
    for (const s of result.segments) {
      if (s.start < said.current || s.start > time || s.kind === 'noise') continue;
      const u = new SpeechSynthesisUtterance(s.text);
      const voices = speechSynthesis.getVoices().filter((v) => v.lang.startsWith('en'));
      const i = speakers.indexOf(s.speaker);
      const v = voices[i % Math.max(1, voices.length)];
      if (v) u.voice = v;
      u.pitch = s.kind === 'agent' ? 1 : 0.8 + (i % 4) * 0.15;
      u.rate = 1.1;
      speechSynthesis.speak(u);
    }
    said.current = time + 0.001;
  }, [time, sound, playing, result]);

  useEffect(() => {
    if ((!playing || !sound) && 'speechSynthesis' in window) speechSynthesis.cancel();
  }, [playing, sound]);

  const seek = useCallback((t: number) => {
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    said.current = t;
    setTime(t);
  }, []);
  const toggle = useCallback(() => {
    setPlaying((p) => {
      if (!p) {
        setTime((t) => {
          if (t < result.durationMs) return t;
          said.current = 0;
          return 0;
        });
      }
      return !p;
    });
  }, [result]);
  return { time, playing, seek, toggle };
}
