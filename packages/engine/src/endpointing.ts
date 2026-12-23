import type { TimingConfig } from './config.ts';
import { completeness, isQuestion, soundsLikeName, words } from './text.ts';

export interface EndpointContext {
  /** Moving average of this person's pauses inside a turn, or null before we have seen one. */
  typicalPause: number | null;
  agentNames: string[];
}

/**
 * How much silence means "done talking" for this text from this person. One fixed timeout either
 * cuts off people who pause to think or makes everybody wait.
 */
export function requiredSilence(text: string, ctx: EndpointContext, t: TimingConfig): number {
  let ms = t.baseEndpoint;
  const w = words(text);

  const state = completeness(text);
  if (state === 'complete') ms -= isQuestion(text) ? 250 : 150;
  else if (state === 'incomplete') ms += 700;

  // "Nova?" or "Hey Nova" on its own: the actual request is about to follow.
  const fillers = new Set(['hey', 'hi', 'ok', 'okay', 'so', 'um', 'uh', 'and', 'hello']);
  const names = ctx.agentNames.map((n) => n.split(/\s+/)[0] as string);
  const rest = w.filter((x) => !fillers.has(x) && !names.some((n) => soundsLikeName(x, n)));
  if (w.length > 0 && rest.length === 0) ms += 600;

  if (ctx.typicalPause !== null) {
    ms += Math.max(-100, Math.min(450, (ctx.typicalPause - 350) * 0.6));
  }
  return Math.max(t.minEndpoint, Math.min(t.maxEndpoint, Math.round(ms)));
}

/** Exponential moving average; recent pauses count more. */
export function updatePause(previous: number | null, pause: number): number {
  const clipped = Math.min(pause, 1500);
  return previous === null ? clipped : previous * 0.7 + clipped * 0.3;
}
