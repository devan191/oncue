import { concat, INPUT_RATE, msToSamples, wav } from '../audio/pcm.ts';
import { ProviderError, type Transcriber, type TranscriptionStream } from './types.ts';

/**
 * Uploads each utterance to an OpenAI-compatible Whisper endpoint once it is over. There are no
 * live partials, so interruptions are recognised later than with a streaming transcriber.
 * Useful if you only have a Groq key.
 */
export class WhisperTranscriber implements Transcriber {
  readonly name = 'whisper';
  constructor(private readonly options: { baseUrl: string; apiKey: string; model: string; language?: string }) {}

  open(o: Parameters<Transcriber['open']>[0]): TranscriptionStream {
    let chunks: Int16Array[] = [];
    let closed = false;
    const abort = new AbortController();
    return {
      write: (samples) => void chunks.push(samples),
      finalize: () => {
        const audio = concat(chunks);
        chunks = [];
        // Whisper invents words when given very short clips.
        if (audio.length < msToSamples(350, INPUT_RATE)) {
          o.onTranscript({ text: '', final: true, flushed: true });
          return;
        }
        this.transcribe(audio, o.keyterms, abort.signal).then(
          (text) => !closed && o.onTranscript({ text, final: true, flushed: true }),
          (e) => {
            if (closed) return;
            o.onTranscript({ text: '', final: true, flushed: true });
            o.onError(e as Error);
          },
        );
      },
      close: () => {
        closed = true;
        abort.abort();
      },
    };
  }

  private async transcribe(audio: Int16Array, terms: string[], signal: AbortSignal): Promise<string> {
    const form = new FormData();
    form.set(
      'file',
      new Blob([wav(audio, INPUT_RATE) as Uint8Array<ArrayBuffer>], { type: 'audio/wav' }),
      'speech.wav',
    );
    form.set('model', this.options.model);
    form.set('temperature', '0');
    if (this.options.language) form.set('language', this.options.language);
    if (terms.length > 0) form.set('prompt', `Names: ${terms.join(', ')}.`);
    const res = await fetch(`${this.options.baseUrl.replace(/\/$/, '')}/audio/transcriptions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.options.apiKey}` },
      body: form,
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    });
    if (!res.ok) throw new ProviderError('whisper', (await res.text()).slice(0, 200), res.status);
    return ((await res.json()) as { text?: string }).text?.trim() ?? '';
  }
}
