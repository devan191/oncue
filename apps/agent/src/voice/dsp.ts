/** Small audio tools for voices. Samples are floats between -1 and 1 unless they are Int16Array. */

export function toFloat(samples: Int16Array): Float32Array {
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = (samples[i] as number) / 32768;
  return out;
}
export function toInt16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = Math.max(-1, Math.min(1, samples[i] as number)) * 32767;
  return out;
}

/** 24 kHz to 16 kHz, with everything above 8 kHz taken out first so it does not fold back as noise. */
export function to16k(x: Float32Array): Float32Array {
  const TAPS = 24;
  const cutoff = 0.92 / 3;
  const out = new Float32Array(Math.floor((x.length * 2) / 3));
  // Only two different positions between samples ever occur, so two filters are enough.
  const filters = [0, 0.5].map((shift) => {
    const h = Array.from({ length: TAPS * 2 + 1 }, (_, k) => {
      const t = k - TAPS - shift;
      const sinc = t === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * t) / (Math.PI * t);
      return sinc * (0.5 + 0.5 * Math.cos((Math.PI * t) / (TAPS + 1)));
    });
    const sum = h.reduce((a, b) => a + b, 0);
    return h.map((v) => v / sum);
  });
  for (let n = 0; n < out.length; n++) {
    const h = filters[n % 2] as number[];
    const base = Math.floor(n * 1.5);
    let sum = 0;
    for (let k = 0; k < h.length; k++) sum += (x[base + k - TAPS] ?? 0) * (h[k] as number);
    out[n] = sum;
  }
  return out;
}

const rms = (x: Float32Array, from = 0, to = x.length) => {
  let sum = 0;
  for (let i = from; i < to; i++) sum += (x[i] as number) ** 2;
  return Math.sqrt(sum / Math.max(1, to - from));
};
const db = (v: number) => 20 * Math.log10(Math.max(v, 1e-6));

/** The loudness of each 20 ms. */
function levels(x: Float32Array, rate: number): number[] {
  const step = Math.round(rate / 50);
  const out: number[] = [];
  for (let i = 0; i + step <= x.length; i += step) out.push(rms(x, i, i + step));
  return out;
}

/** Brings the spoken parts to one loudness, so quiet and loud recordings can be put together. */
export function normalise(x: Float32Array, rate: number, target = 0.1): Float32Array {
  const spoken = levels(x, rate).filter((l) => l > 0.01);
  if (spoken.length === 0) return x;
  const level = Math.sqrt(spoken.reduce((s, l) => s + l * l, 0) / spoken.length);
  const gain = Math.min(target / level, 12);
  return x.map((v) => Math.max(-0.98, Math.min(0.98, v * gain)));
}

/** Cuts silence at both ends and leaves a little air. */
export function trim(x: Float32Array, rate: number): Float32Array {
  const l = levels(x, rate);
  const loud = Math.max(...l, 0) * 0.08;
  const first = l.findIndex((v) => v > loud);
  if (first < 0) return new Float32Array(0);
  const last = l.findLastIndex((v) => v > loud);
  const step = Math.round(rate / 50);
  return x.slice(Math.max(0, first - 4) * step, Math.min(l.length, last + 6) * step);
}

export interface Clarity {
  seconds: number;
  /** How far the voice stands out from the room, in decibels. */
  snr: number;
  /** Share of samples at the limit, where a recording distorts. */
  clipped: number;
  level: number;
  /** 0 to 1: how useful this is as an example of somebody's voice. */
  score: number;
}

/** The copy sounds like the recording, noise and all, so only clear recordings are worth learning from. */
export function clarity(x: Float32Array, rate: number): Clarity {
  const sorted = levels(x, rate).sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
  const snr = db(at(0.9)) - db(at(0.08));
  let clipped = 0;
  for (const v of x) if (Math.abs(v) > 0.985) clipped++;
  clipped /= Math.max(1, x.length);
  const level = db(at(0.8));
  const ramp = (v: number, low: number, high: number) => Math.max(0, Math.min(1, (v - low) / (high - low)));
  const score = ramp(snr, 12, 38) * ramp(level, -48, -32) * (1 - ramp(clipped, 0.0005, 0.01));
  return { seconds: x.length / rate, snr, clipped, level, score };
}

/**
 * Shortens every silence to `keepMs`. The voice model imitates how somebody talks, pauses included: from a
 * sample made of several recordings it learned to stop in the middle of a sentence for up to a second.
 */
export function closeGaps(x: Float32Array, rate: number, keepMs = 100): Float32Array {
  const l = levels(x, rate);
  const quiet = ([...l].sort((a, b) => a - b)[Math.floor(l.length * 0.9)] ?? 0) * 0.05;
  const step = Math.round(rate / 50);
  const kept: number[] = [];
  let silent = 0;
  l.forEach((v, i) => {
    silent = v < quiet ? silent + 1 : 0;
    if (silent * 20 <= keepMs) kept.push(i);
  });
  const out = new Float32Array(kept.length * step);
  kept.forEach((from, to) => {
    out.set(x.subarray(from * step, (from + 1) * step), to * step);
  });
  return out;
}

/** The same for speech that is still being made. A comma may take a moment, but not longer than this. */
export class PauseLimit {
  private silent = 0;
  constructor(
    private readonly rate: number,
    private readonly keepMs = 240,
  ) {}
  /** `chunk` should be whole steps of 20 ms; anything after the last one is passed on as it is. */
  push(chunk: Float32Array): Float32Array {
    const step = Math.round(this.rate / 50);
    const out = new Float32Array(chunk.length);
    let length = 0;
    for (let i = 0; i < chunk.length; i += step) {
      const part = chunk.subarray(i, i + step);
      // Far below the quietest speech: recordings are brought to a loudness of 0.1 first.
      this.silent = part.length === step && rms(part) < 0.004 ? this.silent + 1 : 0;
      if (this.silent * 20 > this.keepMs) continue;
      out.set(part, length);
      length += part.length;
    }
    return out.subarray(0, length);
  }
}
