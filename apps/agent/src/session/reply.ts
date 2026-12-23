import type { ChatMessage, LanguageModel, Voice } from '../providers/types.ts';
import { SpeechBuffer } from './player.ts';
import { SentenceSplitter } from './sentences.ts';

/** The model says this when it has nothing worth adding. */
export const PASS = '[PASS]';

export interface ReplyTimings {
  requestedAt: number;
  firstSentenceAt: number;
  firstAudioAt: number;
}

export type ReplyOutcome = { ok: true } | { ok: false; reason: 'declined' | 'error' | 'cancelled'; error?: Error };

interface ReplyOptions {
  voice: Voice;
  voiceId: string;
  /** Said first, word for word, without asking the model. */
  preamble?: string;
  onFirstAudio: () => void;
  now: () => number;
}

/** Model to sentences to audio, all overlapping, so the first words are ready as early as possible. */
export class ReplyPipeline {
  readonly buffer = new SpeechBuffer();
  readonly timings: ReplyTimings;
  private readonly abort = new AbortController();

  constructor(private readonly options: ReplyOptions) {
    this.timings = { requestedAt: options.now(), firstSentenceAt: 0, firstAudioAt: 0 };
  }

  cancel(): void {
    this.abort.abort();
    this.buffer.finish();
  }

  fromModel(llm: LanguageModel, messages: ChatMessage[]): Promise<ReplyOutcome> {
    return this.run(this.sentences(llm, messages));
  }

  fromText(text: string): Promise<ReplyOutcome> {
    const splitter = new SentenceSplitter();
    const parts = [...splitter.push(text), ...splitter.flush()];
    return this.run(
      (async function* () {
        yield* parts;
      })(),
    );
  }

  private async *sentences(llm: LanguageModel, messages: ChatMessage[]): AsyncIterable<string> {
    const splitter = new SentenceSplitter();
    let head = '';
    let checked = false;
    const introduce = this.options.preamble ? [this.options.preamble] : [];
    for await (const piece of llm.stream(messages, { signal: this.abort.signal })) {
      let text = piece;
      if (!checked) {
        // Hold back the first few characters until we know this is not a "pass".
        head += piece;
        const start = head.trimStart();
        if (PASS.startsWith(start) && start.length < PASS.length) continue;
        if (start.startsWith(PASS)) return;
        checked = true;
        text = start;
        yield* introduce;
      }
      yield* splitter.push(text);
    }
    if (checked) yield* splitter.flush();
  }

  private async run(sentences: AsyncIterable<string>): Promise<ReplyOutcome> {
    const { voice, voiceId, now } = this.options;
    const { signal } = this.abort;
    let previous = Promise.resolve();
    let failure: Error | null = null;
    let count = 0;

    const speak = async (text: string, after: Promise<void>) => {
      // Start the request now, but add its audio only once the sentences before it are complete.
      const audio = voice.synthesize(text, { voice: voiceId, signal })[Symbol.asyncIterator]();
      const first = audio.next();
      first.catch(() => {});
      await after;
      if (signal.aborted || failure) {
        await audio.return?.();
        return;
      }
      let chunk = await first;
      this.buffer.beginSentence(text);
      while (!chunk.done) {
        if (signal.aborted) return;
        this.buffer.append(chunk.value);
        if (this.timings.firstAudioAt === 0) {
          this.timings.firstAudioAt = now();
          this.options.onFirstAudio();
        }
        chunk = await audio.next();
      }
    };

    try {
      for await (const text of sentences) {
        if (count++ === 0) this.timings.firstSentenceAt = now();
        const before = previous;
        previous = speak(text, before).catch((e) => {
          failure ??= e as Error;
        });
        // One sentence ahead is enough, and wastes little if somebody interrupts.
        await before;
        if (failure) break;
      }
      await previous;
    } catch (e) {
      failure = e as Error;
    }
    this.buffer.finish();

    if (signal.aborted) return { ok: false, reason: 'cancelled' };
    // If something was already said, finish with what there is instead of failing.
    if (this.buffer.length > 0) return { ok: true };
    if (failure) return { ok: false, reason: 'error', error: failure };
    return { ok: false, reason: 'declined' };
  }
}
