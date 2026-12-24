import { OUTPUT_RATE } from '../audio/pcm.ts';
import type { Voice } from '../providers/types.ts';
import type { VoiceSpeaker } from './studio.ts';

export interface OwnVoiceOptions {
  engine: VoiceSpeaker;
  key: string;
  /** The copy's recording, 24 kHz. */
  reference: Int16Array;
  /** What is said in it, for an engine that needs to know. */
  words?: string;
  /** Speaks whenever the copy cannot. */
  fallback: Voice;
  /** Called once, when the copy is not used any more in this call. */
  onGiveUp: (reason: string) => void;
  /** After every sentence: how much faster than real time it was made, and how long it was held back. */
  onSpoken?: (how: { pace: number; heldMs: number }) => void;
  firstSoundMs?: number;
}

/** Trouble this often in a row means this computer cannot do it. */
const PATIENCE = 2;
/** Roughly how long a letter takes to say. Only used to guess how much of a sentence is still to come. */
const MS_PER_LETTER = 60;
/** Sound in hand before a sentence starts, however fast it is being made. */
const HEAD_START_MS = 450;
/** The computer may get busier in the middle of a sentence. */
const CAUTION = 1.5;
/** Nobody waits longer than this for a sentence to start. */
const LONGEST_HOLD_MS = 4000;
/** Making a sentence may take this much longer than saying it. The wait then falls between sentences. */
const SLOWEST = 1.4;

/**
 * Can a sentence start now without running dry before its end? Running dry stops the sound in the middle of
 * a wave, which is heard as a cut and a click, many times over. A short wait before the sentence is not.
 */
export function canStart(text: string, madeMs: number, tookMs: number): boolean {
  if (madeMs < HEAD_START_MS) return false;
  const total = Math.max(madeMs, text.length * MS_PER_LETTER);
  const stillNeeds = ((total - madeMs) * tookMs * CAUTION) / madeMs;
  return stillNeeds <= total;
}

/**
 * Speaks with a copy of somebody's voice. A meeting cannot wait: if the copy is not ready, fails, or cannot
 * keep up with real time, the ordinary voice says the sentence instead.
 */
export class OwnVoice implements Voice {
  readonly name = 'own-voice';
  private readonly ready: Promise<boolean>;
  private trouble = 0;
  private prepared: { text: string; sound: Promise<Int16Array[] | null> } | null = null;
  private over = false;

  constructor(private readonly o: OwnVoiceOptions) {
    this.ready = o.engine.listen(o.key, o.reference, o.words).then(
      () => true,
      (e: Error) => {
        this.giveUp(e.message);
        return false;
      },
    );
  }

  get working(): boolean {
    return !this.over;
  }

  /** Says something in advance that will certainly be needed, so that it is there at once. */
  prepare(text: string): void {
    const make = async () => {
      if (!(await this.ready)) return null;
      const sound: Int16Array[] = [];
      for await (const chunk of this.o.engine.speak(this.o.key, text)) sound.push(chunk);
      return sound.length > 0 ? sound : null;
    };
    // If it does not work out, the sentence is made when it is needed, and the trouble is dealt with there.
    this.prepared = { text, sound: make().catch(() => null) };
  }

  async *synthesize(text: string, options: { voice: string; signal: AbortSignal }): AsyncIterable<Int16Array> {
    const { engine, key, fallback, firstSoundMs = 2500 } = this.o;
    if (!this.over && this.prepared?.text === text) {
      const sound = await within(this.prepared.sound, firstSoundMs, null);
      if (options.signal.aborted) return;
      if (sound) {
        yield* sound;
        return;
      }
    }
    if (!this.over && (await within(this.ready, firstSoundMs, false))) {
      const stop = new AbortController();
      let heard = 0;
      let made = 0;
      let startedAt = 0;
      let heldMs = 0;
      const held: Int16Array[] = [];
      let timer: NodeJS.Timeout | undefined;
      const patience = (ms: number) => {
        clearTimeout(timer);
        timer = setTimeout(() => stop.abort(new Error('took too long to start')), ms);
      };
      try {
        // Longer until it starts, because the sentence before this one may still be in the making.
        patience(15_000);
        const signal = AbortSignal.any([options.signal, stop.signal]);
        const onStart = () => {
          startedAt = performance.now();
          patience(firstSoundMs);
        };
        for await (const chunk of engine.speak(key, text, { signal, onStart })) {
          made += chunk.length;
          if (heard > 0) {
            heard += chunk.length;
            yield chunk;
            continue;
          }
          held.push(chunk);
          const took = performance.now() - startedAt;
          if (!canStart(text, (made / OUTPUT_RATE) * 1000, took)) {
            patience(Math.max(1, LONGEST_HOLD_MS - took));
            continue;
          }
          clearTimeout(timer);
          heldMs = took;
          heard = made;
          yield* held.splice(0);
        }
        clearTimeout(timer);
        if (options.signal.aborted) return;
        stop.signal.throwIfAborted();
        const took = performance.now() - startedAt;
        // It was over before there was a head start: a short one.
        if (held.length > 0) {
          heard = made;
          yield* held.splice(0);
        }
        if (heard === 0) throw new Error('made no sound');
        const spoken = (heard / OUTPUT_RATE) * 1000;
        this.o.onSpoken?.({ pace: spoken / Math.max(1, took), heldMs: heldMs || took });
        if (spoken > 1500 && took > spoken * SLOWEST) this.problem('this computer is too slow for it');
        else this.trouble = 0;
        return;
      } catch (e) {
        if (options.signal.aborted) return;
        this.problem((e as Error).message);
        // Half a sentence in one voice and half in another would be worse than a short one.
        if (heard > 0) return;
      } finally {
        clearTimeout(timer);
      }
    }
    yield* fallback.synthesize(text, options);
  }

  private problem(reason: string): void {
    if (++this.trouble >= PATIENCE) this.giveUp(reason);
  }

  private giveUp(reason: string): void {
    if (this.over) return;
    this.over = true;
    this.o.engine.forget(this.o.key);
    this.o.onGiveUp(reason);
  }

  close(): void {
    this.over = true;
    this.o.engine.forget(this.o.key);
  }
}

function within<T>(ready: Promise<T>, ms: number, otherwise: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<T>((r) => {
    timer = setTimeout(() => r(otherwise), ms);
  });
  return Promise.race([ready, late]).finally(() => clearTimeout(timer));
}
