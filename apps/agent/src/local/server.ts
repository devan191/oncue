import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { promisify } from 'node:util';
import { INPUT_RATE, msToSamples, wav } from '../audio/pcm.ts';
import { ProviderError } from '../providers/types.ts';
import type { Installed } from './install.ts';

/** People talking at once. More have to wait a few hundred milliseconds. */
const SLOTS = 2;
/** Tokens for one: half a minute of sound is about 400, the names a few hundred, the answer the rest. */
const ROOM = 2048;
const START_MS = 180_000;
const RESTARTS_MS = [2000, 15_000, 60_000, 300_000, 900_000];

/**
 * Between the agent and the program. Its input closes when the agent is gone, however that happened, and it takes
 * the program down with it. Otherwise a crash would leave gigabytes of graphics memory taken.
 */
const KEEPER = `
const [program, ...args] = process.argv.slice(1);
const child = require('node:child_process').spawn(program, args, { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });
const stop = () => child.kill();
process.stdin.on('end', stop).on('error', stop).resume();
child.on('error', (e) => { console.error(e.message); process.exit(127); });
child.on('exit', (code) => process.exit(code ?? 1));
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => {});
`;

export interface Device {
  id: string;
  name: string;
  megabytes: number;
}

export function readDevices(listing: string): Device[] {
  return [...listing.matchAll(/^\s+(\S+): (.+) \((\d+) MiB, \d+ MiB free\)\s*$/gm)].map((m) => ({
    id: m[1] as string,
    name: m[2] as string,
    megabytes: Number(m[3]),
  }));
}

/** Laptops have a second, slow graphics chip that claims half of the main memory as its own. */
export function bestDevice(devices: Device[]): Device | null {
  const rank = ({ name }: Device) =>
    /nvidia|geforce|rtx|quadro/i.test(name)
      ? 3
      : /radeon (rx|pro)|\barc\b|apple/i.test(name)
        ? 2
        : /llvmpipe/i.test(name)
          ? 0
          : 1;
  return [...devices].sort((a, b) => rank(b) - rank(a) || b.megabytes - a.megabytes).find((d) => rank(d) > 0) ?? null;
}

export async function listDevices(program: string): Promise<Device[]> {
  try {
    const { stdout, stderr } = await promisify(execFile)(program, ['--list-devices'], {
      timeout: 60_000,
      windowsHide: true,
    });
    return readDevices(stdout + stderr);
  } catch (e) {
    const { code, message, stderr = '' } = e as { code?: number | string; message: string; stderr?: string };
    throw new Error(whyItStopped(typeof code === 'number' ? code : null, stderr || message));
  }
}

export function whyItStopped(code: number | null, output: string): string {
  // Windows: a library is missing. These two come from Microsoft and nearly every computer has them.
  if (code === 0xc0000135) {
    return 'Windows is missing the Visual C++ runtime. Install https://aka.ms/vs/17/release/vc_redist.x64.exe and try again';
  }
  if (/out ?of ?(device|host)? ?memory|failed to allocate|unable to allocate/i.test(output)) {
    return 'not enough free graphics memory. Close games and other programs that use the graphics card';
  }
  const last = output.trim().split('\n').at(-1)?.trim();
  return `it stopped${code === null ? '' : ` with code ${code}`}${last ? `: ${last.slice(0, 200)}` : ''}`;
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });

/** These models sometimes get stuck and repeat themselves. People do too, but not eight times. */
export const unstick = (text: string) =>
  text.replace(/(?<![\p{L}\p{N}])(?=[^\p{L}]{0,5}\p{L})(\S.{0,60}?)(?:[\s,.!?]+\1){7,}(?![\p{L}\p{N}])/gsu, '$1');

/** Runs a speech model on this computer's graphics card, through llama.cpp's own server. */
export class LocalServer {
  private child: ChildProcess | null = null;
  private url = '';
  private key = '';
  private starting: Promise<void> | null = null;
  private restarts = 0;
  private closed = false;
  ready = false;

  constructor(
    readonly installed: Installed,
    private readonly options: {
      onProblem?: (e: Error) => void;
      /** It works again after a problem. */
      onReady?: () => void;
      /** A name such as "English". Without one it follows whatever is spoken. */
      language?: string;
      /** Extra arguments, for tests. */
      args?: string[];
    } = {},
  ) {}

  /**
   * Resolves when it can be used. Loading takes 5 to 30 seconds. If it fails, now or later, it is tried again a few
   * times by itself: perhaps a game had taken the memory.
   */
  start(): Promise<void> {
    this.starting ??= this.launch().catch((e) => {
      this.again();
      throw e;
    });
    return this.starting;
  }

  private again(): void {
    const wait = RESTARTS_MS[this.restarts++];
    if (this.closed || wait === undefined) return;
    setTimeout(() => {
      if (this.closed) return;
      this.launch().then(
        () => this.options.onReady?.(),
        (e) => {
          this.options.onProblem?.(e);
          this.again();
        },
      );
    }, wait).unref();
  }

  private async launch(): Promise<void> {
    const { program, model, ears } = this.installed;
    const device = bestDevice(await listDevices(program));
    const port = await freePort();
    if (this.closed) throw new Error('closed');
    this.url = `http://127.0.0.1:${port}`;
    // Any web page can send requests to this computer. Only the agent knows this.
    this.key = randomBytes(24).toString('hex');
    const args = [
      ...['--model', model, '--mmproj', ears],
      ...['--host', '127.0.0.1', '--port', String(port)],
      ...['--parallel', String(SLOTS), '--ctx-size', String(SLOTS * ROOM), '--no-ui'],
      ...(device ? ['--device', device.id, '--gpu-layers', '999'] : []),
      ...(this.options.args ?? []),
    ];
    const child = spawn(process.execPath, ['-e', KEEPER, '--', program, ...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, LLAMA_API_KEY: this.key },
      windowsHide: true,
    });
    this.child = child;
    child.stdin?.on('error', () => {});
    let output = '';
    for (const s of [child.stdout, child.stderr]) {
      s?.setEncoding('utf8').on('data', (d: string) => {
        output = (output + d).slice(-4000);
      });
    }
    const stopped = new Promise<Error>((resolve) => {
      child.once('error', (e) => resolve(e));
      child.once('exit', (code) => resolve(new Error(whyItStopped(code, output))));
    });
    const state: { gone?: Error } = {};
    void stopped.then((e) => {
      state.gone = e;
      this.lost(child, e);
    });

    const deadline = performance.now() + START_MS;
    for (;;) {
      if (state.gone) throw state.gone;
      const up = await fetch(`${this.url}/health`, { signal: AbortSignal.timeout(2000) }).then(
        (r) => r.ok,
        () => false,
      );
      if (up) break;
      if (performance.now() > deadline) {
        this.stop(child);
        throw new Error('it took too long to load');
      }
      await Promise.race([stopped, new Promise((r) => setTimeout(r, 150))]);
    }
    // The first request prepares the graphics card, which can take seconds. Nobody should wait for that in a call.
    await this.ask(new Int16Array(msToSamples(2000, INPUT_RATE)), '', AbortSignal.timeout(START_MS));
    this.ready = true;
  }

  private lost(child: ChildProcess, e: Error): void {
    if (this.child !== child) return;
    this.child = null;
    const worked = this.ready;
    this.ready = false;
    // Before that, `launch` reports it.
    if (!worked || this.closed) return;
    this.options.onProblem?.(e);
    this.again();
  }

  private stop(child: ChildProcess | null): void {
    child?.stdin?.end();
  }

  /** What was said in this sound. `about` helps with names. */
  async ask(audio: Int16Array, about: string, signal: AbortSignal): Promise<string> {
    const seconds = audio.length / INPUT_RATE;
    let res: Response;
    try {
      res = await fetch(`${this.url}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.key}` },
        body: JSON.stringify({
          messages: [
            // The names belong here. Next to the sound, the model takes them for something that was said.
            { role: 'system', content: about },
            {
              role: 'user',
              content: [
                {
                  type: 'input_audio',
                  input_audio: { data: Buffer.from(wav(audio, INPUT_RATE)).toString('base64'), format: 'wav' },
                },
              ],
            },
            ...(this.options.language
              ? [{ role: 'assistant', content: `language ${this.options.language}<asr_text>` }]
              : []),
          ],
          temperature: 0,
          max_tokens: Math.round(40 + 16 * seconds),
        }),
        signal,
      });
    } catch (e) {
      if (signal.aborted) throw signal.reason;
      throw new ProviderError('local model', (e as Error).message, 503);
    }
    if (!res.ok) throw new ProviderError('local model', (await res.text()).slice(0, 200), res.status);
    const body = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return unstick(body.choices?.[0]?.message?.content?.trim() ?? '');
  }

  close(): void {
    this.closed = true;
    this.ready = false;
    this.stop(this.child);
  }
}
