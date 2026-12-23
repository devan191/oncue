import { describe, expect, it, vi } from 'vitest';
import { concat, OUTPUT_RATE } from '../src/audio/pcm.ts';
import { clarity, closeGaps, normalise, PauseLimit, to16k, toFloat, trim } from '../src/voice/dsp.ts';
import { type Clip, fitVoice, VoiceProblem } from '../src/voice/fitting.ts';
import { VoiceListener } from '../src/voice/listener.ts';
import { canStart, OwnVoice } from '../src/voice/own-voice.ts';
import { similarity } from '../src/voice/speaker.ts';
import { VoiceStudio, voiceInstalled } from '../src/voice/studio.ts';
import { prepare, Tokenizer } from '../src/voice/tokenizer.ts';
import { humming, PitchEngine, sleep, ToneVoice } from './helpers.ts';

const quiet = (seconds: number) => new Int16Array(Math.round(seconds * OUTPUT_RATE));
const level = (x: Float32Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);

describe('sound', () => {
  it('goes from 24 to 16 kHz without folding high sounds back as low ones', () => {
    const tone = (hz: number) =>
      Float32Array.from({ length: 24_000 }, (_, i) => Math.sin((2 * Math.PI * hz * i) / 24_000));
    expect(to16k(tone(1000))).toHaveLength(16_000);
    expect(level(to16k(tone(1000)))).toBeCloseTo(Math.SQRT1_2, 1);
    expect(level(to16k(tone(10_000)))).toBeLessThan(0.02);
  });
  it('knows a clear recording from a noisy, quiet or distorted one', () => {
    const clear = toFloat(humming(150, 3));
    expect(clarity(clear, OUTPUT_RATE).score).toBeGreaterThan(0.8);
    const noisy = clear.map((v, i) => v + 0.12 * Math.sin(i * i));
    expect(clarity(noisy, OUTPUT_RATE).score).toBeLessThan(0.1);
    expect(
      clarity(
        clear.map((v) => v * 0.01),
        OUTPUT_RATE,
      ).score,
    ).toBe(0);
    expect(
      clarity(
        clear.map((v) => Math.max(-1, Math.min(1, v * 9))),
        OUTPUT_RATE,
      ).score,
    ).toBeLessThan(0.1);
  });
  it('cuts silence and evens out loudness', () => {
    const cut = trim(toFloat(concat([quiet(1), humming(150, 2), quiet(1)])), OUTPUT_RATE);
    expect(cut.length / OUTPUT_RATE).toBeGreaterThan(1.9);
    expect(cut.length / OUTPUT_RATE).toBeLessThan(2.3);
    const loud = level(normalise(cut, OUTPUT_RATE));
    expect(
      level(
        normalise(
          cut.map((v) => v / 5),
          OUTPUT_RATE,
        ),
      ),
    ).toBeCloseTo(loud, 2);
  });
});

describe('pauses', () => {
  const seconds = (x: { length: number }) => x.length / OUTPUT_RATE;
  // Without gaps of its own, unlike `humming`.
  const tone = (s: number) =>
    Int16Array.from({ length: s * OUTPUT_RATE }, (_, i) => 6000 * Math.sin((2 * Math.PI * 150 * i) / OUTPUT_RATE));

  it('are taken out of a voice sample, so the copy does not learn them', () => {
    const sample = toFloat(concat([tone(2), quiet(0.72), tone(1), quiet(0.08), tone(1)]));
    expect(seconds(closeGaps(sample, OUTPUT_RATE))).toBeCloseTo(4.18, 1);
    // Nothing that is spoken gets lost, and a recording without gaps stays what it was.
    expect(closeGaps(toFloat(tone(3)), OUTPUT_RATE)).toEqual(toFloat(tone(3)));
  });
  it('stay short in what is said, also across two pieces of sound', () => {
    const limit = new PauseLimit(OUTPUT_RATE);
    const said = [concat([tone(0.5), quiet(0.5)]), concat([quiet(0.7), tone(0.5)])].map((x) => limit.push(toFloat(x)));
    expect(seconds({ length: said.reduce((n, x) => n + x.length, 0) })).toBeCloseTo(1.24, 1);
    // An ordinary pause at a comma is left alone.
    const comma = toFloat(concat([tone(0.5), quiet(0.2), tone(0.5)]));
    expect(new PauseLimit(OUTPUT_RATE).push(comma)).toEqual(comma);
  });
});

describe('text for the voice', () => {
  it('finds the split with the best total score, and spells out what it does not know', () => {
    const pieces: Record<string, number> = { '▁': -4, '▁he': -3, llo: -3, '▁hello': -5, h: -9, e: -9, l: -9, o: -9 };
    const vocabulary = Object.fromEntries(Object.keys(pieces).map((k, i) => [k, i + 300]));
    for (let b = 0; b < 256; b++) vocabulary[`<0x${b.toString(16).toUpperCase().padStart(2, '0')}>`] = b;
    const t = new Tokenizer(vocabulary, pieces);
    expect(t.encode('hello')).toEqual([303]);
    expect(t.encode('hello ñ')).toEqual([303, 300, 0xc3, 0xb1]);
  });
  it('makes a sentence of it', () => {
    expect(prepare('  that’s fine — I think ')).toBe("That's fine, I think.");
    expect(prepare('Really?')).toBe('Really?');
    expect(prepare(' ')).toBe('');
  });
});

describe('OwnVoice', () => {
  const setup = async (over: { delayMs?: number; broken?: boolean; firstSoundMs?: number } = {}) => {
    const engine = new PitchEngine();
    engine.delayMs = over.delayMs ?? 5;
    engine.broken = over.broken ?? false;
    const fallback = new ToneVoice(20);
    const onGiveUp = vi.fn();
    const own = new OwnVoice({
      engine,
      key: 'k',
      reference: humming(180, 3),
      fallback,
      onGiveUp,
      firstSoundMs: over.firstSoundMs ?? 200,
    });
    const say = async (text: string, signal = new AbortController().signal) => {
      let n = 0;
      for await (const c of own.synthesize(text, { voice: 'v', signal })) n += c.length;
      return n;
    };
    return { engine, fallback, own, onGiveUp, say };
  };

  it('speaks with the copy', async () => {
    const { engine, fallback, own, say } = await setup();
    expect(await say('Hello there.')).toBe(Math.round(1.2 * OUTPUT_RATE));
    expect(engine.said).toEqual(['Hello there.']);
    expect(fallback.spoken).toEqual([]);
    own.close();
    expect(engine.known.size).toBe(0);
  });
  it('says it with the ordinary voice if the copy is too slow, and stops trying after the second time', async () => {
    const { engine, fallback, own, onGiveUp, say } = await setup({ delayMs: 400, firstSoundMs: 60 });
    await say('One.');
    expect(own.working).toBe(true);
    await say('Two.');
    await say('Three.');
    expect(fallback.spoken).toEqual(['One.', 'Two.', 'Three.']);
    expect(engine.said).toEqual(['One.', 'Two.']);
    expect(onGiveUp).toHaveBeenCalledTimes(1);
    expect(own.working).toBe(false);
  });
  it('never leaves a call without a voice when the copy cannot be made', async () => {
    const { fallback, onGiveUp, say } = await setup({ broken: true });
    expect(await say('Hello.')).toBeGreaterThan(0);
    expect(fallback.spoken).toEqual(['Hello.']);
    expect(onGiveUp).toHaveBeenCalledWith('broken');
  });
  it('starts a sentence only when it will not run dry', () => {
    const sentence = 'x'.repeat(50); // about 3 seconds
    expect(canStart(sentence, 240, 100)).toBe(false);
    // Twice as fast as speech: a short head start is enough.
    expect(canStart(sentence, 480, 240)).toBe(true);
    // Slower than speech: most of it has to be there first.
    expect(canStart(sentence, 480, 600)).toBe(false);
    expect(canStart(sentence, 1200, 1500)).toBe(false);
    expect(canStart(sentence, 1680, 2100)).toBe(true);
  });
  it('plays without a gap even when the copy is made more slowly than it is spoken', async () => {
    const { engine, fallback, own, onGiveUp } = await setup({ firstSoundMs: 1000 });
    // 1.5 seconds of speech in pieces of 150 ms, each of which takes about 185 ms to make.
    engine.speak = async function* (_key: string, _text: string, o: { onStart?: () => void } = {}) {
      o.onStart?.();
      for (let i = 0; i < 10; i++) {
        await sleep(185);
        yield humming(180, 0.15);
      }
    };
    let playedUntil = 0;
    let gaps = 0;
    for await (const c of own.synthesize('x'.repeat(25), { voice: 'v', signal: new AbortController().signal })) {
      const now = performance.now();
      if (playedUntil > 0 && now > playedUntil) gaps++;
      playedUntil = Math.max(playedUntil, now) + (c.length / OUTPUT_RATE) * 1000;
    }
    expect(gaps).toBe(0);
    expect(fallback.spoken).toEqual([]);
    expect(onGiveUp).not.toHaveBeenCalled();
  });
  it('has the introduction ready before it is needed, and makes it only once', async () => {
    const { engine, own, say } = await setup();
    own.prepare('Hi, this is Nova.');
    await sleep(60);
    expect(engine.said).toEqual(['Hi, this is Nova.']);
    expect(await say('Hi, this is Nova.')).toBe(Math.round(1.2 * OUTPUT_RATE));
    expect(engine.said).toEqual(['Hi, this is Nova.']);
    await say('And something else.');
    expect(engine.said).toHaveLength(2);
  });
  it('stops at once when somebody interrupts', async () => {
    const { fallback, onGiveUp, say } = await setup({ delayMs: 100 });
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 20);
    expect(await say('Hello.', stop.signal)).toBe(0);
    expect(fallback.spoken).toEqual([]);
    expect(onGiveUp).not.toHaveBeenCalled();
  });
});

describe('VoiceListener', () => {
  const feed = (l: VoiceListener, from: number, audio: Int16Array) => {
    for (let i = 0; i * 480 < audio.length; i++) l.hear(audio.slice(i * 480, (i + 1) * 480), from + i * 20);
  };
  const talk = (l: VoiceListener, from: number, seconds: number, o: { alone?: boolean; disturbed?: boolean } = {}) => {
    feed(l, from, humming(150, seconds));
    l.started(from + 80, o.alone ?? true);
    if (o.disturbed) l.disturbed();
    l.ended(from + seconds * 1000);
  };
  it('keeps clear stretches in which nobody else made a sound', () => {
    const l = new VoiceListener();
    talk(l, 0, 3);
    talk(l, 10_000, 3, { alone: false });
    talk(l, 20_000, 3, { disturbed: true });
    talk(l, 30_000, 1);
    const kept = l.take();
    expect(kept).toHaveLength(1);
    expect(kept[0]?.seconds).toBeCloseTo(3, 0);
    expect(l.take()).toEqual([]);
  });
  it('keeps only the best few of a long meeting', () => {
    const l = new VoiceListener();
    for (let i = 0; i < 20; i++) talk(l, i * 20_000, 2 + (i % 5));
    const kept = l.take();
    expect(kept).toHaveLength(6);
    expect(Math.min(...kept.map((m) => m.seconds))).toBeGreaterThan(4);
  });
});

describe('working out the best copy', () => {
  const clip = (id: string, pitch: number, recorded = true, seconds = 3): Clip => ({
    id,
    recorded,
    audio: humming(pitch, seconds),
  });
  const go = (clips: Clip[], current: Int16Array | null = null) =>
    fitVoice(new PitchEngine(), clips, { current, introduction: 'Hi.' });

  it('makes one that sounds like the person', async () => {
    const f = await go([clip('a', 150), clip('b', 152), clip('c', 148)]);
    expect(f.match).toBeGreaterThan(0.95);
    expect(f.sample.length).toBeGreaterThan(OUTPUT_RATE);
    expect(f.reference.length / OUTPUT_RATE).toBeLessThanOrEqual(20);
  });
  it('leaves out anybody else who got into a recording from a meeting', async () => {
    const f = await go([clip('a', 150), clip('b', 151), clip('other', 320, false, 9)]);
    expect(f.seconds).toBeLessThan(7);
    expect(similarity(f.print, await new PitchEngine().embed(humming(150, 2)))).toBeGreaterThan(0.99);
  });
  it('keeps the present copy unless a new one is clearly better', async () => {
    const current = humming(150, 5);
    expect((await go([clip('a', 150), clip('b', 150)], current)).reference).toBe(current);
    const poor = humming(230, 5);
    expect((await go([clip('a', 150), clip('b', 150)], poor)).reference).not.toBe(poor);
  });
  it('says what to do when the recordings cannot be used', async () => {
    await expect(go([clip('a', 150), clip('b', 330)])).rejects.toThrow('one person');
    await expect(go([{ id: 'a', recorded: true, audio: quiet(3) }])).rejects.toBeInstanceOf(VoiceProblem);
  });
});

/** With the real models, if they are here: pnpm voice:setup */
describe.skipIf(!voiceInstalled())('the voice models', () => {
  it('speak faster than real time, and stop when told to', { timeout: 60_000 }, async () => {
    const studio = new VoiceStudio();
    try {
      await studio.listen('k', humming(140, 4));
      let samples = 0;
      const started = performance.now();
      for await (const c of studio.speak('k', 'Thanks, I will look at it tonight and tell you tomorrow.'))
        samples += c.length;
      expect(samples / OUTPUT_RATE).toBeGreaterThan(1);
      expect((performance.now() - started) / 1000).toBeLessThan((samples / OUTPUT_RATE) * 1.5);

      const stop = new AbortController();
      let chunks = 0;
      for await (const _ of studio.speak('k', 'This sentence is never finished, because somebody speaks up.', {
        signal: stop.signal,
      })) {
        if (++chunks === 2) stop.abort();
      }
      expect(chunks).toBe(2);
      await expect(studio.speak('unknown', 'Hello.')[Symbol.asyncIterator]().next()).rejects.toThrow(
        'not been learned',
      );
    } finally {
      studio.close();
      await sleep(50);
    }
  });
});
