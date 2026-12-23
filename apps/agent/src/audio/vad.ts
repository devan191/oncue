import { fileURLToPath } from 'node:url';
import * as ort from 'onnxruntime-node';
import { INPUT_RATE, samplesToMs } from './pcm.ts';

/** Scores one fixed-size window of audio. One scorer per speaker, because it remembers the past. */
export interface SpeechScorer {
  readonly windowSize: number;
  score(window: Int16Array): Promise<number>;
}

const WINDOW = 512;
const CONTEXT = 64;

/** Silero VAD. The network is loaded once and shared; each speaker only has 2 KB of state. */
export class SileroModel {
  private constructor(private readonly session: ort.InferenceSession) {}

  static async load(path = process.env.VAD_MODEL_PATH ?? defaultModelPath()): Promise<SileroModel> {
    return new SileroModel(
      await ort.InferenceSession.create(path, { intraOpNumThreads: 1, interOpNumThreads: 1, logSeverityLevel: 3 }),
    );
  }

  createScorer(): SpeechScorer {
    const { session } = this;
    const sr = new ort.Tensor('int64', BigInt64Array.from([BigInt(INPUT_RATE)]), []);
    let state = new ort.Tensor('float32', new Float32Array(2 * 128), [2, 1, 128]);
    // The model expects the last 64 samples of the previous window in front of each new one.
    const context = new Float32Array(CONTEXT);
    return {
      windowSize: WINDOW,
      async score(window) {
        const input = new Float32Array(CONTEXT + WINDOW);
        input.set(context);
        for (let i = 0; i < WINDOW; i++) input[CONTEXT + i] = (window[i] as number) / 32768;
        context.set(input.subarray(WINDOW));
        const out = await session.run({ input: new ort.Tensor('float32', input, [1, CONTEXT + WINDOW]), state, sr });
        state = out.stateN as typeof state;
        return (out.output as ort.Tensor).data[0] as number;
      },
    };
  }
}

// Works from both src/audio (development) and dist (production).
function defaultModelPath(): string {
  const up = import.meta.url.includes('/dist/') ? '../models/' : '../../models/';
  return fileURLToPath(new URL(`${up}silero_vad_16k.onnx`, import.meta.url));
}

export interface VadOptions {
  startThreshold: number;
  /** Lower than the start threshold, so quiet syllables do not end speech. */
  endThreshold: number;
  minSpeechMs: number;
  hangoverMs: number;
}
export const DEFAULT_VAD: VadOptions = { startThreshold: 0.5, endThreshold: 0.35, minSpeechMs: 60, hangoverMs: 200 };

export type VadEvent = { type: 'start' } | { type: 'end' /** How long ago the voice stopped. */; silenceMs: number };

/** Turns window scores into clean start and end events. */
export class VoiceActivityDetector {
  private buffer = new Int16Array(0);
  private voicedMs = 0;
  private silentMs = 0;
  speaking = false;

  constructor(
    private readonly scorer: SpeechScorer,
    private readonly options: VadOptions = DEFAULT_VAD,
  ) {}

  async push(samples: Int16Array): Promise<VadEvent[]> {
    const joined = new Int16Array(this.buffer.length + samples.length);
    joined.set(this.buffer);
    joined.set(samples, this.buffer.length);
    const { windowSize } = this.scorer;
    const stepMs = samplesToMs(windowSize, INPUT_RATE);
    const events: VadEvent[] = [];
    let offset = 0;
    for (; offset + windowSize <= joined.length; offset += windowSize) {
      const p = await this.scorer.score(joined.subarray(offset, offset + windowSize));
      const event = this.step(p, stepMs);
      if (event) events.push(event);
    }
    this.buffer = joined.slice(offset);
    return events;
  }

  private step(p: number, stepMs: number): VadEvent | null {
    const o = this.options;
    if (!this.speaking) {
      this.voicedMs = p >= o.startThreshold ? this.voicedMs + stepMs : 0;
      if (this.voicedMs < o.minSpeechMs) return null;
      this.speaking = true;
      this.silentMs = 0;
      return { type: 'start' };
    }
    this.silentMs = p < o.endThreshold ? this.silentMs + stepMs : 0;
    if (this.silentMs < o.hangoverMs) return null;
    return this.end();
  }

  /** Ends speech by force, e.g. when the microphone is muted mid-word and audio just stops. */
  end(): VadEvent | null {
    if (!this.speaking) return null;
    const silenceMs = this.silentMs;
    this.speaking = false;
    this.voicedMs = 0;
    this.silentMs = 0;
    return { type: 'end', silenceMs };
  }
}
