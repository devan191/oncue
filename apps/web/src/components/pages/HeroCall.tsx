'use client';

import type { SimulationResult } from '@interject/engine/sim';
import { HandPalm, MicrophoneSlash, Pause, Play } from '@phosphor-icons/react';
import { type CSSProperties, useCallback, useEffect, useRef, useState } from 'react';
import { AGENT_STATE } from '@/lib/agent-state';
import { usePlayback } from '@/lib/use-playback';
import type { AgentState } from '@/lib/use-room';
import { voiceColor } from '@/lib/voices';
import { Avatar } from '../ui/Avatar';
import { Pebble } from '../ui/Pebble';

export interface HeroRun extends Pick<SimulationResult, 'durationMs' | 'segments' | 'states'> {
  people: Array<{ id: string; name: string }>;
  from: number;
}

/** A meeting window playing a real run of the engine, calculated when the page was built. */
export function HeroCall({ result }: { result: HeroRun }) {
  const { people, from } = result;
  const window_ = useRef<HTMLElement>(null);
  const [inView, setInView] = useState(true);
  useEffect(() => {
    const el = window_.current;
    if (!el) return;
    const watch = new IntersectionObserver(([e]) => setInView(e?.isIntersecting ?? true));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  // Words appear a few times a second. Drawing all of it for every frame of the screen would be for nobody.
  const { time, playing, toggle, seek } = usePlayback(result, { autoPlay: true, from, every: 80, paused: !inView });
  useEffect(() => {
    if (time < result.durationMs || !window.matchMedia('(prefers-reduced-motion: no-preference)').matches) return;
    const again = setTimeout(() => {
      seek(0);
      toggle();
    }, 2500);
    return () => clearTimeout(again);
  }, [time, result, seek, toggle]);

  const talking = result.segments.filter((s) => s.start <= time && s.end > time);
  const agentTalking = talking.some((s) => s.kind === 'agent');
  const state = (result.states.filter((s) => s.at <= time).at(-1)?.state ?? 'idle') as AgentState;
  const said = result.segments.filter((s) => s.start <= time && s.kind !== 'noise').slice(-2);
  const live = useRef(false);
  live.current = agentTalking && playing;
  const level = useCallback(() => (live.current ? 0.35 + 0.3 * Math.abs(Math.sin(performance.now() / 130)) : 0), []);
  const nameOf = (id: string) => (id === 'agent' ? 'Nova' : (people.find((p) => p.id === id)?.name ?? ''));

  return (
    <section ref={window_} className="hero-call" aria-label="Example: a standup where Nova stands in for Dhruv">
      <div className="hero-tiles">
        {people.map((p, i) => {
          const speaking = talking.some((s) => s.speaker === p.id);
          return (
            <div key={p.id} className="slot">
              <div className={`tile tint-${i}${speaking ? ' speaking' : ''}`}>
                <Avatar name={p.name} slot={i} size="clamp(2.75rem, 7vw, 5.5rem)" />
                <span className="tag">
                  {!speaking && <MicrophoneSlash size={14} weight="fill" aria-label="Microphone off" />}
                  <span>{p.name}</span>
                </span>
              </div>
            </div>
          );
        })}
        <div className="slot">
          <div className={`tile nova-tile${agentTalking ? ' speaking' : ''}`}>
            <Pebble size={132} mood={AGENT_STATE[state].mood} level={level} />
            <span className="nova-state">{AGENT_STATE[state].label}</span>
            <span className="tag">
              {state === 'holding' && <HandPalm size={14} weight="fill" className="tag-hand" />}
              <span>Nova for Dhruv</span>
              <abbr title="Artificial intelligence">AI</abbr>
            </span>
          </div>
        </div>
      </div>
      <div className="hero-foot">
        <div className="captions">
          {said.map((s) => {
            const words = s.text.replace(/\[\d+\]\s*/g, '').split(' ');
            const share = Math.min(1, (time - s.start) / Math.max(1, (s.end - s.start) * 0.95));
            const slot = people.findIndex((p) => p.id === s.speaker);
            return (
              <p key={s.start}>
                <b style={{ color: voiceColor(slot, s.kind === 'agent') } as CSSProperties}>{nameOf(s.speaker)}</b>
                <span>
                  <span>{words.slice(0, Math.max(1, Math.ceil(words.length * share))).join(' ')}</span>
                </span>
              </p>
            );
          })}
        </div>
        <button
          type="button"
          className="round"
          aria-label={playing ? 'Pause the example' : 'Play the example'}
          onClick={toggle}
        >
          {playing ? <Pause size={20} weight="fill" /> : <Play size={20} weight="fill" />}
        </button>
      </div>
    </section>
  );
}
