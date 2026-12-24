import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AgentMessage, AgentSettings, decodeMessage } from '@interject/contracts';
import { INPUT_RATE, msToSamples, OUTPUT_RATE } from '../src/audio/pcm.ts';
import type { SpeechScorer } from '../src/audio/vad.ts';
import type {
  ChatMessage,
  GenerateOptions,
  LanguageModel,
  SearchResult,
  Transcriber,
  TranscriptEvent,
  Voice,
  WebSearch,
} from '../src/providers/types.ts';
import type { SessionLogger, SessionMetrics } from '../src/session/session.ts';
import type { MemoryTransport } from '../src/transport/memory.ts';
import type { VoiceEngine } from '../src/voice/studio.ts';

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function until(check: () => unknown, what: string, timeoutMs = 8000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!(await check())) {
    if (performance.now() > deadline) throw new Error(`Timed out waiting for: ${what}`);
    await sleep(10);
  }
}

/** Speech from the eSpeak NG synthesiser, 16 kHz mono. */
export function clip(name: 'ask-nova' | 'interrupt' | 'small-talk' | 'mm-hmm'): Int16Array {
  const file = readFileSync(fileURLToPath(new URL(`./fixtures/${name}.wav`, import.meta.url)));
  const data = file.indexOf('data') + 8;
  return new Int16Array(
    file.buffer.slice(file.byteOffset + data, file.byteOffset + file.length - ((file.length - data) % 2)),
  );
}
export const silence = (ms: number) => new Int16Array(msToSamples(ms, INPUT_RATE));
export function noise(ms: number, level = 0.02): Int16Array {
  let seed = 1;
  return silence(ms).map(() => {
    seed = (seed * 16807) % 2147483647;
    return Math.round((seed / 2147483647 - 0.5) * 65535 * level);
  });
}

/** Feeds audio in 20 ms frames in real time, like a microphone. */
export async function speakInto(push: (frame: Int16Array) => unknown, audio: Int16Array): Promise<void> {
  const frame = msToSamples(20, INPUT_RATE);
  const start = performance.now();
  for (let i = 0; i * frame < audio.length; i++) {
    await push(audio.slice(i * frame, (i + 1) * frame));
    const wait = start + (i + 1) * 20 - performance.now();
    if (wait > 0) await sleep(wait);
  }
}

/** Calls any loud window speech. Fast and exact, for tests that are not about the VAD. */
export const loudnessScorer = (): SpeechScorer => ({
  windowSize: 512,
  score: async (w) => (w.some((s) => Math.abs(s) > 1000) ? 1 : 0),
});

/** Returns scripted text for each utterance, in the order the microphones were opened. */
export class ScriptedTranscriber implements Transcriber {
  readonly name = 'scripted';
  readonly keyterms: string[][] = [];
  readonly samples: number[] = [];
  private opened = 0;
  constructor(
    private readonly scripts: string[][],
    private readonly lagMs = 60,
  ) {}
  open(o: Parameters<Transcriber['open']>[0]) {
    const index = this.opened++;
    const script = [...(this.scripts[index] ?? [])];
    this.keyterms.push(o.keyterms);
    this.samples[index] = 0;
    let heard = 0;
    let partial = 0;
    let closed = false;
    const emit = (e: TranscriptEvent) => setTimeout(() => !closed && o.onTranscript(e), this.lagMs);
    return {
      write: (s: Int16Array) => {
        this.samples[index] = (this.samples[index] ?? 0) + s.length;
        heard += s.length;
        const words = (script[0] ?? '').split(' ');
        const n = Math.min(words.length - 1, Math.floor(heard / msToSamples(330, INPUT_RATE)));
        if (n > partial) {
          partial = n;
          emit({ text: words.slice(0, n).join(' '), final: false, flushed: false });
        }
      },
      finalize: () => {
        heard = 0;
        partial = 0;
        emit({ text: script.shift() ?? '', final: true, flushed: true });
      },
      close: () => {
        closed = true;
      },
    };
  }
}

/** Instead of an answer: the model wants to look something up. */
export class LookUp {
  constructor(
    readonly query: string,
    readonly say = 'Let me look that up.',
  ) {}
}

export class ScriptedModel implements LanguageModel {
  readonly calls: ChatMessage[][] = [];
  /** Which tools came with each request. */
  readonly tools: string[][] = [];
  available = 1;
  constructor(private readonly answer: (messages: ChatMessage[], call: number) => string | Error | LookUp) {}
  headroom = () => this.available;
  async *stream(messages: ChatMessage[], o: GenerateOptions = {}) {
    this.calls.push(messages);
    this.tools.push((o.tools ?? []).map((t) => t.name));
    const answer = this.answer(messages, this.calls.length);
    await sleep(30);
    if (answer instanceof Error) throw answer;
    if (answer instanceof LookUp) {
      if (!o.tools) throw new Error('asked for a tool it was not given');
      o.onToolCall?.({ name: 'web_search', arguments: JSON.stringify(answer) });
      return;
    }
    for (const piece of answer.match(/.{1,6}/gs) ?? []) {
      o.signal?.throwIfAborted();
      yield piece;
      await sleep(1);
    }
  }
}

export class ScriptedSearch implements WebSearch {
  readonly name = 'scripted';
  readonly queries: string[] = [];
  constructor(private readonly answer: (query: string) => SearchResult[] | Error) {}
  async search(query: string, signal?: AbortSignal) {
    this.queries.push(query);
    await sleep(60);
    signal?.throwIfAborted();
    const found = this.answer(query);
    if (found instanceof Error) throw found;
    return found;
  }
}

/** A steady tone, 250 ms per word, so played length maps onto words. */
export class ToneVoice implements Voice {
  readonly name = 'tone';
  readonly spoken: string[] = [];
  constructor(private readonly msPerWord = 250) {}
  async *synthesize(text: string, { signal }: { signal: AbortSignal }) {
    this.spoken.push(text);
    await sleep(40);
    for (const _ of text.split(' ')) {
      signal.throwIfAborted();
      const n = msToSamples(this.msPerWord, OUTPUT_RATE);
      yield Int16Array.from({ length: n }, (_x, i) =>
        Math.round(8000 * Math.sin((i / OUTPUT_RATE) * 2 * Math.PI * 440)),
      );
    }
  }
}

export const quietLog: SessionLogger = { info() {}, warn() {}, error() {} };
export const noMetrics: SessionMetrics = {
  reply() {},
  bargeIn() {},
  decision() {},
  transcribed() {},
  providerError() {},
  searched() {},
};
export const settings = (over: Record<string, unknown> = {}) => AgentSettings.parse(over);

export const messages = (t: MemoryTransport) =>
  t.sent.map((d) => decodeMessage(AgentMessage, d)).filter((m): m is AgentMessage => m !== null);
export const messagesOf = <T extends AgentMessage['t']>(t: MemoryTransport, kind: T) =>
  messages(t).filter((m): m is Extract<AgentMessage, { t: T }> => m.t === kind);

/** Something like speech at 24 kHz: syllables at one pitch, with a quiet room behind them. */
export function humming(pitch: number, seconds: number): Int16Array {
  const samples = new Int16Array(Math.round(seconds * OUTPUT_RATE));
  let seed = pitch;
  return samples.map((_, i) => {
    seed = (seed * 16807) % 2147483647;
    const t = i / OUTPUT_RATE;
    const syllable = t % 0.3 < 0.24 ? 1 : 0;
    return Math.round(9000 * syllable * Math.sin(2 * Math.PI * pitch * t) + (seed / 2147483647 - 0.5) * 20);
  });
}

/** Copies voices the easy way: a voice is its pitch. */
export class PitchEngine implements VoiceEngine {
  readonly known = new Map<string, number>();
  readonly said: string[] = [];
  delayMs = 5;
  broken = false;

  /** How many hertz apart two voices are when they count as quite different. */
  constructor(private readonly apart = 100) {}

  private pitch(audio: Int16Array): number {
    let crossings = 0;
    let loud = 0;
    let last = 0;
    for (const s of audio) {
      if (Math.abs(s) < 300) continue;
      loud++;
      if (last !== 0 && Math.sign(s) !== last) crossings++;
      last = Math.sign(s);
    }
    return loud === 0 ? 0 : crossings / 2 / (loud / OUTPUT_RATE);
  }
  async listen(key: string, recording: Int16Array): Promise<void> {
    if (this.broken) throw new Error('broken');
    this.known.set(key, this.pitch(recording));
  }
  async embed(recording: Int16Array): Promise<Float32Array> {
    const angle = this.pitch(recording) / this.apart;
    return Float32Array.of(Math.cos(angle), Math.sin(angle));
  }
  async *speak(key: string, text: string, o: { signal?: AbortSignal; onStart?: () => void } = {}) {
    o.onStart?.();
    this.said.push(text);
    await sleep(this.delayMs);
    if (this.broken) throw new Error('broken');
    if (o.signal?.aborted) return;
    yield humming(this.known.get(key) ?? 0, 1.2);
  }
  forget(key: string): void {
    this.known.delete(key);
  }
}
