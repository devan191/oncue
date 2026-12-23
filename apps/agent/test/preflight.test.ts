import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SileroModel } from '../src/audio/vad.ts';
import { hear, mistakes } from '../src/hearing.ts';
import { checkHearing, checkThinking, checkVoice, explain, to16k } from '../src/preflight.ts';
import { ScriptedModel, ScriptedTranscriber, ToneVoice } from './helpers.ts';

describe('preflight', () => {
  it('speaks, listens to itself and thinks, timing each', async () => {
    const voice = await checkVoice(new ToneVoice(40), 'v', 2);
    expect(voice.ms).toBeGreaterThan(30);
    const audio = to16k(voice.audio);
    expect(audio.length / 16_000).toBeCloseTo(voice.audio.length / 24_000, 2);
    const heard = await checkHearing(new ScriptedTranscriber([['Nova, when is the demo?']], 80), audio);
    expect(heard.text).toBe('Nova, when is the demo?');
    expect(heard.ms).toBeGreaterThan(70);
    expect(heard.ms).toBeLessThan(300);
    const llm = new ScriptedModel(() => 'It is on Friday at four. Priya is presenting.');
    expect((await checkThinking(llm)).text).toContain('Friday');
    expect(llm.calls[0]?.[0]?.content).toContain('The demo is on Friday at four.');
  });
  it('explains failures in plain words', () => {
    expect(explain({ status: 401 })).toContain('key was rejected');
    expect(explain({ status: 429 })).toContain('free limit');
    expect(explain({ code: 'ECONNREFUSED' })).toContain('Is it running?');
  });
});

describe('comparing transcribers', () => {
  it('counts the words that are wrong, whatever the punctuation', () => {
    expect(mistakes('Nova, when is the demo?', 'nova when is the demo')).toBe(0);
    expect(mistakes('Nova, when is the demo?', 'Over, when is demo now?')).toBe(3);
    expect(mistakes('Hello there', '')).toBe(2);
  });
  it('sends a recording through a real microphone path', async () => {
    const file = readFileSync(new URL('./fixtures/ask-nova.wav', import.meta.url));
    const audio = new Int16Array(file.buffer.slice(file.byteOffset + 44, file.byteOffset + (file.length & ~1)));
    const text = await hear(
      await SileroModel.load(),
      new ScriptedTranscriber([['Nova, when is the demo?']]),
      audio,
      [],
    );
    expect(text).toBe('Nova, when is the demo?');
  }, 20_000);
});
