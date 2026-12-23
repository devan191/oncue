import { backdropImage } from './backdrops';
import { currentFinder, giveUpFine, loadFinder, type Outline, type Picture } from './finder';
import { FILTERS, type Look, needsPerson, PROMPT_MS } from './look';
import { FINAL, LENS, ROOM, SMOOTH, VERTEX } from './shaders';

type Surface = OffscreenCanvas | HTMLCanvasElement;
interface Target {
  texture: WebGLTexture;
  buffer: WebGLFramebuffer;
}
/** Size of the copy that is measured for light. */
const LIGHT_W = 64;
const LIGHT_H = 36;

/** Draws camera pictures the way a Look asks for, on the graphics card. */
export class EffectsEngine {
  private readonly gl: WebGL2RenderingContext;
  private readonly roomProgram: Program;
  private readonly lensProgram: Program;
  private readonly smoothProgram: Program;
  private readonly finalProgram: Program;
  /** Whether the graphics card can keep light in more than 256 steps. Without that, dark rooms get bands. */
  private readonly deep: boolean;
  private readonly picture: WebGLTexture;
  private readonly person: WebGLTexture;
  private readonly backdrop: WebGLTexture;
  private small: [Target, Target, Target] | null = null;
  private smallSize = '';
  private readonly sample: OffscreenCanvasRenderingContext2D;
  /** The outline in use, evened out over time. */
  private mask = new Float32Array(0);
  private maskBytes = new Uint8Array(0);
  private maskWidth = 0;
  private maskHeight = 0;
  private soft = false;
  private hasMask = false;
  private looking: Promise<void> | null = null;
  private frameNumber = 0;
  private slowFor = 0;
  private gain = 1;
  private light = 1;
  private frame = { x: 0, y: 0, w: 1 };
  private wanted = { x: 0, y: 0, w: 1 };
  private face: [number, number] = [0.5, 0.55];
  private shownBackdrop = '';
  private backdropAspect = 16 / 9;
  private look: Look;
  /** The graphics card has translated all programs. Drawing earlier would hold up the page until it has. */
  private readonly ready: Promise<unknown>;

  constructor(
    private readonly surface: Surface,
    look: Look,
  ) {
    const gl = surface.getContext('webgl2', {
      alpha: false,
      antialias: false,
      premultipliedAlpha: false,
      // The picture is read after drawing, to be sent.
      preserveDrawingBuffer: true,
    }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('This browser cannot draw video effects');
    this.gl = gl;
    this.look = look;
    const corners = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, corners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    this.roomProgram = new Program(gl, VERTEX, ROOM);
    this.lensProgram = new Program(gl, VERTEX, LENS);
    this.smoothProgram = new Program(gl, VERTEX, SMOOTH);
    this.deep = Boolean(gl.getExtension('EXT_color_buffer_float') ?? gl.getExtension('EXT_color_buffer_half_float'));
    this.finalProgram = new Program(gl, VERTEX, FINAL);
    const programs = [this.roomProgram, this.lensProgram, this.smoothProgram, this.finalProgram];
    this.ready = Promise.all(programs.map((p) => p.ready()));
    // Whoever sets a look hears about a failure. Nobody has to.
    this.ready.catch(() => {});
    this.picture = this.texture();
    this.person = this.texture();
    this.backdrop = this.texture();
    gl.bindTexture(gl.TEXTURE_2D, this.backdrop);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([40, 40, 44, 255]));
    this.sample = new OffscreenCanvas(LIGHT_W, LIGHT_H).getContext('2d', {
      willReadFrequently: true,
    }) as OffscreenCanvasRenderingContext2D;
  }

  /** Loads what the look needs, then switches to it. Until then the old look stays, so nothing flashes by. */
  async setLook(look: Look): Promise<void> {
    await this.ready;
    if (needsPerson(look)) await loadFinder();
    if (look.background.startsWith('image:') && look.background !== this.shownBackdrop) {
      const image = await backdropImage(look.background.slice(6), this.surface.width);
      const { gl } = this;
      gl.bindTexture(gl.TEXTURE_2D, this.backdrop);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      this.backdropAspect = image.width / image.height;
      this.shownBackdrop = look.background;
      image.close();
    }
    this.look = look;
  }

  /**
   * Finds the person in a picture that is about to be drawn. If that is quick enough, the picture waits for
   * its own outline, so nothing trails behind a moving hand. Returns how long it waited without working.
   */
  async see(source: Picture, width: number, height: number): Promise<number> {
    if (!needsPerson(this.look)) return 0;
    const finder = await currentFinder();
    this.slowFor = finder.soft && finder.cost > PROMPT_MS * 2.5 ? this.slowFor + 1 : 0;
    if (this.slowFor > 90) giveUpFine('this computer has too much to do');
    this.looking ??= (async () => {
      try {
        this.keep(await finder.find(source, width, height));
      } catch (e) {
        if (finder.soft) giveUpFine(String(e));
        throw e;
      } finally {
        this.looking = null;
      }
    })();
    if (this.hasMask && finder.cost > PROMPT_MS * 1.25) {
      this.looking.catch(() => {});
      return 0;
    }
    const started = performance.now();
    await this.looking;
    return performance.now() - started;
  }

  draw(source: Picture, width: number, height: number): void {
    const { gl, look, surface } = this;
    if (surface.width !== width || surface.height !== height) {
      surface.width = width;
      surface.height = height;
    }
    this.frameNumber++;
    this.follow(source);

    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.bindTexture(gl.TEXTURE_2D, this.picture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source as TexImageSource);

    const background = look.background === 'none' ? 0 : look.background === 'blur' ? 1 : 2;
    const strength = look.blur / 100;
    const [room, blurred] =
      background > 0 ? this.room(width, height, background === 1, strength) : [this.picture, this.picture];

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    const p = this.finalProgram.use();
    p.sampler('picture', 0, this.picture);
    p.sampler('person', 1, this.person);
    p.sampler('blurred', 2, blurred);
    p.sampler('backdrop', 3, this.backdrop);
    p.sampler('room', 4, room);
    gl.uniform2f(p.at('edge'), ...this.edge);
    gl.uniform1f(p.at('power'), this.power);
    gl.uniform2f(p.at('pixel'), 1 / width, 1 / height);
    const f = this.frame;
    gl.uniform4f(p.at('frame'), f.x, f.y, f.w, f.w);
    // Like object-fit: cover. Upside down, because browsers do not turn an ImageBitmap over while loading it.
    const ratio = width / height / this.backdropAspect;
    const [fw, fh] = ratio > 1 ? [1, 1 / ratio] : [ratio, 1];
    gl.uniform4f(p.at('fit'), (1 - fw) / 2, (1 + fh) / 2, fw, -fh);
    gl.uniform1i(p.at('background'), background);
    gl.uniform1f(p.at('blurMix'), Math.min(1, 0.4 + strength * 6));
    gl.uniform1f(p.at('touchUp'), look.touchUp / 100);
    gl.uniform1f(p.at('gain'), this.gain * 2 ** (look.brightness / 50));
    gl.uniform1f(p.at('portrait'), look.portraitLight / 100);
    gl.uniform2f(p.at('face'), ...this.face);
    const g = FILTERS[look.filter] ?? FILTERS.none;
    gl.uniform3f(p.at('tint'), ...g.tint);
    gl.uniform1f(p.at('saturation'), g.saturation);
    gl.uniform1f(p.at('contrast'), g.contrast);
    gl.uniform1f(p.at('lift'), g.lift);
    gl.uniform1f(p.at('vignette'), g.vignette);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  destroy(): void {
    // Browsers allow only a few of these at a time.
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }

  /** What is inside and what is outside. The fine outline says how much, the light one only how sure it is. */
  private get edge(): [number, number] {
    return this.soft ? [0.06, 0.94] : [0.38, 0.84];
  }
  private get power(): number {
    return this.deep ? 2.2 : 1;
  }

  /** Brightness and framing, moving slowly towards what was last measured. */
  private follow(source: Picture): void {
    const { look } = this;
    if (look.lowLight && this.frameNumber % 10 === 1) {
      this.sample.drawImage(source as CanvasImageSource, 0, 0, LIGHT_W, LIGHT_H);
      this.measureLight();
    }
    const target = look.lowLight ? this.light : 1;
    this.gain += (target - this.gain) * 0.06;
    const to = look.framing && this.hasMask ? this.wanted : { x: 0, y: 0, w: 1 };
    // Slow on purpose: a camera operator, not a bouncing ball.
    for (const k of ['x', 'y', 'w'] as const) this.frame[k] += (to[k] - this.frame[k]) * 0.055;
  }

  /** Takes over a new outline. */
  private keep(found: Outline): void {
    const { width, height, data } = found;
    if (this.maskWidth !== width || this.maskHeight !== height || this.soft !== found.soft) {
      this.mask = new Float32Array(width * height);
      this.maskBytes = new Uint8Array(width * height);
      this.maskWidth = width;
      this.maskHeight = height;
      this.soft = found.soft;
      this.hasMask = false;
    }
    const { mask, maskBytes } = this;
    let left = width;
    let right = 0;
    let top = height;
    let sumX = 0;
    let sumY = 0;
    let count = 0;
    let i = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++, i++) {
        const old = mask[i] as number;
        const next = data[i] as number;
        const change = Math.abs(next - old);
        // Follow big changes at once and even out small ones, which are flicker and not movement.
        const v = this.hasMask ? old + (next - old) * Math.min(1, 0.35 + change * 3) : next;
        mask[i] = v;
        maskBytes[i] = v * 255;
        if (v > 0.6) {
          if (x < left) left = x;
          if (x > right) right = x;
          if (y < top) top = y;
          sumX += x;
          sumY += y;
          count++;
        }
      }
    }
    this.hasMask = true;
    const { gl } = this;
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.bindTexture(gl.TEXTURE_2D, this.person);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, width, height, 0, gl.RED, gl.UNSIGNED_BYTE, maskBytes);

    if (count < width * height * 0.03) {
      this.wanted = { x: 0, y: 0, w: 1 };
      return;
    }
    // Everything from here on counts from the bottom, like the graphics card does.
    const middle = sumX / count / width;
    const head = 1 - top / height;
    this.face = [middle, (head + (1 - sumY / count / height)) / 2];
    const w = Math.min(1, Math.max(0.55, Math.min(1, ((right - left) / width) * 1.35)));
    const within = (v: number) => Math.min(1 - w, Math.max(0, v));
    // A little air above the head.
    const next = { x: within(middle - w / 2), y: within(head + 0.1 * w - w), w };
    const moved =
      Math.abs(next.x - this.wanted.x) + Math.abs(next.y - this.wanted.y) + Math.abs(next.w - this.wanted.w);
    // Small movements are ignored, or the picture would sway with every nod.
    if (moved > 0.07) this.wanted = next;
  }

  private measureLight(): void {
    const { data } = this.sample.getImageData(0, 0, LIGHT_W, LIGHT_H);
    let sum = 0;
    let weight = 0;
    for (let y = 0; y < LIGHT_H; y++) {
      for (let x = 0; x < LIGHT_W; x++) {
        const u = (x + 0.5) / LIGHT_W;
        const v = (y + 0.5) / LIGHT_H;
        const at = Math.floor(v * this.maskHeight) * this.maskWidth + Math.floor(u * this.maskWidth);
        // The face matters, a bright window behind it does not.
        const w = this.hasMask ? (this.mask[at] as number) : Math.abs(u - 0.5) < 0.25 ? 1 : 0.15;
        const j = (y * LIGHT_W + x) * 4;
        sum += w * (0.2126 * (data[j] as number) + 0.7152 * (data[j + 1] as number) + 0.0722 * (data[j + 2] as number));
        weight += w;
      }
    }
    if (weight === 0) return;
    const mean = Math.min(0.95, Math.max(0.02, sum / weight / 255));
    // The curve that lifts this average to a comfortable 0.46. A bright picture is left alone.
    this.light = mean > 0.44 ? 1 : Math.min(2.3, Math.log(mean) / Math.log(0.46));
  }

  /** The room without the person, and the same out of focus. */
  private room(width: number, height: number, blur: boolean, strength: number): [WebGLTexture, WebGLTexture] {
    const { gl } = this;
    const w = Math.round(width / 4);
    const h = Math.round(height / 4);
    if (!this.small || this.smallSize !== `${w}x${h}`) {
      for (const t of this.small ?? []) {
        gl.deleteTexture(t.texture);
        gl.deleteFramebuffer(t.buffer);
      }
      this.small = [this.target(w, h), this.target(w, h), this.target(w, h)];
      this.smallSize = `${w}x${h}`;
    }
    const [room, lens, smooth] = this.small;
    gl.viewport(0, 0, w, h);
    const into = (t: Target) => gl.bindFramebuffer(gl.FRAMEBUFFER, t.buffer);

    const first = this.roomProgram.use();
    into(room);
    first.sampler('picture', 0, this.picture);
    first.sampler('person', 1, this.person);
    gl.uniform2f(first.at('pixel'), 1 / width, 1 / height);
    gl.uniform2f(first.at('edge'), ...this.edge);
    gl.uniform1f(first.at('power'), this.power);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindTexture(gl.TEXTURE_2D, room.texture);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    if (!blur) return [room.texture, room.texture];

    const second = this.lensProgram.use();
    into(lens);
    second.sampler('room', 0, room.texture);
    gl.uniform2f(second.at('pixel'), 1 / w, 1 / h);
    gl.uniform1f(second.at('radius'), h * (0.004 + 0.16 * strength));
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    const third = this.smoothProgram.use();
    into(smooth);
    third.sampler('room', 0, lens.texture);
    gl.uniform2f(third.at('pixel'), 1 / w, 1 / h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return [room.texture, smooth.texture];
  }

  private texture(): WebGLTexture {
    const { gl } = this;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE);
    for (const f of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, f, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    return t;
  }
  private target(w: number, h: number): Target {
    const { gl } = this;
    const texture = this.texture();
    if (this.deep) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const buffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    return { texture, buffer };
  }
}

class Program {
  private readonly program: WebGLProgram;
  private readonly places = new Map<string, WebGLUniformLocation | null>();

  constructor(
    private readonly gl: WebGL2RenderingContext,
    vertex: string,
    fragment: string,
  ) {
    const program = gl.createProgram();
    for (const [type, code] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl.createShader(type) as WebGLShader;
      gl.shaderSource(shader, code);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.bindAttribLocation(program, 0, 'at');
    gl.linkProgram(program);
    this.program = program;
  }
  /** Asks now and then instead of waiting, because waiting for a graphics card stops everything else. */
  async ready(): Promise<void> {
    const { gl, program } = this;
    const parallel = gl.getExtension('KHR_parallel_shader_compile');
    while (parallel && !gl.isContextLost() && !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)) {
      await new Promise((r) => setTimeout(r, 8));
    }
    if (gl.getProgramParameter(program, gl.LINK_STATUS) || gl.isContextLost()) return;
    const logs = (gl.getAttachedShaders(program) ?? []).map((s) => gl.getShaderInfoLog(s));
    throw new Error(`Video effects: ${[...logs, gl.getProgramInfoLog(program)].filter(Boolean).join(' ')}`);
  }
  use(): this {
    const { gl } = this;
    // biome-ignore lint/correctness/useHookAtTopLevel: WebGL's useProgram, not a React hook
    gl.useProgram(this.program);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    return this;
  }
  at(name: string): WebGLUniformLocation | null {
    if (!this.places.has(name)) this.places.set(name, this.gl.getUniformLocation(this.program, name));
    return this.places.get(name) ?? null;
  }
  sampler(name: string, unit: number, texture: WebGLTexture): void {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(this.at(name), unit);
    gl.activeTexture(gl.TEXTURE0);
  }
}
