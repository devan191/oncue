import { clarity, normalise, toFloat, toInt16, trim } from './dsp.ts';
import { LONGEST_REFERENCE, VOICE_RATE } from './pocket.ts';
import { average, similarity } from './speaker.ts';
import type { VoiceEngine } from './studio.ts';

export interface Clip {
  id: string;
  recorded: boolean;
  audio: Int16Array;
}
export interface Fitted {
  reference: Int16Array;
  print: Float32Array;
  sample: Int16Array;
  match: number;
  seconds: number;
}

/** A reason the person can do something about. */
export class VoiceProblem extends Error {}

/** Measured with this model on eight sentences each from five people: the same person 0.77 to 0.93, others up to 0.55. */
export const SAME_PERSON = 0.55;
const TRY_OUT = [
  "Thanks, that makes sense. I'll check the numbers tonight and send everybody a short summary.",
  "Hmm, I'm not sure about that one. Could you tell me a bit more about what went wrong?",
];
const GAP = new Float32Array(VOICE_RATE * 0.25);

interface Heard extends Clip {
  sound: Float32Array;
  print: Float32Array;
  worth: number;
}

/**
 * Works out the best copy from everything there is. The model needs one recording of up to 14 seconds, and
 * which 14 seconds makes a real difference. So this builds several, lets each one speak, measures how much
 * the result sounds like the person, and keeps the winner. The present copy takes part too, so more
 * recordings can make it better but never worse.
 */
export async function fitVoice(
  engine: VoiceEngine,
  clips: Clip[],
  o: { current: Int16Array | null; introduction: string; pause?: () => Promise<void> },
): Promise<Fitted> {
  const pause = o.pause ?? (async () => {});
  const heard: Heard[] = [];
  for (const clip of clips) {
    await pause();
    const sound = normalise(trim(toFloat(clip.audio), VOICE_RATE), VOICE_RATE);
    if (sound.length < VOICE_RATE) continue;
    const how = clarity(sound, VOICE_RATE);
    heard.push({ ...clip, sound, print: await engine.embed(toInt16(sound)), worth: how.score });
  }
  const recorded = heard.filter((c) => c.recorded);
  if (recorded.length === 0)
    throw new VoiceProblem('The recordings are empty. Check your microphone and record again.');
  if (recorded.every((c) => c.worth < 0.15)) {
    throw new VoiceProblem('There is too much noise in the recordings. Try a quieter room, closer to the microphone.');
  }
  // Everything is held against what the person recorded themselves. Meetings only add to it.
  const anchor = average(recorded.map((c) => c.print));
  const others = (c: Heard) => average(recorded.filter((x) => x !== c).map((x) => x.print));
  if (recorded.length > 1 && recorded.some((c) => similarity(c.print, others(c)) < 0.5)) {
    throw new VoiceProblem('The recordings do not sound like one person. Record the lines again, on your own.');
  }
  const theirs = heard.filter((c) => c.recorded || similarity(c.print, anchor) >= SAME_PERSON);
  const print = average(theirs.map((c) => c.print));
  const natural = mean(theirs.map((c) => similarity(c.print, print)));

  let best: { reference: Int16Array; key: string; score: number } | null = null;
  const options = candidates(theirs, print);
  if (o.current) options.unshift(o.current);
  try {
    for (const [i, reference] of options.entries()) {
      const key = `fitting-${i}`;
      await pause();
      await engine.listen(key, reference);
      const scores: number[] = [];
      for (const text of TRY_OUT) {
        await pause();
        const said = await say(engine, key, text);
        scores.push(said.length > VOICE_RATE ? similarity(await engine.embed(said), print) : 0);
      }
      const score = mean(scores);
      // A new one has to be clearly better: the same recording never sounds exactly the same twice.
      if (!best || score > best.score + (i === 1 && o.current ? 0.01 : 0)) {
        if (best) engine.forget(best.key);
        best = { reference, key, score };
      } else engine.forget(key);
    }
    if (!best || best.score < 0.2) {
      throw new VoiceProblem('The copy does not sound like you yet. Record the lines again, a little slower.');
    }
    return {
      reference: best.reference,
      print,
      sample: await say(engine, best.key, o.introduction),
      match: Math.max(0, Math.min(1, best.score / natural)),
      seconds: theirs.reduce((s, c) => s + c.sound.length / VOICE_RATE, 0),
    };
  } finally {
    if (best) engine.forget(best.key);
  }
}

/** Different ways to fill them. */
function candidates(clips: Heard[], print: Float32Array): Int16Array[] {
  const near = (c: Heard) => similarity(c.print, print);
  const orders = [
    clips.filter((c) => c.recorded),
    [...clips].sort((a, b) => near(b) * b.worth - near(a) * a.worth),
    // The way somebody really talks in a meeting, not the way they read aloud.
    [...clips].sort((a, b) => Number(a.recorded) - Number(b.recorded) || b.worth * near(b) - a.worth * near(a)),
  ];
  const seen = new Set<string>();
  const out: Int16Array[] = [];
  for (const order of orders) {
    const parts: Float32Array[] = [];
    const ids: string[] = [];
    let length = 0;
    for (const c of order) {
      if (length >= LONGEST_REFERENCE) break;
      parts.push(c.sound, GAP);
      ids.push(c.id);
      length += c.sound.length + GAP.length;
    }
    const id = ids.join();
    if (length < VOICE_RATE * 3 || seen.has(id)) continue;
    seen.add(id);
    const joined = new Float32Array(length);
    let at = 0;
    for (const p of parts) {
      joined.set(p, at);
      at += p.length;
    }
    out.push(toInt16(joined.subarray(0, LONGEST_REFERENCE)));
  }
  if (out.length === 0) throw new VoiceProblem('There is not enough to go on. Read a few more lines.');
  return out;
}

async function say(engine: VoiceEngine, key: string, text: string): Promise<Int16Array> {
  const parts: Int16Array[] = [];
  let length = 0;
  for await (const c of engine.speak(key, text)) {
    parts.push(c);
    length += c.length;
  }
  const out = new Int16Array(length);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
