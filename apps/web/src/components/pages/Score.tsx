'use client';

import type { Segment, SimulationResult } from '@interject/engine/sim';
import { useEffect, useMemo, useRef } from 'react';
import { voiceColor } from '@/lib/voices';

/** Wide enough for a word to fit in the time it takes to say it. */
const PX_PER_SECOND = 104;
const x = (ms: number) => (ms / 1000) * PX_PER_SECOND;

interface Piece {
  start: number;
  end: number;
  quiet: boolean;
  cut: boolean;
  text: string;
}

/** Splits the agent's speech wherever it lowered or raised its voice. */
function pieces(segment: Segment, marks: SimulationResult['marks']): Piece[] {
  const changes = marks.filter(
    (m) => (m.kind === 'duck' || m.kind === 'unduck') && m.at > segment.start && m.at < segment.end,
  );
  const out: Piece[] = [];
  let start = segment.start;
  // Speech always starts, and resumes, at full volume.
  let quiet = false;
  for (const c of [...changes, { at: segment.end, kind: 'end' as const }]) {
    out.push({ start, end: c.at, quiet, cut: false, text: out.length === 0 ? segment.text : '' });
    start = c.at;
    quiet = c.kind === 'duck';
  }
  const last = out[out.length - 1];
  if (last) last.cut = Boolean(segment.cutOff);
  return out;
}

export function Score({ result, time, agentName }: { result: SimulationResult; time: number; agentName: string }) {
  const scroller = useRef<HTMLDivElement>(null);
  const { scenario, segments, marks, durationMs } = result;
  const lanes = useMemo(
    () => [
      ...scenario.participants.map((p, i) => ({
        id: p.id,
        name: p.name,
        color: voiceColor(i),
        note: p.isAgent ? 'another AI' : '',
      })),
      { id: 'agent', name: agentName, color: voiceColor(0, true), note: 'AI' },
    ],
    [scenario, agentName],
  );
  const waits = useMemo(() => {
    const out: Array<{ start: number; end: number }> = [];
    for (const m of marks) {
      if (m.kind !== 'prepare') continue;
      const next = [
        ...segments.filter((s) => s.kind === 'agent').map((s) => s.start),
        ...marks.filter((k) => k.kind === 'discard').map((k) => k.at),
      ].filter((t) => t >= m.at);
      if (next.length > 0) out.push({ start: m.at, end: Math.min(...next) });
    }
    return out;
  }, [marks, segments]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const head = x(time);
    if (head < el.scrollLeft || head > el.scrollLeft + el.clientWidth * 0.75)
      el.scrollLeft = Math.max(0, head - el.clientWidth * 0.45);
  }, [time]);

  const width = x(durationMs) + 24;
  return (
    <div className="score">
      <ul className="score-names" aria-hidden="true">
        {lanes.map((l) => (
          <li key={l.id} style={{ color: l.color }}>
            <span>
              {l.name}
              {l.note && <small>{l.note}</small>}
            </span>
          </li>
        ))}
      </ul>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable area must be reachable by keyboard */}
      <section className="score-scroll" ref={scroller} tabIndex={0} aria-label="Timeline of who speaks when">
        <div className="score-sheet" style={{ width }}>
          {lanes.map((l) => (
            <div
              key={l.id}
              className={l.id === 'agent' ? 'lane agent-lane' : 'lane'}
              style={{ '--voice': l.color } as React.CSSProperties}
            >
              {l.id === 'agent' &&
                waits.map((w) => (
                  <div key={w.start} className="thinking" style={{ left: x(w.start), width: x(w.end - w.start) }} />
                ))}
              {l.id === 'agent' &&
                marks
                  .filter((m) => m.kind === 'hand_up')
                  .map((m) => (
                    <span key={m.at} className="hand" style={{ left: x(m.at) }}>
                      hand up
                    </span>
                  ))}
              {segments
                .filter((s) => s.speaker === l.id)
                .flatMap((s) =>
                  (s.kind === 'agent' ? pieces(s, marks) : [{ ...s, quiet: false, cut: false, text: s.text }]).map(
                    (p) => (
                      <div
                        key={`${s.start}-${p.start}`}
                        className={['sound', p.quiet && 'quiet', p.cut && 'cut', s.kind === 'noise' && 'noise']
                          .filter(Boolean)
                          .join(' ')}
                        style={{ left: x(p.start), width: Math.max(3, x(p.end - p.start)) }}
                        title={s.text}
                      >
                        <span>{s.kind === 'noise' ? '' : p.text}</span>
                      </div>
                    ),
                  ),
                )}
            </div>
          ))}
          <div className="unplayed" style={{ width: Math.max(0, width - x(time)) }} />
          <div className="playhead" style={{ left: x(time) }} />
        </div>
      </section>
    </div>
  );
}
