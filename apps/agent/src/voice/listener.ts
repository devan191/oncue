import { concat } from '../audio/pcm.ts';
import { type Clarity, clarity, toFloat, toInt16, trim } from './dsp.ts';
import { VOICE_RATE } from './pocket.ts';

export interface Moment {
  audio: Int16Array;
  seconds: number;
  quality: number;
}

const MIN_SECONDS = 2;
const MAX_SECONDS = 12;
const KEEP = 6;
const CLEAR_ENOUGH = 0.45;
/** Speech is noticed a little after it starts. */
const LEAD_MS = 350;
const TAIL_MS = 120;

/**
 * Listens for the clearest moments of one person in a call, who has agreed to it. Only whole stretches in
 * which nobody else made a sound are kept, only a handful, and only in memory until the call is over.
 */
export class VoiceListener {
  private readonly recent: Array<{ at: number; samples: Int16Array }> = [];
  private startedAt: number | null = null;
  private spoilt = false;
  private best: Moment[] = [];

  hear(samples: Int16Array, at: number): void {
    this.recent.push({ at, samples });
    const keepFrom = at - (MAX_SECONDS + 2) * 1000;
    while (this.recent[0] && this.recent[0].at < keepFrom) this.recent.shift();
  }

  started(at: number, alone: boolean): void {
    this.startedAt = at;
    this.spoilt = !alone;
  }
  /** Somebody else made a sound: the microphone may have picked it up. */
  disturbed(): void {
    this.spoilt = true;
  }

  ended(lastVoiceAt: number): void {
    const from = this.startedAt;
    this.startedAt = null;
    if (from === null || this.spoilt) return;
    const start = Math.max(from - LEAD_MS, lastVoiceAt - MAX_SECONDS * 1000);
    const parts = this.recent.filter((c) => c.at >= start && c.at <= lastVoiceAt + TAIL_MS);
    const sound = trim(toFloat(concat(parts.map((c) => c.samples))), VOICE_RATE);
    const how: Clarity = clarity(sound, VOICE_RATE);
    if (how.seconds < MIN_SECONDS || how.score < CLEAR_ENOUGH) return;
    this.best.push({ audio: toInt16(sound), seconds: how.seconds, quality: how.score });
    this.best.sort((a, b) => worth(b) - worth(a));
    this.best.length = Math.min(this.best.length, KEEP);
  }

  /** Hands the moments over and forgets them. */
  take(): Moment[] {
    const out = this.best;
    this.best = [];
    this.recent.length = 0;
    return out;
  }
}

/** Longer stretches carry more of how somebody talks: rhythm, pauses, the rise at the end of a question. */
const worth = (m: Moment) => m.quality * Math.min(1, m.seconds / 5);
