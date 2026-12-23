/** Input is 16 kHz mono (what VAD and transcribers want); output is 24 kHz mono (what voices produce). */
export const INPUT_RATE = 16_000;
export const OUTPUT_RATE = 24_000;

export const msToSamples = (ms: number, rate: number) => Math.round((ms / 1000) * rate);
export const samplesToMs = (samples: number, rate: number) => (samples / rate) * 1000;

export function concat(chunks: Int16Array[]): Int16Array {
  const out = new Int16Array(chunks.reduce((n, c) => n + c.length, 0));
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/** Reassembles a byte stream into samples: network chunks may split a sample in half. */
export class PcmDecoder {
  private odd: number | null = null;
  decode(bytes: Uint8Array): Int16Array {
    let data = bytes;
    if (this.odd !== null) {
      data = new Uint8Array(bytes.length + 1);
      data[0] = this.odd;
      data.set(bytes, 1);
      this.odd = null;
    }
    if (data.length % 2 === 1) {
      this.odd = data[data.length - 1] as number;
      data = data.subarray(0, data.length - 1);
    }
    const out = new Int16Array(data.length / 2);
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true);
    return out;
  }
}

/** The last N milliseconds of audio, so speech sent to the transcriber keeps its first syllable. */
export class PreRoll {
  private chunks: Int16Array[] = [];
  private size = 0;
  constructor(private readonly capacity: number) {}
  push(chunk: Int16Array): void {
    this.chunks.push(chunk);
    this.size += chunk.length;
    while (this.chunks.length > 1 && this.size - (this.chunks[0] as Int16Array).length >= this.capacity) {
      this.size -= (this.chunks.shift() as Int16Array).length;
    }
  }
  drain(): Int16Array {
    const out = concat(this.chunks);
    this.chunks = [];
    this.size = 0;
    return out;
  }
}

export function wav(samples: Int16Array, rate: number): Uint8Array {
  const out = new Uint8Array(44 + samples.length * 2);
  const v = new DataView(out.buffer);
  const ascii = (at: number, s: string) => out.set(new TextEncoder().encode(s), at);
  ascii(0, 'RIFF');
  v.setUint32(4, 36 + samples.length * 2, true);
  ascii(8, 'WAVEfmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  ascii(36, 'data');
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) v.setInt16(44 + i * 2, samples[i] as number, true);
  return out;
}
