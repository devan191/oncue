import type { EngineConfig } from '../config.ts';
import type { Decision, Participant, SpeakerId, Urgency } from '../types.ts';

export type LineTiming =
  /** Relative to the end of the previous line. Negative overlaps it. */
  | { after: 'prev'; gap: number }
  /** Once the agent finishes speaking; if it never starts, after `timeout`. */
  | { after: 'agent_done'; gap: number; timeout?: number }
  /** While the agent is speaking, `gap` after it starts. Skipped if it never starts. */
  | { after: 'agent_start'; gap: number; timeout?: number };

export interface Line {
  speaker: SpeakerId;
  /** `[700]` inside the text is a 700 ms pause mid-sentence. */
  text: string;
  when?: LineTiming;
  /** Sound the microphone hears but nobody said: a cough, a chair. `text` is ignored. */
  noiseMs?: number;
  /** Ground truth: was this line for the agent? */
  expect?: 'reply' | 'silent';
  /** Ground truth for a line spoken over the agent: should the agent give way? */
  yieldTo?: boolean;
}

export interface ScriptedInterjection {
  /** Fires once the agent has heard this text (a partial is enough). */
  onText: string;
  urgency: Urgency;
  reason: string;
  reply: string;
}

export interface Scenario {
  id: string;
  title: string;
  /** What makes it hard, in one sentence. */
  challenge: string;
  agent: Partial<Pick<EngineConfig, 'agentName' | 'aliases' | 'proactivity' | 'canInterrupt'>>;
  participants: Participant[];
  lines: Line[];
  /** What the agent says, in order. */
  replies: string[];
  interjections?: ScriptedInterjection[];
  /** Set when the engine is known to get this wrong, with the reason. */
  knownLimitation?: string;
}

export interface LatencyModel {
  wordsPerSecond: number;
  /** Silence before the VAD reports the end of speech. */
  vadHangover: number;
  vadOnset: number;
  partialLag: number;
  finalLag: number;
  /** From "start generating" to "first audio ready". */
  replyFirstAudio: number;
  interjectionCheck: number;
}

export interface Segment {
  speaker: SpeakerId;
  start: number;
  end: number;
  text: string;
  kind: 'speech' | 'noise' | 'agent';
  /** Agent segments only. */
  cutOff?: boolean;
  lineIndex?: number;
}

export interface TimelineMark {
  at: number;
  kind: 'duck' | 'unduck' | 'hand_up' | 'hand_down' | 'pause' | 'resume' | 'prepare' | 'discard';
}

export interface PlayedReply {
  replyId: string;
  start: number;
  end: number;
  cutOff: boolean;
  /** When it first went quiet for someone (paused or stopped). */
  quietAt: number | null;
  /** Script lines it was answering. */
  answered: number[];
  unprompted: boolean;
}

export interface SimulationResult {
  scenario: Scenario;
  durationMs: number;
  segments: Segment[];
  marks: TimelineMark[];
  decisions: Decision[];
  replies: PlayedReply[];
  states: Array<{ at: number; state: string }>;
  /** Replies generated, including discarded ones: each is a paid model call. */
  generated: number;
  score: ScenarioScore;
}

export interface ScenarioScore {
  shouldReply: number;
  replied: number;
  shouldStaySilent: number;
  falseReplies: number;
  /** From the floor falling silent to the agent's first word, per answered line. */
  latencies: number[];
  shouldYield: number;
  yielded: number;
  shouldContinue: number;
  falseYields: number;
  /** Start of the interruption to silence from the agent. */
  stopTimes: number[];
  /** Start of the interruption to the agent lowering its voice (or stopping, if sooner). */
  duckTimes: number[];
  /** Agent at full volume over somebody's real speech. */
  talkOverMs: number;
  passed: boolean;
  failures: string[];
}
