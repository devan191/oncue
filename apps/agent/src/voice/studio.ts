import { type ChildProcess, fork } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fullSpeed } from './full-speed.ts';

/** Speaks with a copied voice. */
export interface VoiceSpeaker {
  /** Learns a voice from a recording (24 kHz) and remembers it under `key`. An online service needs its words too. */
  listen(key: string, recording: Int16Array, words?: string): Promise<void>;
  /** 24 kHz sound, handed over as it is made. */
  speak(key: string, text: string, options?: { signal?: AbortSignal; onStart?: () => void }): AsyncIterable<Int16Array>;
  forget(key: string): void;
}

/** Copies voices on this computer, and can tell them apart. Tests use a stand-in. */
export interface VoiceEngine extends VoiceSpeaker {
  /** What sets this voice apart, as numbers. */
  embed(recording: Int16Array): Promise<Float32Array>;
}

export type Request =
  | { id: number; do: 'listen'; key: string; audio: Int16Array }
  | { id: number; do: 'speak'; key: string; text: string }
  | { id: number; do: 'embed'; audio: Int16Array }
  | { id: number; do: 'cancel' }
  | { id: number; do: 'forget'; key: string };
export type Answer =
  | { id: number; is: 'started' }
  | { id: number; is: 'audio'; audio: Int16Array }
  | { id: number; is: 'done'; value?: Float32Array }
  | { id: number; is: 'failed'; message: string };

export const VOICE_MODEL = 'sherpa-onnx-pocket-tts-int8-2026-01-26';
const bundled = import.meta.url.includes('/dist/');

/** Where `pnpm voice:setup` puts the models. */
export function voiceFolder(): string {
  return (
    process.env.VOICE_MODEL_PATH ??
    fileURLToPath(new URL(bundled ? '../models/voice' : '../../models/voice', import.meta.url))
  );
}
export function voiceInstalled(folder = voiceFolder()): boolean {
  return existsSync(path.join(folder, 'speaker.onnx')) && existsSync(path.join(folder, VOICE_MODEL, 'encoder.onnx'));
}

interface Waiting {
  on(answer: Answer): void;
}

/**
 * Runs the voice models in a process of their own. They keep a processor core busy for as long as somebody
 * is talking, and the call's audio must not have to wait for that. It starts when it is first needed and
 * ends after a while without work, which gives the memory back.
 */
export class VoiceStudio implements VoiceEngine {
  private child: ChildProcess | null = null;
  private next = 0;
  private readonly waiting = new Map<number, Waiting>();
  private readonly keys = new Set<string>();
  private idle: NodeJS.Timeout | null = null;

  constructor(
    private readonly folder = voiceFolder(),
    private readonly idleMs = 120_000,
  ) {}

  private process(): ChildProcess {
    if (this.child) return this.child;
    const file = fileURLToPath(new URL(bundled ? './voice-process.js' : './process.ts', import.meta.url));
    // In development this process runs through tsx, and the new one has to as well.
    const throughTsx = bundled || process.execArgv.some((a) => /^tsx$|[\\/]tsx[\\/]dist/.test(a));
    const child = fork(file, [this.folder], {
      execArgv: throughTsx ? process.execArgv : ['--import', 'tsx'],
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    this.child = child;
    void fullSpeed(child.pid);
    const gone = () => {
      if (this.child !== child) return;
      this.child = null;
      this.keys.clear();
      const left = [...this.waiting];
      this.waiting.clear();
      for (const [id, w] of left) w.on({ id, is: 'failed', message: 'The voice process stopped' });
    };
    child.on('exit', gone);
    child.on('error', gone);
    child.on('message', (a: Answer) => this.waiting.get(a.id)?.on(a));
    return child;
  }

  private send(request: Request): void {
    this.process().send(request, () => {});
  }

  private rest(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    if (this.waiting.size > 0 || this.keys.size > 0) return;
    this.idle = setTimeout(() => this.close(), this.idleMs);
    this.idle.unref();
  }

  private ask(make: (id: number) => Request): Promise<Float32Array | undefined> {
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, {
        on: (a) => {
          if (a.is !== 'done' && a.is !== 'failed') return;
          this.waiting.delete(id);
          this.rest();
          if (a.is === 'done') resolve(a.value);
          else reject(new Error(a.message));
        },
      });
      this.send(make(id));
    });
  }

  async listen(key: string, audio: Int16Array): Promise<void> {
    this.keys.add(key);
    try {
      await this.ask((id) => ({ id, do: 'listen', key, audio }));
    } catch (e) {
      this.keys.delete(key);
      throw e;
    }
  }

  async embed(audio: Int16Array): Promise<Float32Array> {
    return (await this.ask((id) => ({ id, do: 'embed', audio }))) as Float32Array;
  }

  async *speak(key: string, text: string, o: { signal?: AbortSignal; onStart?: () => void } = {}) {
    const id = ++this.next;
    const ready: Answer[] = [];
    let wake = () => {};
    this.waiting.set(id, {
      on(a) {
        if (a.is === 'started') o.onStart?.();
        else ready.push(a);
        wake();
      },
    });
    const stop = () => {
      ready.push({ id, is: 'done' });
      wake();
    };
    o.signal?.addEventListener('abort', stop, { once: true });
    let finished = false;
    try {
      this.send({ id, do: 'speak', key, text });
      while (!o.signal?.aborted) {
        const a = ready.shift();
        if (!a) {
          await new Promise<void>((r) => {
            wake = r;
            if (ready.length > 0) r();
          });
          continue;
        }
        if (a.is === 'audio') yield a.audio;
        else {
          finished = true;
          if (a.is === 'failed') throw new Error(a.message);
          return;
        }
      }
    } finally {
      o.signal?.removeEventListener('abort', stop);
      this.waiting.delete(id);
      if (this.child && (!finished || o.signal?.aborted)) this.send({ id, do: 'cancel' });
      this.rest();
    }
  }

  forget(key: string): void {
    if (!this.keys.delete(key)) return;
    if (this.child) this.send({ id: 0, do: 'forget', key });
    this.rest();
  }

  close(): void {
    if (this.idle) clearTimeout(this.idle);
    this.child?.kill();
  }
}
