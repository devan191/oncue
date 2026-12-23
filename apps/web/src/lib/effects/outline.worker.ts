/**
 * Finds people in pictures, away from the page. Preparing a network takes seconds: unpacking its numbers and
 * translating its programs for the graphics card. Next to the buttons, all of that would freeze them.
 *
 * Every finder has a worker of its own, so the light one keeps up while the fine one is being tried.
 */
import type { ImageSegmenter } from '@mediapipe/tasks-vision';
import { asset } from '../assets';
import { PROMPT_MS } from './look';
import { GRAIN, PortraitModel } from './portrait';

export type Wish = 'auto' | 'fine' | 'light';
type Way = 'webgpu' | 'webgl';
/** Lengths of the short side the fine network may see. More shows finer hair and takes longer. */
const SIZES = [256, 192, 160] as const;
type Size = (typeof SIZES)[number];

/** What was found out about this computer, so that it is not tried again on every visit. */
export interface Verdict {
  way: Way | null;
  size: Size;
  cost: number;
  until: number;
}
export type Request =
  | { ask: 'light' }
  | { ask: 'fine'; wanted: Wish; known: Verdict | null }
  | { ask: 'find'; picture: VideoFrame | ImageBitmap; width: number; height: number };
export interface Found {
  data: Float32Array<ArrayBuffer>;
  width: number;
  height: number;
}
/** Null when the wish or an earlier verdict rules the fine network out, or nothing here can run it. */
export type FineAnswer = Pick<Verdict, 'way' | 'size' | 'cost'>;
export type Reply = { id: number; value: unknown } | { id: number; error: string };

const canvas = (width: number, height: number) =>
  new OffscreenCanvas(width, height).getContext('2d', {
    willReadFrequently: true,
  }) as OffscreenCanvasRenderingContext2D;

let sample = canvas(1, 1);
function draw(picture: CanvasImageSource, width: number, height: number): OffscreenCanvas {
  if (sample.canvas.width !== width || sample.canvas.height !== height) sample = canvas(width, height);
  sample.imageSmoothingQuality = 'medium';
  sample.drawImage(picture, 0, 0, width, height);
  return sample.canvas;
}

let find: ((picture: CanvasImageSource, width: number, height: number) => Found | Promise<Found>) | null = null;

// ------------------------------------------------------------------ light

const SQUARE = 256;

/** Google's small network. Quick on any processor, and good enough for a blur. */
async function light(): Promise<void> {
  const { ImageSegmenter } = await import('@mediapipe/tasks-vision');
  const segmenter: ImageSegmenter = await ImageSegmenter.createFromOptions(
    {
      wasmLoaderPath: asset('/vision/vision_wasm_internal.js'),
      wasmBinaryPath: asset('/vision/vision_wasm_internal.wasm'),
    },
    {
      baseOptions: { modelAssetPath: asset('/vision/selfie_segmenter.tflite'), delegate: 'CPU' },
      canvas: new OffscreenCanvas(1, 1),
      runningMode: 'VIDEO',
      outputCategoryMask: false,
      outputConfidenceMasks: true,
    },
  );
  let clock = 0;
  find = (picture) => {
    clock = Math.max(clock + 1, Math.round(performance.now()));
    const result = segmenter.segmentForVideo(draw(picture, SQUARE, SQUARE) as unknown as HTMLCanvasElement, clock);
    const mask = result.confidenceMasks?.at(-1);
    // A copy, because the original is gone once the result is closed.
    const data = mask && new Float32Array(mask.getAsFloat32Array());
    result.close();
    if (!data) throw new Error('No outline');
    return { data, width: SQUARE, height: SQUARE };
  };
  // The first picture takes longest, and nobody is waiting for it yet.
  await find(canvas(SQUARE, SQUARE).canvas, SQUARE, SQUARE);
}

// ------------------------------------------------------------------- fine

/** The shape of the picture, with sides the network can work with. */
function fit(width: number, height: number, short: number): [number, number] {
  const scale = short / Math.min(width, height);
  const side = (v: number) => Math.max(GRAIN, Math.round((v * scale) / GRAIN) * GRAIN);
  return [side(width), side(height)];
}

async function ways(wanted: Wish): Promise<Way[]> {
  const out: Way[] = [];
  try {
    const gpu = (
      navigator as { gpu?: { requestAdapter(): Promise<{ info?: { isFallbackAdapter?: boolean } } | null> } }
    ).gpu;
    const adapter = await gpu?.requestAdapter();
    if (adapter && !adapter.info?.isFallbackAdapter) out.push('webgpu');
  } catch {}
  const gl = new OffscreenCanvas(1, 1).getContext('webgl2');
  const card = gl?.getExtension('WEBGL_debug_renderer_info');
  const name = gl ? String(gl.getParameter(card ? card.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) : '';
  gl?.getExtension('WEBGL_lose_context')?.loseContext();
  // Without a graphics card the processor would have to pretend to be one.
  if (gl && (!/swiftshader|llvmpipe|basic render/i.test(name) || wanted === 'fine')) out.push('webgl');
  return out;
}

/** This many times too slow, and a smaller picture will not save it. */
const HOPELESS = 2.5;
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1] as number;

async function time(model: PortraitModel, size: Size): Promise<number> {
  const [w, h] = fit(16, 9, size);
  const picture = canvas(w, h).canvas;
  await model.prepare(w, h);
  // The first one also has to hand the numbers to the graphics card.
  await model.find(picture);
  const took: number[] = [];
  for (let i = 0; i < 5; i++) {
    // The page needs the same graphics card to draw itself.
    await new Promise((r) => setTimeout(r, 60));
    const started = performance.now();
    await model.find(picture);
    took.push(performance.now() - started);
    // One slow answer may be bad luck, two are not.
    if (i === 1 && Math.min(...took) > PROMPT_MS * HOPELESS) break;
  }
  return median(took);
}

async function use(model: PortraitModel, size: Size): Promise<void> {
  await model.prepare(...fit(16, 9, size));
  find = async (picture, width, height) => {
    const [w, h] = fit(width, height, size);
    return { data: (await model.find(draw(picture, w, h))) as Found['data'], width: w, height: h };
  };
}

/** Tries what this computer has, the quickest first, and takes the finest outline it can keep up with. */
async function fine(wanted: Wish, known: Verdict | null): Promise<FineAnswer> {
  const all = await ways(wanted);
  for (const way of known?.way && all.includes(known.way) ? [known.way] : all) {
    let model: PortraitModel | null = null;
    try {
      model = await PortraitModel.load(way, asset);
      if (!(await model.isRight())) throw new Error('calculates wrongly');
      if (wanted === 'fine') {
        await use(model, 256);
        return { way, size: 256, cost: PROMPT_MS };
      }
      if (known) {
        await use(model, known.size);
        return { way, size: known.size, cost: known.cost };
      }
      for (const size of SIZES) {
        const cost = await time(model, size);
        if (cost <= PROMPT_MS) {
          await use(model, size);
          return { way, size, cost };
        }
        if (cost > PROMPT_MS * HOPELESS) break;
      }
      // It works here, only too slowly. WebGL on the same graphics card is no quicker, and preparing it can take
      // all of a small card's memory.
      model.dispose();
      break;
    } catch (e) {
      console.info(`Fine outline: ${way} is not usable here`, e);
      model?.dispose();
    }
  }
  return { way: null, size: 160, cost: 0 };
}

// --------------------------------------------------------------- the desk

async function answer(request: Request): Promise<unknown> {
  switch (request.ask) {
    case 'light':
      return light();
    case 'fine':
      return fine(request.wanted, request.known);
    case 'find':
      try {
        if (!find) throw new Error('Not ready');
        return await find(request.picture, request.width, request.height);
      } finally {
        request.picture.close();
      }
  }
}

const desk = globalThis as unknown as {
  onmessage: ((e: MessageEvent<Request & { id: number }>) => void) | null;
  postMessage(reply: Reply, transfer?: Transferable[]): void;
};
desk.onmessage = ({ data: request }) => {
  answer(request).then(
    (value) =>
      desk.postMessage({ id: request.id, value }, request.ask === 'find' ? [(value as Found).data.buffer] : []),
    (e) => desk.postMessage({ id: request.id, error: String(e) }),
  );
};
