import { Counter, collectDefaultMetrics, Gauge, Histogram, Registry } from 'prom-client';
import type { SessionMetrics } from './session/session.ts';

export const registry = new Registry();
collectDefaultMetrics({ register: registry, prefix: 'interject_agent_' });
const registers = [registry];

const latency = new Histogram({
  name: 'interject_agent_reply_seconds',
  help: 'Reply delay by stage: total is from the last word of the question to the first word of the answer',
  labelNames: ['stage'],
  buckets: [0.1, 0.2, 0.35, 0.5, 0.75, 1, 1.5, 2, 3, 5, 10],
  registers,
});
const replies = new Counter({
  name: 'interject_agent_replies_total',
  help: 'Replies by kind or failure',
  labelNames: ['kind'],
  registers,
});
const bargeIns = new Counter({
  name: 'interject_agent_barge_ins_total',
  help: 'Times the agent was cut off',
  registers,
});
const decisions = new Counter({
  name: 'interject_agent_decisions_total',
  help: 'Engine decisions',
  labelNames: ['kind'],
  registers,
});
const transcribed = new Counter({
  name: 'interject_agent_transcribed_seconds_total',
  help: 'Audio sent for transcription',
  registers,
});
const providerErrors = new Counter({
  name: 'interject_agent_provider_errors_total',
  help: 'Provider failures',
  labelNames: ['provider'],
  registers,
});
const searches = new Counter({
  name: 'interject_agent_searches_total',
  help: 'Web searches',
  registers,
});
export const activeSessions = new Gauge({
  name: 'interject_agent_active_sessions',
  help: 'Calls being attended',
  registers,
});
export const jobResults = new Counter({
  name: 'interject_agent_jobs_total',
  help: 'Finished jobs',
  labelNames: ['kind', 'result'],
  registers,
});

export const sessionMetrics: SessionMetrics = {
  reply(kind, ms) {
    replies.inc({ kind });
    if (!ms) return;
    latency.observe({ stage: 'total' }, ms.total / 1000);
    latency.observe({ stage: 'model' }, ms.model / 1000);
    latency.observe({ stage: 'voice' }, ms.voice / 1000);
  },
  bargeIn: () => bargeIns.inc(),
  decision: (kind) => decisions.inc({ kind }),
  transcribed: (seconds) => transcribed.inc(seconds),
  providerError: (provider) => providerErrors.inc({ provider }),
  searched: () => searches.inc(),
};
