import { useSyncExternalStore } from 'react';
import { load, save } from '../prefs';
import { getSettings, onSettings, type Settings } from '../settings';
import type { FineAnswer, Found, Reply, Request, Verdict } from './outline.worker';

/** Not ImageBitmap: browsers leave those upside down. */
export type Picture = VideoFrame | OffscreenCanvas | HTMLCanvasElement;

/** Where the person is, 0 to 1 for every point, row by row from the top. */
export interface Outline extends Found {
  /** Values in between mean "partly": hair, glasses. Otherwise they only mean "not sure". */
  soft: boolean;
}

/** Time for the page to settle after a click, before the graphics card gets its examination. */
const SETTLE_MS = 1200;

/** A network in a worker, with questions and answers matched by number. */
class Finder {
  private readonly worker = new Worker(new URL('./outline.worker.ts', import.meta.url), { type: 'module' });
  private readonly waiting = new Map<number, { done: (v: unknown) => void; failed: (e: Error) => void }>();
  private count = 0;
  /** Milliseconds one outline takes, on average, there and back. */
  cost = 0;
  /** A stopped worker never answers, so nobody may wait for one. */
  stopped = false;
  /** Called when the worker breaks down by itself. */
  onBreakdown: () => void = () => {};

  /** `soft` is also what tells the fine one from the light one. */
  constructor(readonly soft: boolean) {
    this.worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      const asked = this.waiting.get(data.id);
      this.waiting.delete(data.id);
      if ('error' in data) asked?.failed(new Error(data.error));
      else asked?.done(data.value);
    };
    this.worker.onerror = (e) => {
      this.stop(e.message || 'The outline worker stopped');
      this.onBreakdown();
    };
  }

  ask<T>(request: Request, transfer: Transferable[] = []): Promise<T> {
    if (this.stopped) return Promise.reject(new Error('The outline worker stopped'));
    const id = ++this.count;
    return new Promise<T>((done, failed) => {
      this.waiting.set(id, { done: done as (v: unknown) => void, failed });
      this.worker.postMessage({ ...request, id }, transfer);
    });
  }

  async find(source: Picture, width: number, height: number): Promise<Outline> {
    const started = performance.now();
    // Handing over a frame costs nothing. The caller still draws the original.
    const picture = source instanceof VideoFrame ? source.clone() : await createImageBitmap(source);
    const found = await this.ask<Found>({ ask: 'find', picture, width, height }, [picture]);
    this.cost += (performance.now() - started - this.cost) * 0.1;
    return { ...found, soft: this.soft };
  }

  stop(why = 'Stopped'): void {
    this.stopped = true;
    this.worker.terminate();
    for (const { failed } of this.waiting.values()) failed(new Error(why));
    this.waiting.clear();
  }
}

export type { Finder };

const REMEMBER_MS = 14 * 24 * 3_600_000;

async function findFine(wanted: Settings['outline']): Promise<Finder | null> {
  const stored = load<Verdict | null>('outline', null);
  const known = stored && stored.until > Date.now() && wanted === 'auto' ? stored : null;
  if (known && !known.way) return null;
  if (!known) await new Promise((r) => setTimeout(r, SETTLE_MS));
  const finder = new Finder(true);
  try {
    const answer = await finder.ask<FineAnswer>({ ask: 'fine', wanted, known });
    if (wanted === 'auto' && !(known && answer.way))
      save('outline', { ...answer, until: Date.now() + REMEMBER_MS } satisfies Verdict);
    if (answer.way) {
      finder.cost = answer.cost;
      return finder;
    }
  } catch (e) {
    finder.stop();
    throw e;
  }
  finder.stop();
  return null;
}

// ---------------------------------------------------------- which one now

let light: Promise<Finder> | null = null;
let fine: Finder | null = null;
let trying: Promise<void> | null = null;
let triedFor: Settings['outline'] | null = null;
const listeners = new Set<() => void>();
const tell = () => {
  for (const l of listeners) l();
};

/** Starts the light one. Also worth calling when somebody is only likely to need it soon. */
export function warmUp(): Promise<Finder> {
  light ??= (async () => {
    const finder = new Finder(false);
    // The next picture starts a new one.
    finder.onBreakdown = () => {
      light = null;
    };
    try {
      await finder.ask({ ask: 'light' });
      return finder;
    } catch (e) {
      finder.stop();
      light = null;
      throw e;
    }
  })();
  return light;
}

/** Ready as soon as the light one is. The fine one takes over by itself once it has proved itself. */
export async function loadFinder(): Promise<void> {
  await warmUp();
  tryFine();
}

function tryFine(): void {
  const { outline } = getSettings();
  if (outline === 'light' || trying || triedFor === outline || (fine && outline === 'auto')) return;
  triedFor = outline;
  trying = findFine(outline)
    .then((found) => {
      if (!found) return;
      fine?.stop();
      fine = found;
    })
    .catch((e) => console.warn('The fine outline could not start', e))
    .finally(() => {
      trying = null;
      tell();
      // The wish may have changed in the meantime.
      tryFine();
    });
  tell();
}

export async function currentFinder(): Promise<Finder> {
  if (fine && getSettings().outline !== 'light') return fine;
  return warmUp();
}

/** The fine one failed or fell behind in the middle of something. */
export function giveUpFine(why: string): void {
  // Asked for by name, it stays even when it is slow. Not when it is gone.
  if (!fine || (getSettings().outline === 'fine' && !fine.stopped)) return;
  console.info(`Fine outline: ${why}`);
  fine.stop();
  fine = null;
  save('outline', { way: null, size: 160, cost: 0, until: Date.now() + 3_600_000 } satisfies Verdict);
  tell();
}

if (typeof window !== 'undefined') {
  onSettings((now, before) => {
    if (now.outline === before.outline) return;
    if (light) tryFine();
    tell();
  });
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
const state = (): 'none' | 'trying' | 'fine' | 'light' =>
  !light ? 'none' : getSettings().outline === 'light' ? 'light' : fine ? 'fine' : trying ? 'trying' : 'light';
export const useOutline = () => useSyncExternalStore(subscribe, state, () => 'none' as const);
