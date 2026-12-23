/**
 * The engine is a pure state machine: timestamped events go in, effects come out.
 * It never reads a clock, does I/O or schedules a timer, so every timing rule can be
 * unit-tested, replayed from a log, and run unchanged in a browser.
 */

export type SpeakerId = string;

export interface Participant {
  id: SpeakerId;
  name: string;
  /** Another AI in the room. Agents may talk to each other, but only briefly. */
  isAgent?: boolean;
}

export type Urgency = 'normal' | 'high' | 'critical';

export type EngineEvent =
  | { type: 'participant_joined'; at: number; participant: Participant }
  | { type: 'participant_left'; at: number; speaker: SpeakerId }
  /** VAD onset. */
  | { type: 'speech_started'; at: number; speaker: SpeakerId }
  /** VAD offset. `lastVoiceAt` is when the voice stopped, i.e. `at` minus the VAD hangover. */
  | { type: 'speech_ended'; at: number; speaker: SpeakerId; lastVoiceAt?: number }
  /**
   * `final: false` replaces the current hypothesis; `final: true` commits a segment.
   * Hosts must send a final (possibly empty) after every `speech_ended`.
   * `whole: true` means the text is everything said since this person's turn began, and replaces all of it.
   */
  | { type: 'transcript'; at: number; speaker: SpeakerId; text: string; final: boolean; whole?: boolean }
  /** The first audio of a prepared reply is buffered and could be played now. */
  | { type: 'reply_ready'; at: number; replyId: string }
  | { type: 'reply_finished'; at: number; replyId: string; spokenText: string }
  | { type: 'reply_failed'; at: number; replyId: string; reason: 'error' | 'declined' }
  /** The host's background reasoning thinks the agent has something worth saying unprompted. */
  | { type: 'interjection'; at: number; urgency: Urgency; reason: string }
  | { type: 'command'; at: number; command: 'mute' | 'unmute' | 'stop' | 'speak_now' }
  | { type: 'tick'; at: number };

export interface Turn {
  id: string;
  speaker: SpeakerId;
  text: string;
  startedAt: number;
  endedAt: number;
  addressee: Addressee;
}

export type AddressTarget =
  { kind: 'agent' } | { kind: 'participant'; id: SpeakerId } | { kind: 'room' } | { kind: 'unknown' };

export interface Addressee {
  target: AddressTarget;
  /** Probability that the agent is being spoken to. */
  agentProbability: number;
  /** Human-readable evidence, strongest first. Shown in the UI and kept in logs. */
  signals: string[];
}

export type ReplyKind = 'addressed' | 'open_question' | 'interjection' | 'manual';

export interface ReplyTrigger {
  kind: ReplyKind;
  /** The turns being answered, oldest first. Empty for interjections and manual requests. */
  turns: Turn[];
  urgency: Urgency;
  reason: string;
  /** People have spoken since this was first asked: answer only if it is still useful. */
  reconsider: boolean;
}

export type FloorState = 'idle' | 'listening' | 'preparing' | 'holding' | 'speaking' | 'ducked' | 'paused' | 'muted';

export type StopReason = 'barge_in' | 'stop_phrase' | 'command' | 'muted';
export type DiscardReason =
  | 'speaker_continued'
  | 'superseded'
  | 'context_changed'
  | 'retracted'
  | 'stale'
  | 'command'
  | 'muted'
  | 'answered_by_human';

export type DecisionKind =
  | 'respond'
  | 'stay_silent'
  | 'wait'
  | 'hold'
  | 'take_floor'
  | 'interrupt'
  | 'duck'
  | 'ignore_overlap'
  | 'yield'
  | 'resume'
  | 'discard';

/** One explainable choice. The whole conversation policy can be audited from these. */
export interface Decision {
  at: number;
  kind: DecisionKind;
  reason: string;
  speaker?: SpeakerId;
  confidence?: number;
  signals?: string[];
}

export type EngineEffect =
  | { type: 'prepare_reply'; replyId: string; trigger: ReplyTrigger }
  | { type: 'discard_reply'; replyId: string; reason: DiscardReason }
  | { type: 'start_playback'; replyId: string }
  | { type: 'pause_playback'; replyId: string }
  | { type: 'resume_playback'; replyId: string }
  | { type: 'stop_playback'; replyId: string; reason: StopReason }
  | { type: 'set_gain'; replyId: string; gain: number }
  | { type: 'hand'; raised: boolean; reason: string }
  | { type: 'floor_state'; state: FloorState }
  | { type: 'turn_committed'; turn: Turn }
  | { type: 'decision'; decision: Decision };

/** Anything that can drive the agent. The baselines in `sim/` implement this too. */
export interface ConversationPolicy {
  dispatch(event: EngineEvent): EngineEffect[];
}
