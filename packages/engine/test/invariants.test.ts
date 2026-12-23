import { describe, expect, it } from 'vitest';
import { contentWordCount, type EngineEvent, FloorController, makeConfig, type Proactivity } from '../src/index.ts';
import { makeRandom } from '../src/sim/index.ts';

/**
 * Throws random, partly nonsensical event streams at the controller and checks the promises the
 * rest of the system relies on. Each seed is reproducible.
 */
const PHRASES = [
  'Nova, when is the demo?',
  'mm-hmm',
  '',
  'hold on',
  'never mind',
  'Arjun, can you take it?',
  'and then we',
  'Does anyone know the date?',
  'I think it is on Thursday at four',
  'Nova',
  'what about the second one?',
  'thanks Nova',
];
const PEOPLE = ['priya', 'arjun', 'meera', 'kabir', 'scout'];

function storm(seed: number) {
  const rnd = makeRandom(seed);
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)] as T;
  const canInterrupt = rnd() < 0.5;
  const floor = new FloorController(
    makeConfig({
      proactivity: pick<Proactivity>(['quiet', 'balanced', 'active']),
      canInterrupt,
      speculative: rnd() < 0.5,
    }),
  );
  const speaking = new Set<string>();
  const replies = new Map<string, 'preparing' | 'live' | 'done'>();
  let muted = false;
  let interjected = false;
  let live: string | null = null;
  let now = 0;
  const problems: string[] = [];
  const heardOver = new Map<string, string>();

  const send = (e: EngineEvent) => {
    if (e.type === 'speech_started') speaking.add(e.speaker);
    if (e.type === 'speech_ended' || e.type === 'participant_left') speaking.delete(e.speaker);
    if (e.type === 'command' && e.command === 'mute') muted = true;
    if (e.type === 'command' && e.command === 'unmute') muted = false;
    if (e.type === 'interjection' && e.urgency === 'critical') interjected = true;

    for (const fx of floor.dispatch(e)) {
      if (fx.type === 'prepare_reply') {
        if ([...replies.values()].some((s) => s !== 'done')) problems.push('two replies at once');
        if (muted) problems.push('prepared while muted');
        replies.set(fx.replyId, 'preparing');
      } else if (fx.type === 'discard_reply') {
        if (replies.get(fx.replyId) !== 'preparing') problems.push('discarded something that was not waiting');
        replies.set(fx.replyId, 'done');
      } else if (fx.type === 'start_playback') {
        if (replies.get(fx.replyId) !== 'preparing') problems.push('played an unknown or finished reply');
        if (muted) problems.push('spoke while muted');
        if (speaking.size > 0 && !(canInterrupt && interjected)) problems.push('started over somebody');
        replies.set(fx.replyId, 'live');
        live = fx.replyId;
        heardOver.clear();
      } else if (fx.type === 'stop_playback') {
        if (replies.get(fx.replyId) !== 'live') problems.push('stopped something that was not playing');
        replies.set(fx.replyId, 'done');
        live = null;
      } else if (fx.type === 'set_gain' || fx.type === 'pause_playback' || fx.type === 'resume_playback') {
        if (fx.replyId !== live) problems.push(`${fx.type} without playback`);
      }
    }
    if (muted && live) problems.push('still speaking after mute');
  };

  for (const id of PEOPLE)
    send({ type: 'participant_joined', at: 0, participant: { id, name: id, isAgent: id === 'scout' } });
  for (let i = 0; i < 400; i++) {
    now += Math.floor(rnd() * 300);
    const speaker = pick(PEOPLE);
    const text = pick(PHRASES);
    const r = rnd();
    const replyId = [...replies.keys()].at(-1) ?? 'r0';
    if (r < 0.2) send({ type: 'speech_started', at: now, speaker });
    else if (r < 0.42) {
      send({ type: 'speech_ended', at: now, speaker });
      if (rnd() < 0.9) send({ type: 'transcript', at: now + 50, speaker, text, final: true });
    } else if (r < 0.5) send({ type: 'transcript', at: now, speaker, text, final: false });
    else if (r < 0.6) send({ type: 'reply_ready', at: now, replyId });
    else if (r < 0.63 && replies.get(replyId) === 'live') {
      replies.set(replyId, 'done');
      live = null;
      send({ type: 'reply_finished', at: now, replyId, spokenText: rnd() < 0.5 ? 'Which one?' : 'Done.' });
    } else if (r < 0.65 && replies.get(replyId) === 'preparing') {
      replies.set(replyId, 'done');
      send({ type: 'reply_failed', at: now, replyId, reason: 'error' });
    } else if (r < 0.68)
      send({ type: 'interjection', at: now, urgency: pick(['normal', 'high', 'critical'] as const), reason: 'x' });
    else if (r < 0.7)
      send({ type: 'command', at: now, command: pick(['mute', 'unmute', 'unmute', 'stop', 'speak_now'] as const) });
    else if (r < 0.71) send({ type: 'participant_left', at: now, speaker });
    else {
      for (let k = 0; k < 10; k++) {
        now += 20;
        send({ type: 'tick', at: now });
      }
    }
  }
  return problems;
}

describe('invariants', () => {
  it('hold across 2,000 random event storms', { timeout: 60_000 }, () => {
    const bad: string[] = [];
    for (let seed = 1; seed <= 2000; seed++) {
      const problems = storm(seed);
      if (problems.length > 0) bad.push(`seed ${seed}: ${[...new Set(problems)].join(', ')}`);
    }
    expect(bad).toEqual([]);
  });

  it('always settles: after silence, nothing is left hanging', () => {
    const floor = new FloorController(makeConfig());
    floor.dispatch({ type: 'speech_started', at: 0, speaker: 'a' });
    floor.dispatch({ type: 'speech_ended', at: 500, speaker: 'a' });
    const states: string[] = [];
    for (let t = 520; t < 10_000; t += 20) {
      for (const fx of floor.dispatch({ type: 'tick', at: t })) if (fx.type === 'floor_state') states.push(fx.state);
    }
    expect(states.at(-1)).toBe('idle');
    expect(contentWordCount('')).toBe(0);
  });
});
