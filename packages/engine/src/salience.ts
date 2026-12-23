import { contentWordCount, normalize, words } from './text.ts';
import type { Turn } from './types.ts';

/**
 * A free local filter in front of the paid "should I speak up?" model call. Most turns in a
 * meeting give the agent nothing to add, so most turns never reach the model.
 */
export interface SalienceConfig {
  /** Terms the agent knows something about, taken from its brief. */
  watchTerms: string[];
  minIntervalMs: number;
  threshold: number;
}

const CLAIM = /\b(\d+|monday|tuesday|wednesday|thursday|friday|today|tomorrow|deadline|blocked|shipped|broken|down)\b/i;
const DOUBT = /\b(not sure|i think|i guess|maybe|probably|no idea|can'?t remember|isn'?t it|wasn'?t it)\b/i;
const COMMON = new Set(
  (
    'the a an and or but for with from this that these those have has had been will would could should about into ' +
    'today yesterday tomorrow working work worked done doing need needs make made team some more most also just ' +
    'still them they their there then than what when where which while your yours you our ours'
  ).split(' '),
);

export class SalienceGate {
  private lastPassedAt = Number.NEGATIVE_INFINITY;
  constructor(private readonly config: SalienceConfig) {}

  score(turn: Turn): { score: number; hits: string[] } {
    const text = ` ${normalize(turn.text)} `;
    const hits = this.config.watchTerms.filter((t) => text.includes(` ${normalize(t)} `));
    let score = Math.min(0.6, hits.length * 0.3);
    if (CLAIM.test(turn.text)) score += 0.2;
    if (DOUBT.test(turn.text)) score += 0.2;
    if (contentWordCount(turn.text) < 4) score = 0;
    return { score, hits };
  }

  /** True if this turn is worth a model call now. */
  admit(turn: Turn, now: number): boolean {
    if (now - this.lastPassedAt < this.config.minIntervalMs) return false;
    if (this.score(turn).score < this.config.threshold) return false;
    this.lastPassedAt = now;
    return true;
  }
}

/** Distinctive words from a brief: names, numbers and longer terms. */
export function extractWatchTerms(brief: string, limit = 60): string[] {
  const counts = new Map<string, number>();
  for (const w of words(brief)) {
    if (w.length < 4 || COMMON.has(w)) continue;
    counts.set(w, (counts.get(w) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .slice(0, limit)
    .map(([w]) => w);
}
