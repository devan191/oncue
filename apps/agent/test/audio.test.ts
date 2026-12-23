import { beforeAll, describe, expect, it } from 'vitest';
import { concat, INPUT_RATE, msToSamples, PcmDecoder, PreRoll, samplesToMs, wav } from '../src/audio/pcm.ts';
import { SileroModel, VoiceActivityDetector } from '../src/audio/vad.ts';
import { clip, noise, silence } from './helpers.ts';

describe('pcm', () => {
  it('survives samples split across network chunks', () => {
    const samples = Int16Array.from([1, -2, 300, -32768, 32767]);
    const bytes = new Uint8Array(samples.buffer);
    const d = new PcmDecoder();
    expect([
      ...concat([bytes.slice(0, 3), bytes.slice(3, 4), bytes.slice(4, 9), bytes.slice(9)].map((b) => d.decode(b))),
    ]).toEqual([...samples]);
  });
  it('keeps only the most recent audio', () => {
    const p = new PreRoll(100);
    for (let i = 0; i < 10; i++) p.push(new Int16Array(40).fill(i));
    const out = p.drain();
    expect(out.length).toBeGreaterThanOrEqual(100);
    expect(out.length).toBeLessThan(160);
    expect(out.at(-1)).toBe(9);
    expect(p.drain()).toHaveLength(0);
  });
  it('writes a valid WAV header', () => {
    const w = wav(new Int16Array(1600), INPUT_RATE);
    expect(Buffer.from(w).toString('latin1', 0, 4)).toBe('RIFF');
    expect(new DataView(w.buffer).getUint32(24, true)).toBe(16_000);
    expect(w.length).toBe(44 + 3200);
  });
});

describe('voice detection with the real Silero model', () => {
  let model: SileroModel;
  beforeAll(async () => {
    model = await SileroModel.load();
  });
  async function detect(audio: Int16Array) {
    const vad = new VoiceActivityDetector(model.createScorer());
    const events: Array<{ type: string; ms: number }> = [];
    const step = msToSamples(20, INPUT_RATE);
    for (let i = 0; i < audio.length; i += step) {
      for (const e of await vad.push(audio.slice(i, i + step)))
        events.push({ type: e.type, ms: samplesToMs(i, INPUT_RATE) });
    }
    return events;
  }

  it('finds where speech starts and ends', async () => {
    const speech = clip('small-talk');
    const length = samplesToMs(speech.length, INPUT_RATE);
    const events = await detect(concat([silence(1000), speech, silence(1000)]));
    expect(events[0]?.type).toBe('start');
    expect(events[0]?.ms).toBeGreaterThan(950);
    expect(events[0]?.ms).toBeLessThan(1300);
    expect(events.at(-1)?.type).toBe('end');
    expect(events.at(-1)?.ms).toBeGreaterThan(1000 + length * 0.7);
    expect(events.at(-1)?.ms).toBeLessThan(1000 + length + 350);
  });
  it('ignores silence and background hiss', async () => {
    expect(await detect(concat([silence(1500), noise(3000)]))).toEqual([]);
  });
  it('keeps each speaker’s state separate', async () => {
    const speech = concat([silence(500), clip('ask-nova'), silence(600)]);
    const alone = await detect(speech);
    const together = await Promise.all([detect(speech), detect(noise(2500)), detect(speech)]);
    expect(together[0]).toEqual(alone);
    expect(together[1]).toEqual([]);
    expect(together[2]).toEqual(alone);
  });
  it('is fast enough for a full room', async () => {
    const scorer = model.createScorer();
    const window = clip('small-talk').slice(4000, 4512);
    const start = performance.now();
    for (let i = 0; i < 300; i++) await scorer.score(window);
    // A window lasts 32 ms, so under 3 ms leaves room for ten speakers on one core.
    expect((performance.now() - start) / 300).toBeLessThan(3);
  });
});
