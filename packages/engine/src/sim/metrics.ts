import type { SimulationResult } from './types.ts';

export interface Summary {
  scenarios: number;
  passed: number;
  /** Share of lines meant for the agent that it answered. */
  answerRate: number;
  /** Share of lines not meant for the agent that it answered anyway. */
  falseReplyRate: number;
  yieldRate: number;
  falseYieldRate: number;
  latencyP50: number;
  latencyP95: number;
  duckP50: number;
  duckP95: number;
  stopP50: number;
  stopP95: number;
  talkOverMsPerScenario: number;
  generatedPerReply: number;
}

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] as number;
}

export function summarize(results: SimulationResult[]): Summary {
  const sum = (f: (r: SimulationResult) => number) => results.reduce((a, r) => a + f(r), 0);
  const ratio = (a: number, b: number) => (b === 0 ? 0 : a / b);
  const latencies = results.flatMap((r) => r.score.latencies);
  const ducks = results.flatMap((r) => r.score.duckTimes);
  const stops = results.flatMap((r) => r.score.stopTimes);
  return {
    scenarios: results.length,
    passed: results.filter((r) => r.score.passed).length,
    answerRate: ratio(
      sum((r) => r.score.replied),
      sum((r) => r.score.shouldReply),
    ),
    falseReplyRate: ratio(
      sum((r) => r.score.falseReplies),
      sum((r) => r.score.shouldStaySilent),
    ),
    yieldRate: ratio(
      sum((r) => r.score.yielded),
      sum((r) => r.score.shouldYield),
    ),
    falseYieldRate: ratio(
      sum((r) => r.score.falseYields),
      sum((r) => r.score.shouldContinue),
    ),
    latencyP50: percentile(latencies, 50),
    latencyP95: percentile(latencies, 95),
    duckP50: percentile(ducks, 50),
    duckP95: percentile(ducks, 95),
    stopP50: percentile(stops, 50),
    stopP95: percentile(stops, 95),
    talkOverMsPerScenario: ratio(
      sum((r) => r.score.talkOverMs),
      results.length,
    ),
    generatedPerReply: ratio(
      sum((r) => r.generated),
      sum((r) => r.replies.length),
    ),
  };
}
