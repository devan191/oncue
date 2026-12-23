export type Proactivity = 'quiet' | 'balanced' | 'active';

export interface EngineConfig {
  agentId: string;
  agentName: string;
  /** Other names the agent answers to, e.g. the person it represents. */
  aliases: string[];
  proactivity: Proactivity;
  /** May the agent talk over someone for a critical interjection? */
  canInterrupt: boolean;
  /** Start generating while the end-of-turn silence is still running. Faster, but costs LLM calls. */
  speculative: boolean;
  timing: TimingConfig;
}

/** All durations in milliseconds. */
export interface TimingConfig {
  /** End-of-turn silence before text and speaker adjustments. */
  baseEndpoint: number;
  minEndpoint: number;
  maxEndpoint: number;
  /** Silence needed before speculative generation starts. */
  speculateAfter: number;
  /** How long to wait for the transcriber once a person stops talking. */
  transcriptGrace: number;
  /** Overlap before the agent lowers its voice. */
  duckAfter: number;
  /** Overlap before the agent pauses even with no transcript yet. */
  yieldAfter: number;
  /** Overlap tolerated from someone the agent deliberately talked over. */
  yieldAfterInterrupting: number;
  /** How long a paused reply can be resumed. */
  resumeWindow: number;
  /** A ready reply nobody made room for is dropped after this. */
  holdLimit: number;
  raiseHandAfter: number;
  /** A critical interjection waits this long for a pause before talking over someone. */
  interruptPatience: number;
  interjectionCooldown: number;
  /** After the agent speaks, replies to it need no name for this long. */
  followUpWindow: number;
}

export const DEFAULT_TIMING: TimingConfig = {
  baseEndpoint: 600,
  minEndpoint: 300,
  maxEndpoint: 1800,
  speculateAfter: 220,
  transcriptGrace: 1000,
  duckAfter: 120,
  yieldAfter: 700,
  yieldAfterInterrupting: 1800,
  resumeWindow: 5000,
  holdLimit: 12_000,
  raiseHandAfter: 400,
  interruptPatience: 2500,
  interjectionCooldown: 45_000,
  followUpWindow: 10_000,
};

/** How long an open question is left for the humans. `null` means the agent never takes it. */
export const OPEN_QUESTION_PATIENCE: Record<Proactivity, number | null> = {
  quiet: null,
  balanced: 2200,
  active: 1200,
};

export const DUCK_GAIN = 0.3;
export const MAX_AGENT_CHAIN = 2;

export function makeConfig(
  partial: Partial<Omit<EngineConfig, 'timing'>> & { timing?: Partial<TimingConfig> } = {},
): EngineConfig {
  return {
    agentId: partial.agentId ?? 'agent',
    agentName: partial.agentName ?? 'Nova',
    aliases: partial.aliases ?? [],
    proactivity: partial.proactivity ?? 'balanced',
    canInterrupt: partial.canInterrupt ?? false,
    speculative: partial.speculative ?? true,
    timing: { ...DEFAULT_TIMING, ...partial.timing },
  };
}
