'use client';

import {
  type ConversationPolicy,
  type EngineConfig,
  FloorController,
  makeConfig,
  type Proactivity,
} from '@interject/engine';
import benchmark from '@interject/engine/bench-results';
import {
  DEV_SCENARIOS,
  OneToOneBot,
  SCENARIOS,
  type Scenario,
  STRESS_SCENARIOS,
  type Summary,
  simulate,
  VALIDATION_SCENARIOS,
} from '@interject/engine/sim';
import { useMemo, useState } from 'react';
import { KIND } from '@/lib/decisions';
import { usePlayback } from '@/lib/use-playback';
import { clock } from '@/lib/voices';
import { Score } from './Score';

type PolicyName = 'interject' | 'wake' | 'one';
const POLICIES: Array<{ id: PolicyName; label: string; about: string }> = [
  { id: 'interject', label: 'OnCue', about: 'The engine from this project.' },
  { id: 'wake', label: 'Wake-word bot', about: 'Answers any sentence containing its name. Stops for any sound.' },
  { id: 'one', label: 'One-to-one bot', about: 'Answers every pause, like a phone bot. Stops for any sound.' },
];
const GROUPS: Array<[string, Scenario[]]> = [
  ['Everyday', DEV_SCENARIOS],
  ['Trickier', VALIDATION_SCENARIOS],
  ['Stress tests', STRESS_SCENARIOS],
];

function makePolicy(name: PolicyName, agent: Partial<EngineConfig>): ConversationPolicy {
  if (name === 'interject') return new FloorController(makeConfig(agent));
  const wakeWord = agent.aliases?.[0] ?? agent.agentName ?? 'Nova';
  return new OneToOneBot(name === 'wake' ? { endpointMs: 500, wakeWord } : { endpointMs: 500 });
}

export function Lab() {
  const [id, setId] = useState('standup-delegate');
  const [policy, setPolicy] = useState<PolicyName>('interject');
  const [proactivity, setProactivity] = useState<Proactivity | 'scenario'>('scenario');
  const [delay, setDelay] = useState(750);
  const [sound, setSound] = useState(false);

  const run = useMemo(() => {
    const override = proactivity === 'scenario' ? {} : { proactivity };
    return (s: Scenario) =>
      simulate(s, makePolicy(policy, { ...s.agent, ...override }), { seed: 1, latency: { replyFirstAudio: delay } });
  }, [policy, proactivity, delay]);
  const verdicts = useMemo(() => new Map(SCENARIOS.map((s) => [s.id, run(s).score.passed])), [run]);

  const scenario = SCENARIOS.find((s) => s.id === id) as Scenario;
  const result = useMemo(() => run(scenario), [run, scenario]);
  const { time, playing, seek, toggle } = usePlayback(result, { autoPlay: true, sound });
  const chosen = POLICIES.find((p) => p.id === policy) as (typeof POLICIES)[number];
  const { score } = result;
  const right = [...verdicts.values()].filter(Boolean).length;

  return (
    <div className="stack-lg">
      <div className="row">
        <fieldset className="switch">
          <legend className="hidden-label">Which bot is in the call</legend>
          {POLICIES.map((p) => (
            <button key={p.id} type="button" aria-pressed={policy === p.id} onClick={() => setPolicy(p.id)}>
              {p.label}
            </button>
          ))}
        </fieldset>
        <p className="soft">
          {chosen.about} Gets {right} of {SCENARIOS.length} conversations right with these settings.
        </p>
      </div>

      <div className="lab">
        <nav aria-label="Conversations" className="pieces">
          {GROUPS.map(([name, list]) => (
            <section key={name}>
              <h3 style={{ padding: '0.75rem 0.75rem 0.25rem' }}>{name}</h3>
              <ul>
                {list.map((s) => (
                  <li key={s.id}>
                    <button type="button" aria-current={s.id === id} onClick={() => setId(s.id)}>
                      <span>{s.title}</span>
                      <span className="verdict">{verdicts.get(s.id) ? 'right' : 'wrong'}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </nav>

        <div>
          <h2>{scenario.title}</h2>
          <p style={{ margin: '0.5rem 0 1rem' }}>{scenario.challenge}</p>
          <Score result={result} time={time} agentName={scenario.agent.agentName ?? 'Nova'} />
          <div className="transport">
            <button type="button" className="btn primary" onClick={toggle}>
              {playing ? 'Pause' : 'Play'}
            </button>
            <span className="time">
              {clock(time)} of {clock(result.durationMs)}
            </span>
            <input
              type="range"
              aria-label="Position"
              min={0}
              max={result.durationMs}
              step={20}
              value={time}
              onChange={(e) => seek(Number(e.target.value))}
            />
            <label className="row">
              <input type="checkbox" checked={sound} onChange={(e) => setSound(e.target.checked)} /> Sound
            </label>
          </div>

          <div className="below">
            <section aria-label="Decisions">
              <h3>What it decided, and why</h3>
              {result.decisions.length === 0 ? (
                <p className="soft">This bot does not give reasons: it reacts to every pause and every sound.</p>
              ) : (
                <ol className="reasons">
                  {result.decisions.map((d, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: several decisions can share a moment, and the list never reorders
                    <li key={`${d.at}-${i}`} className={d.at > time ? 'future' : ''}>
                      <button type="button" onClick={() => seek(d.at)}>
                        <span className="time" style={{ minWidth: 0 }}>
                          {clock(d.at)}
                        </span>
                        <span>
                          {KIND[d.kind] ?? d.kind}
                          <small>
                            {d.reason}
                            {d.confidence !== undefined &&
                              ` (${Math.round(d.confidence * 100)}% sure it was for the agent)`}
                          </small>
                        </span>
                      </button>
                    </li>
                  ))}
                </ol>
              )}
            </section>
            <section aria-label="Result" className="stack">
              <h3>How it went</h3>
              {score.passed ? (
                <p style={{ color: 'var(--good)', fontWeight: 650 }}>No mistakes.</p>
              ) : (
                <ul>
                  {score.failures.map((f) => (
                    <li key={f} className="problem">
                      {f[0]?.toUpperCase()}
                      {f.slice(1)}
                    </li>
                  ))}
                </ul>
              )}
              {policy === 'interject' && scenario.knownLimitation && (
                <p className="notice">Known limitation. {scenario.knownLimitation}</p>
              )}
              <div className="field">
                <label htmlFor="proactivity">Speaks up</label>
                <select
                  id="proactivity"
                  value={proactivity}
                  disabled={policy !== 'interject'}
                  onChange={(e) => setProactivity(e.target.value as Proactivity)}
                >
                  <option value="scenario">As the conversation sets it</option>
                  <option value="quiet">Only when spoken to</option>
                  <option value="balanced">When nobody else answers</option>
                  <option value="active">Whenever it can help</option>
                </select>
              </div>
              <div>
                <label htmlFor="delay">
                  <b>Time to think: {delay} ms</b>
                </label>
                <input
                  id="delay"
                  type="range"
                  style={{ width: '100%' }}
                  min={200}
                  max={3000}
                  step={50}
                  value={delay}
                  onChange={(e) => setDelay(Number(e.target.value))}
                />
              </div>
            </section>
          </div>
        </div>
      </div>
      <Benchmark />
    </div>
  );
}

const percent = (n: number) => `${Math.round(n * 100)}%`;
const ROWS: Array<[string, (s: Summary) => string]> = [
  ['Answered when asked', (s) => percent(s.answerRate)],
  ['Spoke when it should not have', (s) => percent(s.falseReplyRate)],
  ['Stopped for noise or “mm-hmm”', (s) => percent(s.falseYieldRate)],
  ['Gave way to real interruptions', (s) => percent(s.yieldRate)],
  ['Time to fall silent', (s) => `${Math.round(s.stopP50)} ms`],
];

function Benchmark() {
  const sets = Object.entries(benchmark as unknown as Record<string, Record<string, Summary>>);
  const columns = ['OnCue', 'Wake-word bot', 'One-to-one bot'];
  return (
    <section className="column stack">
      <h2>Benchmark</h2>
      <p>
        All {SCENARIOS.length} conversations, 25 timing variations each, in simulated time. The first set was used to
        build the engine, the second to check it, and the third to find its limits. The scripts were written for this
        project, so read these as a comparison between bots, not as accuracy in the wild.
      </p>
      {sets.map(([name, summaries]) => (
        <div key={name} className="scroll-x">
          <table>
            <caption className="hidden-label">{name}</caption>
            <thead>
              <tr>
                <th scope="col">{name}</th>
                {columns.map((c) => (
                  <th scope="col" key={c} className={c === 'OnCue' ? 'ours' : ''}>
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ROWS.map(([label, format]) => (
                <tr key={label}>
                  <td>{label}</td>
                  {columns.map((c) => (
                    <td key={c} className={c === 'OnCue' ? 'ours' : ''}>
                      {format(summaries[c] as Summary)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </section>
  );
}
