import { OUTPUT_RATE, PcmDecoder } from '../audio/pcm.ts';
import { ProviderError, type Voice } from './types.ts';

/**
 * Streams one sentence per request. A plain HTTP stream is easy to cancel the instant someone
 * interrupts, and each sentence can fail or retry without losing the rest.
 */
export class DeepgramVoice implements Voice {
  readonly name = 'deepgram-aura';
  constructor(private readonly options: { apiKey: string; url?: string }) {}

  async *synthesize(text: string, { voice, signal }: { voice: string; signal: AbortSignal }) {
    const url = new URL(this.options.url ?? 'https://api.deepgram.com/v1/speak');
    url.searchParams.set('model', voice);
    url.searchParams.set('encoding', 'linear16');
    url.searchParams.set('sample_rate', String(OUTPUT_RATE));
    url.searchParams.set('container', 'none');

    const request = () =>
      fetch(url, {
        method: 'POST',
        headers: { authorization: `Token ${this.options.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ text: text.slice(0, 2000) }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      });
    let res = await request();
    if (res.status === 429 || res.status >= 500) {
      await res.body?.cancel();
      await new Promise((r) => setTimeout(r, 250));
      res = await request();
    }
    if (!res.ok || !res.body) {
      throw new ProviderError('deepgram-aura', (await res.text()).slice(0, 200) || 'no audio', res.status);
    }
    const decoder = new PcmDecoder();
    for await (const bytes of res.body) {
      const samples = decoder.decode(bytes);
      if (samples.length > 0) yield samples;
    }
  }
}
