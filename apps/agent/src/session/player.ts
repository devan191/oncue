import { msToSamples, OUTPUT_RATE, samplesToMs } from '../audio/pcm.ts';
import type { AudioSink } from '../transport/types.ts';

const FRAME = msToSamples(20, OUTPUT_RATE);

/** Audio plus the words it speaks, so we know what people heard if it is cut short. */
export class SpeechBuffer {
  private samples = new Int16Array(OUTPUT_RATE * 4);
  length = 0;
  ended = false;
  private readonly sentences: Array<{ text: string; start: number; end: number }> = [];
  private waiters: Array<() => void> = [];

  beginSentence(text: string): void {
    this.sentences.push({ text, start: this.length, end: this.length });
  }
  append(chunk: Int16Array): void {
    if (this.length + chunk.length > this.samples.length) {
      const bigger = new Int16Array(Math.max(this.samples.length * 2, this.length + chunk.length));
      bigger.set(this.samples.subarray(0, this.length));
      this.samples = bigger;
    }
    this.samples.set(chunk, this.length);
    this.length += chunk.length;
    const s = this.sentences[this.sentences.length - 1];
    if (s) s.end = this.length;
    this.wake();
  }
  finish(): void {
    this.ended = true;
    this.wake();
  }
  slice(from: number, to: number): Int16Array {
    return this.samples.slice(from, Math.min(to, this.length));
  }
  /** Resolves when there is audio past `position` or none will come. */
  async waitPast(position: number): Promise<void> {
    while (this.length <= position && !this.ended) await new Promise<void>((r) => this.waiters.push(r));
  }
  wake(): void {
    for (const w of this.waiters.splice(0)) w();
  }

  get text(): string {
    return this.sentences.map((s) => s.text).join(' ');
  }
  /** The words spoken up to `position`, rounded down to a whole word. */
  textUpTo(position: number): string {
    const parts: string[] = [];
    for (const s of this.sentences) {
      if (position >= s.end) {
        parts.push(s.text);
        continue;
      }
      const share = (position - s.start) / Math.max(1, s.end - s.start);
      if (share > 0)
        parts.push(
          s.text
            .split(' ')
            .slice(0, Math.floor(s.text.split(' ').length * share))
            .join(' '),
        );
      break;
    }
    return parts.filter(Boolean).join(' ');
  }
}

/** Plays one reply. Can be ducked, paused, resumed and stopped at any moment. */
export class Player {
  private position = 0;
  private gain = 1;
  private targetGain = 1;
  private paused = false;
  private stopped = false;
  private resume: (() => void) | null = null;

  constructor(
    private readonly buffer: SpeechBuffer,
    private readonly sink: AudioSink,
  ) {}

  /** Resolves true if it reached the end, false if it was stopped. */
  async play(): Promise<boolean> {
    for (;;) {
      if (this.paused && !this.stopped) await new Promise<void>((r) => (this.resume = r));
      if (this.stopped) return false;
      if (this.position >= this.buffer.length) {
        if (this.buffer.ended) {
          await this.sink.drained();
          // A pause can land while the last words are still in the queue.
          if (this.stopped) return false;
          if (this.paused || this.position < this.buffer.length) continue;
          return true;
        }
        await this.buffer.waitPast(this.position);
        continue;
      }
      const frame = this.buffer.slice(this.position, this.position + FRAME);
      this.position += frame.length;
      this.applyGain(frame);
      await this.sink.write(frame);
    }
  }

  setGain(gain: number): void {
    this.targetGain = gain;
  }

  pause(): void {
    if (this.paused || this.stopped) return;
    this.paused = true;
    this.rewind();
  }

  unpause(): void {
    if (!this.paused) return;
    this.paused = false;
    this.resume?.();
    this.resume = null;
  }

  /** Falls silent now. Returns the words people actually heard. */
  stop(): string {
    if (!this.stopped) {
      this.stopped = true;
      if (!this.paused) this.rewind();
      this.resume?.();
      this.buffer.wake();
    }
    return this.buffer.textUpTo(this.position);
  }

  get playedMs(): number {
    return samplesToMs(this.position, OUTPUT_RATE);
  }

  private rewind(): void {
    this.position = Math.max(0, this.position - this.sink.clear());
  }

  /** Ramps across the frame: a sudden volume change clicks. */
  private applyGain(frame: Int16Array): void {
    const from = this.gain;
    const to = this.targetGain;
    this.gain = to;
    if (from === 1 && to === 1) return;
    for (let i = 0; i < frame.length; i++) {
      frame[i] = Math.round((frame[i] as number) * (from + ((to - from) * i) / frame.length));
    }
  }
}
