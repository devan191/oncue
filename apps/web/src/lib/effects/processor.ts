import { ProcessorWrapper } from '@livekit/track-processors';
import type { LocalVideoTrack } from 'livekit-client';
import { EffectsEngine } from './engine';
import { DEFAULT_LOOK, hidesRoom, isPlain, type Look } from './look';

type Canvas = OffscreenCanvas | HTMLCanvasElement;

/** Connects the engine to a camera track: every frame goes in, the finished one comes out. */
class LookTransformer {
  transformer?: TransformStream<VideoFrame, VideoFrame>;
  /** Shows the untouched picture for a moment, to compare. Only ever used before a call. */
  bypass = false;
  private engine: EffectsEngine | null = null;
  private canvas: Canvas | null = null;
  /** No frame is worked on before this moment. */
  private restUntil = 0;

  constructor(private look: Look) {}

  async init({ outputCanvas }: { outputCanvas: Canvas }) {
    this.canvas = outputCanvas;
    this.engine = new EffectsEngine(outputCanvas, DEFAULT_LOOK);
    await this.engine.setLook(this.look);
    this.transformer = new TransformStream({ transform: (frame, controller) => this.transform(frame, controller) });
  }
  async restart(options: { outputCanvas: Canvas }) {
    this.destroy();
    await this.init(options);
  }
  destroy() {
    this.engine?.destroy();
    this.engine = null;
  }
  async update(options: { look: Look }) {
    this.look = options.look;
    await this.engine?.setLook(options.look);
  }

  async transform(frame: VideoFrame, controller: TransformStreamDefaultController<VideoFrame>) {
    try {
      if (this.bypass) return controller.enqueue(frame.clone());
      if (!this.engine || !this.canvas) return;
      const started = performance.now();
      if (started < this.restUntil) return;
      const { engine } = this;
      const waited = await engine.see(frame, frame.displayWidth, frame.displayHeight);
      // Taken away while it was looking.
      if (this.engine !== engine) return;
      engine.draw(frame, frame.displayWidth, frame.displayHeight);
      controller.enqueue(new VideoFrame(this.canvas as CanvasImageSource, { timestamp: frame.timestamp }));
      // At most about half of the time goes into pictures. A slow computer sends fewer of them, and its
      // buttons still work. A fast one is done long before the next frame and never notices.
      const done = performance.now();
      this.restUntil = done + (done - started - waited);
    } catch (e) {
      // Showing the room somebody chose to hide would be worse than a dropped picture.
      if (!hidesRoom(this.look)) controller.enqueue(frame.clone());
      console.warn('Video effects skipped a frame', e);
    } finally {
      frame.close();
    }
  }
}

class LookProcessor extends ProcessorWrapper<{ look: Look }, LookTransformer> {
  constructor(look: Look) {
    super(new LookTransformer(look), 'interject-look');
  }
}

/** Changes to one track happen one after the other, however fast the sliders move. */
const queue = new WeakMap<LocalVideoTrack, { wanted: Look; running: Promise<void> | null }>();

export function applyLook(track: LocalVideoTrack, look: Look): Promise<void> {
  const state = queue.get(track) ?? { wanted: look, running: null };
  state.wanted = look;
  queue.set(track, state);
  state.running ??= (async () => {
    try {
      let done: Look | null = null;
      while (done !== state.wanted) {
        done = state.wanted;
        await apply(track, done);
      }
    } finally {
      state.running = null;
    }
  })();
  return state.running;
}

async function apply(track: LocalVideoTrack, look: Look): Promise<void> {
  const running = track.getProcessor();
  if (running instanceof LookProcessor) {
    // Taking the processor away restarts the picture, so an empty look simply draws it as it is.
    await running.transformer.update({ look });
    return;
  }
  if (isPlain(look)) return;
  if (!ProcessorWrapper.isSupported) throw new Error('This browser cannot do video effects');
  await track.setProcessor(new LookProcessor(look) as never, true);
}

export function compare(track: LocalVideoTrack | null, untouched: boolean): void {
  const running = track?.getProcessor();
  if (running instanceof LookProcessor) running.transformer.bypass = untouched;
}

/** One untouched picture from the camera, for the filter previews. */
export async function snapshot(track: LocalVideoTrack, width: number, height: number): Promise<OffscreenCanvas | null> {
  const running = track.getProcessor();
  const raw = running instanceof LookProcessor && running.source ? running.source : track.mediaStreamTrack;
  if (raw.readyState !== 'live') return null;
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = new MediaStream([raw as MediaStreamTrack]);
  try {
    await video.play();
    if (!video.videoWidth) return null;
    const scale = Math.max(width / video.videoWidth, height / video.videoHeight);
    const w = video.videoWidth * scale;
    const h = video.videoHeight * scale;
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext('2d')?.drawImage(video, (width - w) / 2, (height - h) / 2, w, h);
    return canvas;
  } catch {
    return null;
  } finally {
    video.srcObject = null;
  }
}
