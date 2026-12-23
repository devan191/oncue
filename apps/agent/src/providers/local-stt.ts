import { concat, INPUT_RATE, msToSamples } from '../audio/pcm.ts';
import { type Expected, ProviderError, type Transcriber, type TranscriptionStream } from './types.ts';

/** What the transcriber needs from the program that runs the model. */
export interface Listener {
  readonly ready: boolean;
  start(): Promise<void>;
  ask(audio: Int16Array, about: string, signal: AbortSignal): Promise<string>;
  close(): void;
}

const samples = (ms: number) => msToSamples(ms, INPUT_RATE);
/** New sound needed before listening again while somebody talks. */
const STEP = samples(500);
/** Too little to know a word by. */
const LEAST = samples(300);
/** After this much, the next pause settles the words, so listening again stays quick. */
const LONG = samples(18_000);
/** Somebody who never pauses is cut here, at the quietest moment of the last few seconds. */
const LONGEST = samples(28_000);
const LOOK_BACK = samples(4000);

/** The middle of the quietest 100 ms near the end. */
export function quietest(audio: Int16Array): number {
  const size = samples(100);
  let best = audio.length;
  let least = Number.POSITIVE_INFINITY;
  for (let at = Math.max(0, audio.length - LOOK_BACK); at + size <= audio.length; at += size / 2) {
    let sum = 0;
    for (let i = at; i < at + size; i++) sum += (audio[i] as number) ** 2;
    if (sum < least) {
      least = sum;
      best = at + size / 2;
    }
  }
  return best;
}

/** Sentences first, then the words that are hard to spell. */
export function describe({ context, keyterms }: Expected): string {
  const names = keyterms.slice(0, 60).join(', ');
  return [context, names && `Names and terms: ${names}.`].filter(Boolean).join(' ');
}

/**
 * A model on this computer. It was made for complete recordings, and it is fast enough to be given the whole turn
 * again every half second. So every answer is made from everything the person has said, and can still correct
 * the words before.
 */
export class LocalTranscriber implements Transcriber {
  readonly name = 'local model';
  constructor(
    private readonly listener: Listener,
    /** Longer than this after somebody stopped talking is too slow for a conversation. */
    private readonly patienceMs = 3000,
  ) {}

  get available(): boolean {
    return this.listener.ready;
  }

  warmUp(): Promise<void> {
    return this.listener.start();
  }

  close(): void {
    this.listener.close();
  }

  open(o: Parameters<Transcriber['open']>[0]): TranscriptionStream {
    const { listener, patienceMs } = this;
    let about = describe(o);
    let chunks: Int16Array[] = [];
    /** Samples in the open turn, and how many of them were heard already. */
    let length = 0;
    let covered = 0;
    let speaking = false;
    /** Somebody waits for the text up to here. */
    let flushing = false;
    /** The last pause: where the turn ends if it turns out to be over. */
    let pause: { at: number; text: string | null } | null = null;
    /** The turn is over, or has become too long. Its words are settled next. */
    let ending = false;
    let running: { until: number; abort: AbortController } | null = null;
    let tookMs = 0;
    let closed = false;

    const fail = (e: Error) => {
      if (closed) return;
      closed = true;
      running?.abort.abort();
      // Never while `open` is still running: the caller does not have the stream yet.
      queueMicrotask(() => o.onError(e));
    };
    /** Forgets everything up to there. */
    const drop = (until: number) => {
      const rest = concat(chunks).slice(until);
      chunks = rest.length > 0 ? [rest] : [];
      length = rest.length;
      covered = 0;
      pause = null;
      ending = false;
    };

    const heard = (until: number, words: string) => {
      covered = Math.max(covered, until);
      if (pause && until === pause.at) pause.text = words;
      if (ending) return;
      const flushed = flushing && until === length;
      if (flushed) flushing = false;
      if (flushed && (!words || length > LONG)) {
        drop(until);
        o.onTranscript({ text: words, final: true, flushed });
      } else if (words || flushed) o.onTranscript({ text: words, final: false, flushed });
    };

    const ask = (until: number, urgent: boolean) => {
      const abort = new AbortController();
      const mine = { until, abort };
      running = mine;
      const started = performance.now();
      const signals = [abort.signal, AbortSignal.timeout(urgent ? patienceMs : patienceMs * 2)];
      listener.ask(concat(chunks).slice(0, until), about, AbortSignal.any(signals)).then(
        (words) => {
          if (closed || running !== mine) return;
          running = null;
          tookMs = performance.now() - started;
          heard(until, words);
          pump();
        },
        (e) => {
          if (closed || running !== mine) return;
          running = null;
          fail(
            e instanceof ProviderError ? e : new ProviderError('local model', 'too slow to follow the conversation'),
          );
        },
      );
    };
    /** What matters more than the request that is running replaces it. */
    const instead = (until: number) => {
      if (running?.until === until) return;
      running?.abort.abort();
      running = null;
      ask(until, true);
    };

    const pump = () => {
      if (closed) return;
      if (ending && pause) {
        if (pause.text === null) return instead(pause.at);
        const words = pause.text;
        const flushed = flushing && pause.at === length;
        if (flushed) flushing = false;
        drop(pause.at);
        o.onTranscript({ text: words, final: true, flushed });
      }
      if (flushing) {
        pause ??= { at: length, text: null };
        if (length >= LEAST) return instead(length);
        flushing = false;
        if (length > 0) drop(length);
        return o.onTranscript({ text: '', final: true, flushed: true });
      }
      if (!speaking || running) return;
      if (length > LONGEST) {
        pause = { at: quietest(concat(chunks)), text: null };
        ending = true;
        return pump();
      }
      // Never busy more than half of the time, so that the graphics card is free when it matters.
      if (length - covered >= Math.max(STEP, samples(2 * tookMs))) ask(length, false);
    };

    if (!listener.ready) fail(new ProviderError('local model', 'not ready yet', 503));

    return {
      write(s) {
        if (closed) return;
        chunks.push(s);
        length += s.length;
        pump();
      },
      speechStarted() {
        speaking = true;
        flushing = false;
      },
      expect(next) {
        about = describe(next);
      },
      finalize() {
        if (closed) return;
        speaking = false;
        // While an older turn is being settled, its end stays where it was.
        if (!ending) pause = { at: length, text: null };
        flushing = true;
        pump();
      },
      endTurn() {
        if (closed || length === 0) return;
        // Over in the middle of a word: everything so far belongs to it.
        pause ??= { at: length, text: null };
        ending = true;
        pump();
      },
      close() {
        closed = true;
        running?.abort.abort();
      },
    };
  }
}
