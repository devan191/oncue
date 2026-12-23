import { describe, expect, it } from 'vitest';
import { FloorController, makeConfig } from '../src/index.ts';
import { OneToOneBot, SCENARIOS, simulate } from '../src/sim/index.ts';

describe.each(SCENARIOS.map((s) => [s.id, s] as const))('%s', (_id, scenario) => {
  it(scenario.knownLimitation ? 'is still a known limitation' : 'goes right across 10 seeds', () => {
    for (let seed = 1; seed <= 10; seed++) {
      const r = simulate(scenario, new FloorController(makeConfig(scenario.agent)), { seed });
      if (scenario.knownLimitation) expect(r.score.passed).toBe(false);
      else expect(r.score.failures).toEqual([]);
    }
  });
});

it('is deterministic for a given seed', () => {
  const run = () =>
    JSON.stringify(simulate(SCENARIOS[0]!, new FloorController(makeConfig(SCENARIOS[0]!.agent)), { seed: 7 }));
  expect(run()).toBe(run());
});

it('copes with a slow transcriber and a slow model', () => {
  const slow = { partialLag: 700, finalLag: 600, replyFirstAudio: 2000 };
  for (const s of SCENARIOS.filter((x) =>
    ['standup-delegate', 'backchannel', 'talked-about', 'thinking-pause'].includes(x.id),
  )) {
    const r = simulate(s, new FloorController(makeConfig(s.agent)), { seed: 3, latency: slow });
    expect(r.score.falseReplies, s.id).toBe(0);
    expect(r.score.replied, s.id).toBe(r.score.shouldReply);
  }
});

it('shows why a one-to-one bot is not enough', () => {
  const s = SCENARIOS.find((x) => x.id === 'standup-delegate')!;
  expect(simulate(s, new OneToOneBot(), { seed: 1 }).score.falseReplies).toBeGreaterThan(3);
});
