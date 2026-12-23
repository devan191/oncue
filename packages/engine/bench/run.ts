import { writeFileSync } from 'node:fs';
import { FloorController, makeConfig } from '../src/index.ts';
import {
  DEV_SCENARIOS,
  OneToOneBot,
  type Scenario,
  STRESS_SCENARIOS,
  type Summary,
  simulate,
  summarize,
  VALIDATION_SCENARIOS,
} from '../src/sim/index.ts';

const SEEDS = Number(process.env.SEEDS ?? 25);
const verbose = process.argv.includes('--verbose');

const policies = {
  OnCue: (s: Scenario) => new FloorController(makeConfig(s.agent)),
  'OnCue, no speculation': (s: Scenario) => new FloorController(makeConfig({ ...s.agent, speculative: false })),
  'Wake-word bot': (s: Scenario) =>
    new OneToOneBot({ endpointMs: 500, wakeWord: s.agent.aliases?.[0] ?? s.agent.agentName ?? 'Nova' }),
  'One-to-one bot': () => new OneToOneBot({ endpointMs: 500 }),
};

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const ms = (x: number) => `${Math.round(x)} ms`;
const rows: Array<[string, (s: Summary) => string]> = [
  ['Scenarios with no mistakes', (s) => `${s.passed / SEEDS}/${s.scenarios / SEEDS}`],
  ['Answered when asked', (s) => pct(s.answerRate)],
  ['Spoke when it should not', (s) => pct(s.falseReplyRate)],
  ['Gave way to real interruptions', (s) => pct(s.yieldRate)],
  ['Stopped for noise or "mm-hmm"', (s) => pct(s.falseYieldRate)],
  ['Reply delay p50 / p95', (s) => `${ms(s.latencyP50)} / ${ms(s.latencyP95)}`],
  ['Time to lower its voice p50 / p95', (s) => `${ms(s.duckP50)} / ${ms(s.duckP95)}`],
  ['Time to fall silent p50 / p95', (s) => `${ms(s.stopP50)} / ${ms(s.stopP95)}`],
  ['Full-volume talk-over per run', (s) => ms(s.talkOverMsPerScenario)],
  ['Model calls per spoken reply', (s) => s.generatedPerReply.toFixed(2)],
];

const report: Record<string, Record<string, Summary>> = {};
for (const [setName, set] of [
  ['Development set', DEV_SCENARIOS],
  ['Validation set', VALIDATION_SCENARIOS],
  ['Stress set', STRESS_SCENARIOS],
] as const) {
  const summaries: Record<string, Summary> = {};
  for (const [name, make] of Object.entries(policies)) {
    const results = set.flatMap((s) => Array.from({ length: SEEDS }, (_, i) => simulate(s, make(s), { seed: i + 1 })));
    summaries[name] = summarize(results);
    if (verbose && name === 'OnCue') {
      const failures = new Map<string, number>();
      for (const r of results)
        for (const f of r.score.failures) {
          const key = `${r.scenario.id}: ${f}`;
          failures.set(key, (failures.get(key) ?? 0) + 1);
        }
      for (const [k, n] of failures) console.log(`  ${n}/${SEEDS}  ${k}`);
    }
  }
  report[setName] = summaries;
  const names = Object.keys(policies);
  console.log(`\n### ${setName} (${set.length} scenarios x ${SEEDS} seeds)\n`);
  console.log(`| | ${names.join(' | ')} |\n|---|${names.map(() => '---').join('|')}|`);
  for (const [label, f] of rows) {
    console.log(`| ${label} | ${names.map((n) => f(summaries[n] as Summary)).join(' | ')} |`);
  }
}
if (process.argv.includes('--json')) writeFileSync('bench/results.json', `${JSON.stringify(report, null, 2)}\n`);
