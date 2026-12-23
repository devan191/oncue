import { INPUT_RATE, msToSamples } from '../audio/pcm.ts';
import type { ProviderError, Transcriber, TranscriptionStream } from './types.ts';

const KEEP = msToSamples(15_000, INPUT_RATE);
/** The limit that is reached first counts new connections a minute. */
const RATE_PAUSE_MS = 65_000;
const FAULT_PAUSE_MS = 10 * 60_000;

/**
 * Uses the better transcriber, and another one whenever that fails: a wrong key, no credit left, too many
 * people at once, a model that is still loading. Nobody has to say anything twice, because the current sentence is played to the second one.
 */
export class BackedUpTranscriber implements Transcriber {
  readonly name: string;
  private notBefore = 0;

  constructor(
    private readonly first: Transcriber,
    private readonly second: Transcriber,
    private readonly onSwitch: (error: ProviderError) => void,
  ) {
    this.name = first.name;
  }

  async warmUp(): Promise<void> {
    await Promise.all([this.first.warmUp?.(), this.second.warmUp?.()]);
  }

  close(): void {
    this.first.close?.();
    this.second.close?.();
  }

  private get firstWorks(): boolean {
    return performance.now() >= this.notBefore && this.first.available !== false;
  }

  open(options: Parameters<Transcriber['open']>[0]): TranscriptionStream {
    let o = options;
    const sentence: Int16Array[] = [];
    let samples = 0;
    let speaking = false;
    let closed = false;
    let onFirst = true;
    let stream: TranscriptionStream;

    const openSecond = () => {
      onFirst = false;
      stream = this.second.open(o);
    };
    const openFirst = () => {
      onFirst = true;
      stream = this.first.open({
        ...o,
        onError: (e) => {
          const error = e as ProviderError;
          this.notBefore = performance.now() + (error.status === 429 ? RATE_PAUSE_MS : FAULT_PAUSE_MS);
          this.onSwitch(error);
          if (closed) return;
          openSecond();
          stream.speechStarted?.();
          for (const s of sentence) stream.write(s);
          if (!speaking && samples > 0) stream.finalize();
        },
      });
    };
    if (this.firstWorks) openFirst();
    else openSecond();

    return {
      get continuous() {
        return stream.continuous ?? false;
      },
      write(s) {
        sentence.push(s);
        samples += s.length;
        while (samples > KEEP) samples -= sentence.shift()?.length ?? 0;
        // In silence only a little is kept: it is there so the first syllable is not lost.
        if (!speaking) while (samples > KEEP / 30) samples -= sentence.shift()?.length ?? 0;
        stream.write(s);
      },
      speechStarted: () => {
        speaking = true;
        // Between two sentences is the time to go back.
        if (!onFirst && this.firstWorks) {
          stream.close();
          openFirst();
          for (const s of sentence) stream.write(s);
        }
        stream.speechStarted?.();
      },
      finalize() {
        speaking = false;
        stream.finalize();
      },
      expect(about) {
        o = { ...o, ...about };
        stream.expect?.(about);
      },
      endTurn: () => stream.endTurn?.(),
      close() {
        closed = true;
        stream.close();
      },
    };
  }
}
