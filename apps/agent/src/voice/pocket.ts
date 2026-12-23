import { readFile } from 'node:fs/promises';
import path from 'node:path';
import * as ort from 'onnxruntime-node';
import { closeGaps, PauseLimit } from './dsp.ts';
import { prepare, Tokenizer } from './tokenizer.ts';

type Tensors = Record<string, ort.Tensor>;
export const VOICE_RATE = 24_000;
/** Samples in one step of the model: 80 ms. */
export const STEP = 1920;
const LATENT = 32;
const WIDTH = 1024;
/**
 * Steps of voice, text and speech the model can remember at once. The export reserves 1,000, and copies
 * all of it for every 80 ms of sound. That copying is most of the work, and the first thing to suffer when a
 * call keeps the computer busy. This is enough for the longest sample, the longest text and 13 seconds of
 * speech, sounds as much like the person as 512 did, and is up to twice as fast.
 */
const MEMORY = 384;
const EXPORTED_MEMORY = 1000;
export const LONGEST_REFERENCE = 14 * VOICE_RATE;
/** What the makers of the model recommend. More of it sounds livelier, but also rougher. */
const RANDOMNESS = 0.3;
/**
 * Turning several steps into sound at once is nearly twice as fast, and a quarter of a second in hand at the
 * start means the listener never catches up with the speaker.
 */
const GROUP = 3;
/** The longest piece of text to say in one go. */
const LONGEST_TEXT = 40;

/**
 * This export cuts every recording to the length it was exported with: the number 24,960 (just over a
 * second) sits in the graph where the recording's own length belongs. The copy then hears one second of
 * somebody and guesses the rest. The number occurs exactly once, so it can be set to the right length.
 */
const BAKED_LENGTH = 24_960n;

/** Somebody's voice, ready to speak: the model's memory after it has listened to them. */
export interface PrimedVoice {
  state: Tensors;
  steps: number;
}

/**
 * Kyutai's Pocket TTS (https://arxiv.org/abs/2509.06926) on ONNX Runtime: 100 million parameters, fast enough
 * for live speech on an ordinary processor, and able to copy a voice from a recording without training.
 */
export class PocketModel {
  private constructor(
    private readonly folder: string,
    private readonly tokenizer: Tokenizer,
    private readonly text: ort.InferenceSession,
    private readonly main: ort.InferenceSession,
    private readonly flow: ort.InferenceSession,
    private readonly decoder: ort.InferenceSession,
  ) {}

  static async load(folder: string): Promise<PocketModel> {
    const json = async (f: string) => JSON.parse(await readFile(path.join(folder, f), 'utf8'));
    // One thread: the steps are too small to share, and waiting for each other costs more than it saves.
    const options = { intraOpNumThreads: 1, interOpNumThreads: 1, logSeverityLevel: 3 } as const;
    const open = async (f: string, edit?: (graph: Buffer) => void) => {
      const graph = await readFile(path.join(folder, f));
      edit?.(graph);
      return ort.InferenceSession.create(graph, options);
    };
    const [vocabulary, scores, text, main, flow, decoder] = await Promise.all([
      json('vocab.json'),
      json('token_scores.json'),
      open('text_conditioner.onnx'),
      open('lm_main.int8.onnx', resizeMemory),
      open('lm_flow.int8.onnx'),
      open('decoder.int8.onnx'),
    ]);
    return new PocketModel(folder, new Tokenizer(vocabulary, scores), text, main, flow, decoder);
  }

  /** Listens to a recording (24 kHz). The encoder is large and only needed here, so it is not kept. */
  async listen(sample: Float32Array): Promise<PrimedVoice> {
    const recording = closeGaps(sample, VOICE_RATE);
    const length = Math.floor(Math.min(recording.length, LONGEST_REFERENCE) / STEP) * STEP;
    if (length < VOICE_RATE) throw new Error('The recording is too short');
    const graph = await readFile(path.join(this.folder, 'encoder.onnx'));
    const baked = Buffer.alloc(8);
    baked.writeBigInt64LE(BAKED_LENGTH);
    const at = graph.indexOf(baked);
    // A repaired export has nothing to repair.
    if (at >= 0) graph.writeBigInt64LE(BigInt(length), at);
    const encoder = await ort.InferenceSession.create(graph, { intraOpNumThreads: 2, logSeverityLevel: 3 });
    try {
      const audio = new ort.Tensor('float32', recording.slice(0, length), [1, 1, length]);
      const { latents } = (await encoder.run({ audio })) as { latents: ort.Tensor };
      const steps = latents.dims[1] as number;
      if (steps !== length / STEP) throw new Error('The voice encoder did not read the whole recording');
      return this.prime(latents);
    } finally {
      await encoder.release();
    }
  }

  private async prime(conditioning: ort.Tensor): Promise<PrimedVoice> {
    const { state } = await this.step(emptyLatent(), conditioning, initial(this.main, 2));
    return { state, steps: conditioning.dims[1] as number };
  }

  /** Says a sentence, handing over the sound while the rest is still being worked out. */
  async *speak(voice: PrimedVoice, sentence: string, signal?: AbortSignal): AsyncGenerator<Float32Array> {
    const limit = new PauseLimit(VOICE_RATE);
    for (const piece of this.pieces(sentence)) {
      for await (const sound of this.say(voice, piece, signal)) {
        const spoken = limit.push(sound);
        if (spoken.length > 0) yield spoken;
      }
    }
  }

  /** Cuts very long sentences where a speaker would breathe. */
  private pieces(sentence: string): number[][] {
    const text = prepare(sentence);
    if (!text) return [];
    const ids = this.tokenizer.encode(text);
    if (ids.length <= LONGEST_TEXT) return [ids];
    const middle = text.length / 2;
    const cuts = [...text.matchAll(/[,;:]\s|\s(?=and |but |because |so |which )/g)].map((m) => m.index + 1);
    const spaces = [...text.matchAll(/\s/g)].map((m) => m.index);
    const near = (at: number[]) =>
      at
        .filter((i) => i > text.length * 0.2 && i < text.length * 0.8)
        .sort((a, b) => Math.abs(a - middle) - Math.abs(b - middle))[0];
    const cut = near(cuts) ?? near(spaces);
    if (cut === undefined) return [ids.slice(0, LONGEST_TEXT)];
    return [...this.pieces(text.slice(0, cut).replace(/[,;:\s]+$/, '')), ...this.pieces(text.slice(cut))];
  }

  private async *say(voice: PrimedVoice, ids: number[], signal?: AbortSignal): AsyncGenerator<Float32Array> {
    const { embeddings } = (await this.text.run({
      token_ids: new ort.Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]),
    })) as { embeddings: ort.Tensor };
    let { state } = await this.step(emptyLatent(), embeddings, voice.state);
    const nothing = new ort.Tensor('float32', new Float32Array(0), [1, 0, WIDTH]);
    let sound = initial(this.decoder, 1);
    let previous: ort.Tensor = new ort.Tensor('float32', new Float32Array(LATENT).fill(Number.NaN), [1, 1, LATENT]);
    // About three times as long as anybody would take. Without a limit a confused model could mumble on.
    const limit = Math.min(MEMORY - voice.steps - ids.length - 4, 30 + ids.length * 9);
    let ending: number | null = null;
    let waiting: Float32Array[] = [];
    const names = this.decoder.outputNames;
    const decode = async () => {
      const latent = new ort.Tensor('float32', new Float32Array(LATENT * waiting.length), [1, waiting.length, LATENT]);
      waiting.forEach((l, i) => {
        (latent.data as Float32Array).set(l, i * LATENT);
      });
      waiting = [];
      const decoded = await this.decoder.run({ latent, ...sound });
      sound = Object.fromEntries(names.slice(1).map((name, i) => [`state_${i}`, decoded[name] as ort.Tensor]));
      return (decoded[names[0] as string] as ort.Tensor).data as Float32Array;
    };

    // Sound is made while the next steps are already being worked out, on another core.
    let making: Promise<Float32Array> | null = null;
    let made: Float32Array | null = null;
    const make = () => {
      made = null;
      making = decode().then((sound) => {
        made = sound;
        return sound;
      });
      // Whoever waits for it gets the error. Nobody may, if somebody interrupts.
      making.catch(() => {});
    };

    for (let n = 0; n < limit && !signal?.aborted; n++) {
      const out = await this.step(previous, nothing, state);
      state = out.state;
      if (ending === null && out.end > -4) ending = n;
      if (ending !== null && n >= ending + 3) break;
      previous = await this.draw(out.conditioning);
      waiting.push(previous.data as Float32Array);
      if (made) {
        yield made;
        made = making = null;
      }
      if (waiting.length < GROUP) continue;
      if (making) yield await making;
      make();
    }
    if (making) yield await making;
    if (waiting.length > 0 && !signal?.aborted) yield await decode();
  }

  private async step(sequence: ort.Tensor, embeddings: ort.Tensor, state: Tensors) {
    const names = this.main.outputNames;
    const out = await this.main.run({ sequence, text_embeddings: embeddings, ...state });
    return {
      conditioning: out[names[0] as string] as ort.Tensor,
      end: ((out[names[1] as string] as ort.Tensor).data as Float32Array)[0] as number,
      state: Object.fromEntries(names.slice(2).map((name, i) => [`state_${i}`, out[name] as ort.Tensor])),
    };
  }

  /** From noise to the next 80 ms of sound. */
  private async draw(conditioning: ort.Tensor): Promise<ort.Tensor> {
    // More steps cost time and make no difference that could be measured.
    const STEPS = 1;
    const at = (v: number) => new ort.Tensor('float32', Float32Array.of(v), [1, 1]);
    const x = Float32Array.from({ length: LATENT }, () => gaussian() * Math.sqrt(RANDOMNESS));
    for (let i = 0; i < STEPS; i++) {
      const { flow_dir } = await this.flow.run({
        c: conditioning,
        s: at(i / STEPS),
        t: at((i + 1) / STEPS),
        x: new ort.Tensor('float32', x.slice(), [1, LATENT]),
      });
      const move = (flow_dir as ort.Tensor).data as Float32Array;
      for (let k = 0; k < LATENT; k++) (x[k] as number) += (move[k] as number) / STEPS;
    }
    return new ort.Tensor('float32', x, [1, 1, LATENT]);
  }

  async release(): Promise<void> {
    await Promise.all([this.text, this.main, this.flow, this.decoder].map((s) => s.release()));
  }
}

/** Shapes are written into the file as one-byte tags and a two-byte number, so a new size fits in place. */
function resizeMemory(graph: Buffer): void {
  const size = (n: number) => Buffer.from([0x0a, 0x03, 0x08, (n & 0x7f) | 0x80, n >> 7]);
  const [from, to] = [size(EXPORTED_MEMORY), size(MEMORY)];
  for (let at = graph.indexOf(from); at >= 0; at = graph.indexOf(from, at + to.length)) to.copy(graph, at);
}

const emptyLatent = () => new ort.Tensor('float32', new Float32Array(0), [1, 0, LATENT]);

function gaussian(): number {
  return Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
}

/** An empty memory: zeros, and `true` for "this is the beginning". */
function initial(session: ort.InferenceSession, skip: number): Tensors {
  const out: Tensors = {};
  for (const meta of session.inputMetadata.slice(skip)) {
    if (!meta.isTensor) continue;
    const dims = meta.shape.map((d) => (typeof d === 'number' ? d : 0));
    const size = dims.reduce((a, b) => a * b, 1);
    out[meta.name] =
      meta.type === 'bool'
        ? new ort.Tensor('bool', new Uint8Array(size).fill(1), dims)
        : meta.type === 'int64'
          ? new ort.Tensor('int64', new BigInt64Array(size), dims)
          : new ort.Tensor('float32', new Float32Array(size), dims);
  }
  return out;
}
