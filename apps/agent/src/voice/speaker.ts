import * as ort from 'onnxruntime-node';

const RATE = 16_000;
const FRAME = 400;
const SHIFT = 160;
const FFT = 512;
const BINS = 80;

/**
 * Tells voices apart: turns speech into a list of numbers that is similar for the same person. Used to be
 * sure a recording really is the account's owner, and to measure how much a copy sounds like them.
 */
export class SpeakerModel {
  private constructor(private readonly session: ort.InferenceSession) {}

  static async load(path: string): Promise<SpeakerModel> {
    return new SpeakerModel(await ort.InferenceSession.create(path, { intraOpNumThreads: 2, logSeverityLevel: 3 }));
  }

  /** 16 kHz floats in, a vector of length 1 out. */
  async embed(samples: Float32Array): Promise<Float32Array> {
    const { data, frames } = filterbank(samples);
    if (frames < 20) throw new Error('Too short to recognise a voice');
    const { embedding } = await this.session.run({ x: new ort.Tensor('float32', data, [1, frames, BINS]) });
    return unit((embedding as ort.Tensor).data as Float32Array);
  }
}

export function unit(v: ArrayLike<number>): Float32Array {
  const out = Float32Array.from(v);
  let sum = 0;
  for (const x of out) sum += x * x;
  const length = Math.sqrt(sum) || 1;
  return out.map((x) => x / length);
}
/** 1 for the same voice, around 0 for strangers. Both vectors have length 1. */
export function similarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += (a[i] as number) * (b[i] as number);
  return sum;
}
export function average(vectors: ArrayLike<number>[]): Float32Array {
  const out = new Float32Array(vectors[0]?.length ?? 0);
  for (const v of vectors) for (let i = 0; i < out.length; i++) (out[i] as number) += v[i] as number;
  return unit(out);
}

const window = Float64Array.from({ length: FRAME }, (_, i) => {
  const hann = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FRAME - 1));
  return hann ** 0.85;
});
const mel = (hz: number) => 1127 * Math.log(1 + hz / 700);
const filters = (() => {
  const low = mel(20);
  const step = (mel(RATE / 2 - 400) - low) / (BINS + 1);
  return Array.from({ length: BINS }, (_, b) => {
    const left = low + b * step;
    const weights: Array<[bin: number, weight: number]> = [];
    for (let k = 0; k < FFT / 2; k++) {
      const m = mel((k * RATE) / FFT);
      if (m <= left || m >= left + 2 * step) continue;
      weights.push([k, m <= left + step ? (m - left) / step : (left + 2 * step - m) / step]);
    }
    return weights;
  });
})();

/** The same features the network was trained on (Kaldi's), with the average taken out. */
function filterbank(x: Float32Array): { data: Float32Array; frames: number } {
  const frames = Math.floor((x.length + SHIFT / 2) / SHIFT);
  const data = new Float32Array(frames * BINS);
  const re = new Float64Array(FFT);
  const im = new Float64Array(FFT);
  const frame = new Float64Array(FRAME);
  for (let f = 0; f < frames; f++) {
    const start = f * SHIFT + SHIFT / 2 - FRAME / 2;
    let mean = 0;
    for (let i = 0; i < FRAME; i++) {
      // Reflected at the ends, like the original.
      let at = start + i;
      while (at < 0 || at >= x.length) at = at < 0 ? -at - 1 : 2 * x.length - 1 - at;
      frame[i] = x[at] as number;
      mean += frame[i] as number;
    }
    mean /= FRAME;
    for (let i = 0; i < FRAME; i++) (frame[i] as number) -= mean;
    for (let i = FRAME - 1; i > 0; i--) (frame[i] as number) -= 0.97 * (frame[i - 1] as number);
    (frame[0] as number) -= 0.97 * (frame[0] as number);
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < FRAME; i++) re[i] = (frame[i] as number) * (window[i] as number);
    fft(re, im);
    for (let b = 0; b < BINS; b++) {
      let energy = 0;
      for (const [k, w] of filters[b] as Array<[number, number]>)
        energy += w * ((re[k] as number) ** 2 + (im[k] as number) ** 2);
      data[f * BINS + b] = Math.log(Math.max(energy, 1.1920929e-7));
    }
  }
  for (let b = 0; b < BINS; b++) {
    let mean = 0;
    for (let f = 0; f < frames; f++) mean += data[f * BINS + b] as number;
    mean /= frames;
    for (let f = 0; f < frames; f++) (data[f * BINS + b] as number) -= mean;
  }
  return { data, frames };
}

function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j] as number, re[i] as number];
      [im[i], im[j]] = [im[j] as number, im[i] as number];
    }
  }
  for (let size = 2; size <= n; size *= 2) {
    const angle = (-2 * Math.PI) / size;
    for (let k = 0; k < size / 2; k++) {
      const c = Math.cos(angle * k);
      const s = Math.sin(angle * k);
      for (let a = k; a < n; a += size) {
        const b = a + size / 2;
        const tr = (re[b] as number) * c - (im[b] as number) * s;
        const ti = (re[b] as number) * s + (im[b] as number) * c;
        re[b] = (re[a] as number) - tr;
        im[b] = (im[a] as number) - ti;
        (re[a] as number) += tr;
        (im[a] as number) += ti;
      }
    }
  }
}
