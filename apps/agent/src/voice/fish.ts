import { Buffer } from 'node:buffer';
import { OUTPUT_RATE, PcmDecoder } from '../audio/pcm.ts';
import { ProviderError } from '../providers/types.ts';
import type { VoiceSpeaker } from './studio.ts';

const NAME = 'fish-audio';

/**
 * Copies a voice with Fish Audio, for servers that are too small for the voice model. This is the one place
 * where a recording of somebody's voice leaves the server, so it is only ever given recordings of people who
 * agreed to exactly that (see `VoiceStore`).
 *
 * The recording travels with every sentence instead of being uploaded once: then no copy of the voice is kept
 * in an account there, and nothing is left behind when somebody deletes theirs here.
 */
export class FishVoices implements VoiceSpeaker {
  private readonly known = new Map<string, { audio: Buffer; text: string }>();

  constructor(private readonly options: { apiKey: string; model: string; url?: string }) {}

  async listen(key: string, recording: Int16Array, words = ''): Promise<void> {
    if (!words) throw new Error('The words of the recording are missing');
    this.known.set(key, { audio: wav(recording), text: words });
  }

  async *speak(key: string, text: string, o: { signal?: AbortSignal; onStart?: () => void } = {}) {
    const reference = this.known.get(key);
    if (!reference) throw new Error('This voice is not known');
    const body = pack({
      text,
      references: [reference],
      format: 'pcm',
      sample_rate: OUTPUT_RATE,
      latency: 'balanced',
    });
    const request = () =>
      fetch(this.options.url ?? 'https://api.fish.audio/v1/tts', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.options.apiKey}`,
          'content-type': 'application/msgpack',
          model: this.options.model,
        },
        body: new Uint8Array(body),
        signal: AbortSignal.any([AbortSignal.timeout(30_000), ...(o.signal ? [o.signal] : [])]),
      });
    o.onStart?.();
    let res = await request();
    if (res.status === 429 || res.status >= 500) {
      await res.body?.cancel();
      await new Promise((r) => setTimeout(r, 300));
      o.signal?.throwIfAborted();
      res = await request();
    }
    if (!res.ok || !res.body) {
      throw new ProviderError(NAME, (await res.text()).slice(0, 200) || 'no audio', res.status);
    }
    const decoder = new PcmDecoder();
    for await (const bytes of res.body) {
      const samples = decoder.decode(bytes);
      if (samples.length > 0) yield samples;
    }
  }

  forget(key: string): void {
    this.known.delete(key);
  }
}

function wav(sound: Int16Array): Buffer {
  const head = Buffer.alloc(44);
  const bytes = sound.length * 2;
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(36 + bytes, 4);
  head.write('WAVEfmt ', 8, 'latin1');
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(OUTPUT_RATE, 24);
  head.writeUInt32LE(OUTPUT_RATE * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36, 'latin1');
  head.writeUInt32LE(bytes, 40);
  return Buffer.concat([head, Buffer.from(sound.buffer, sound.byteOffset, bytes)]);
}

type Packable = string | number | Buffer | Packable[] | { [key: string]: Packable };

/** MessagePack, as far as this request needs it. Recordings cannot be sent as JSON. https://msgpack.org */
export function pack(value: Packable): Buffer {
  const sized = (kind: number, size: number) => {
    const b = Buffer.alloc(5);
    b[0] = kind;
    b.writeUInt32BE(size, 1);
    return b;
  };
  if (typeof value === 'number') return sized(0xce, value);
  if (typeof value === 'string') {
    const text = Buffer.from(value);
    return Buffer.concat([sized(0xdb, text.length), text]);
  }
  if (Buffer.isBuffer(value)) return Buffer.concat([sized(0xc6, value.length), value]);
  if (Array.isArray(value)) return Buffer.concat([sized(0xdd, value.length), ...value.map(pack)]);
  const entries = Object.entries(value);
  return Buffer.concat([sized(0xdf, entries.length), ...entries.flatMap(([k, v]) => [pack(k), pack(v)])]);
}
