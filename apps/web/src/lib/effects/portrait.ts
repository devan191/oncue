import type { Tensor4D } from '@tensorflow/tfjs-core';

type Weight = [from: number, shape: number[]];
type Then = 'relu' | 'relu6';
type Step =
  | { op: 'conv' | 'depthwise'; x: number; k: Weight; b: Weight; stride: number; pad: number; then?: Then }
  | { op: 'norm'; x: number; gain: Weight; shift: Weight; ownGain: Weight; ownShift: Weight }
  | { op: Then | 'sigmoid' | 'average'; x: number }
  | { op: 'resize'; x: number; by: number }
  | { op: 'add' | 'mul'; x: number; y: number }
  | { op: 'concat'; xs: number[] };
interface Network {
  steps: Step[];
  out: number;
  /** The right answer for a small drawn picture, as averages of 8 by 6 fields. */
  check: number[];
}

/** Width and height have to be multiples of this. */
export const GRAIN = 32;

/**
 * MODNet (Ke et al., AAAI 2022), which finds people down to single strands of hair, on the graphics card. It
 * answers with how much of every point belongs to the person, not just whether.
 *
 * Kept as a list of steps and run here rather than by a general model runtime: those are 15 to 30 MB of
 * download, and this one needs nine kinds of step. See tools/convert-portrait.py.
 */
export class PortraitModel {
  private constructor(
    private readonly tf: typeof import('@tensorflow/tfjs-core'),
    private readonly network: Network,
    private readonly weights: Map<Weight, Tensor4D>,
    private readonly backend: 'webgpu' | 'webgl',
  ) {}

  static async load(backend: 'webgpu' | 'webgl', address: (path: string) => string): Promise<PortraitModel> {
    const [tf, , network, numbers] = await Promise.all([
      import('@tensorflow/tfjs-core'),
      backend === 'webgpu' ? import('@tensorflow/tfjs-backend-webgpu') : import('@tensorflow/tfjs-backend-webgl'),
      fetchOk(address('/vision/portrait.json')).then((r) => r.json() as Promise<Network>),
      fetchOk(address('/vision/portrait.bin')).then((r) => r.arrayBuffer()),
    ]);
    if (!(await tf.setBackend(backend))) throw new Error(`Cannot use ${backend}`);
    await tf.ready();
    const all = fromHalf(new Uint16Array(numbers));
    const weights = new Map<Weight, Tensor4D>();
    for (const s of network.steps) {
      for (const value of Object.values(s)) {
        if (!Array.isArray(value) || !Array.isArray(value[1])) continue;
        const [from, shape] = value as Weight;
        const size = shape.reduce((a, b) => a * b, 1);
        const four = [...Array(4 - shape.length).fill(1), ...shape] as [number, number, number, number];
        weights.set(value as Weight, tf.tensor4d(all.subarray(from, from + size), four));
      }
    }
    return new PortraitModel(tf, network, weights, backend);
  }

  /**
   * Translates everything pictures of this size need, all at once and in the background. Otherwise each step is
   * translated when its turn comes, and the graphics card draws nothing else in the meantime: not even the page.
   */
  async prepare(width: number, height: number): Promise<void> {
    const { tf } = this;
    const only = this.backend === 'webgpu' ? 'WEBGPU_ENGINE_COMPILE_ONLY' : 'ENGINE_COMPILE_ONLY';
    tf.env().set(only, true);
    try {
      tf.tidy(() => void this.answer(new ImageData(width, height)));
    } finally {
      tf.env().set(only, false);
    }
    const translator = tf.backend() as unknown as {
      checkCompileCompletionAsync(): Promise<unknown>;
      getUniformLocations?(): void;
    };
    await translator.checkCompileCompletionAsync();
    translator.getUniformLocations?.();
  }

  /** How much of every point is a person, 0 to 1, row by row from the top. Does not hold up the page. */
  async find(picture: OffscreenCanvas | ImageData): Promise<Float32Array> {
    const { tf } = this;
    const answer = tf.tidy(() => this.answer(picture));
    try {
      return (await answer.data()) as Float32Array;
    } finally {
      answer.dispose();
    }
  }

  private answer(picture: OffscreenCanvas | ImageData): Tensor4D {
    const { tf } = this;
    const pixels = tf.browser.fromPixels(picture as unknown as ImageData);
    return this.run(tf.expandDims(tf.sub(tf.div(pixels, 127.5), 1), 0));
  }

  /**
   * Solves a small picture with a known answer. Some graphics drivers calculate wrongly without saying so,
   * and a wrong outline shows other people the room somebody chose to hide.
   */
  async isRight(): Promise<boolean> {
    await this.prepare(128, 96);
    const found = await this.find(drawnPerson());
    const { check } = this.network;
    const fields = new Float32Array(check.length);
    found.forEach((v, i) => {
      const x = i % 128;
      const y = (i - x) / 128;
      (fields[(y >> 4) * 8 + (x >> 4)] as number) += v / 256;
    });
    return found.length === 128 * 96 && check.every((c, i) => Math.abs(c - (fields[i] as number)) < 0.05);
  }

  private run(picture: Tensor4D): Tensor4D {
    const { tf, network } = this;
    const made: Tensor4D[] = [picture];
    const at = (i: number) => made[i] as Tensor4D;
    const w = (x: Weight) => this.weights.get(x) as Tensor4D;
    const flat = (x: Weight) => tf.reshape(w(x), [-1]) as unknown as Tensor4D;
    for (const s of network.steps) {
      made.push(
        ((): Tensor4D => {
          switch (s.op) {
            case 'conv':
            case 'depthwise': {
              const run = s.op === 'conv' ? tf.fused.conv2d : tf.fused.depthwiseConv2d;
              return run({
                x: at(s.x),
                filter: w(s.k),
                strides: s.stride,
                pad: s.pad,
                dimRoundingMode: 'floor',
                bias: flat(s.b),
                ...(s.then ? { activation: s.then } : {}),
              });
            }
            case 'norm': {
              const x = at(s.x);
              const half = s.gain[1][0] as number;
              const own = tf.slice(x, [0, 0, 0, half]);
              const { mean, variance } = tf.moments(own, [1, 2], true);
              const gain = tf.div(w(s.ownGain), tf.sqrt(tf.add(variance, 1e-5)));
              const shift = tf.sub(w(s.ownShift), tf.mul(mean, gain));
              return tf.add(
                tf.mul(x, tf.concat([w(s.gain), gain as Tensor4D], 3)),
                tf.concat([w(s.shift), shift as Tensor4D], 3),
              );
            }
            case 'relu':
              return tf.relu(at(s.x));
            case 'relu6':
              return tf.relu6(at(s.x));
            case 'sigmoid':
              return tf.sigmoid(at(s.x));
            case 'average':
              return tf.mean(at(s.x), [1, 2], true);
            case 'resize': {
              const [, h, wide] = at(s.x).shape;
              return tf.image.resizeBilinear(at(s.x), [h * s.by, wide * s.by], false, true);
            }
            case 'add':
              return tf.add(at(s.x), at(s.y));
            case 'mul':
              return tf.mul(at(s.x), at(s.y));
            case 'concat':
              return tf.concat(s.xs.map(at), 3);
          }
        })(),
      );
    }
    return at(network.out);
  }

  dispose(): void {
    for (const t of this.weights.values()) t.dispose();
  }
}

async function fetchOk(url: string): Promise<Response> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load ${url}`);
  return res;
}

/** Weights travel as 16-bit floats, at half the size. */
export function fromHalf(half: Uint16Array): Float32Array {
  const table = new Float32Array(65_536);
  for (let h = 0; h < 65_536; h++) {
    const exponent = (h >> 10) & 31;
    const fraction = h & 1023;
    const value =
      exponent === 0
        ? fraction * 2 ** -24
        : exponent === 31
          ? Number.NaN
          : (1 + fraction / 1024) * 2 ** (exponent - 15);
    table[h] = h & 0x8000 ? -value : value;
  }
  return Float32Array.from(half, (h) => table[h] as number);
}

/** The same as in tools/convert-portrait.py, to the last pixel. */
function drawnPerson(): ImageData {
  const d = new ImageData(128, 96);
  const inside = (x: number, y: number, cy: number, w: number, h: number) =>
    (x - 64) ** 2 * h ** 2 + (y - cy) ** 2 * w ** 2 < w ** 2 * h ** 2;
  for (let y = 0; y < 96; y++) {
    for (let x = 0; x < 128; x++) {
      let c = [60 + x, 90, 120 + (y >> 1)];
      if (inside(x, y, 100, 44, 42)) c = [40, 60, 130];
      if (inside(x, y, 34, 19, 24)) c = [50, 36, 30];
      if (inside(x, y, 40, 15, 20)) c = [224, 172, 145];
      d.data.set([...c, 255], (y * 128 + x) * 4);
    }
  }
  return d;
}
