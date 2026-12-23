import { detectAddressee } from './addressee.ts';
import { DUCK_GAIN, type EngineConfig, MAX_AGENT_CHAIN, OPEN_QUESTION_PATIENCE } from './config.ts';
import { requiredSilence, updatePause } from './endpointing.ts';
import {
  completeness,
  contentWordCount,
  isBackchannel,
  isBareStopPhrase,
  isRetraction,
  isStopPhrase,
  normalize,
  withoutNames,
  words,
} from './text.ts';
import type {
  Addressee,
  ConversationPolicy,
  Decision,
  DiscardReason,
  EngineEffect,
  EngineEvent,
  FloorState,
  Participant,
  ReplyTrigger,
  SpeakerId,
  StopReason,
  Turn,
  Urgency,
} from './types.ts';

interface SpeakerState {
  participant: Participant;
  speaking: boolean;
  speechStartedAt: number;
  lastVoiceAt: number;
  /** Set between the end of speech and the transcriber's final for it. */
  awaitingFinal: boolean;
  /** Finals committed so far in the open turn. */
  segments: string[];
  partial: string;
  turnStartedAt: number | null;
  typicalPause: number | null;
  /** This person took the floor from the agent during the open turn. */
  interruptedAgent: boolean;
}

interface Overlap {
  since: number;
  /** Words this person had already said when the overlap began. */
  wordsBefore: number;
  /** The agent chose to talk over them, so give them longer to trail off. */
  agentInitiated: boolean;
}

interface Reply {
  id: string;
  trigger: ReplyTrigger;
  /** Generated before the turn was confirmed finished; must not be played yet. */
  provisionalFor: { speaker: SpeakerId; text: string } | null;
  phase: 'preparing' | 'ready' | 'speaking' | 'paused';
  requestedAt: number;
  readyAt: number;
  startedAt: number;
  pausedAt: number;
  pausedBy: SpeakerId | null;
  gain: number;
  overlaps: Map<SpeakerId, Overlap>;
}

interface LastAgentTurn {
  endedAt: number;
  to: SpeakerId[];
  askedQuestion: boolean;
  othersSpokeSince: boolean;
}

const URGENCY_RANK: Record<Urgency, number> = { normal: 0, high: 1, critical: 2 };
/** Silence an interjection needs before it may start. */
const INTERJECTION_GAP: Record<Urgency, number> = { normal: 700, high: 250, critical: 120 };

/**
 * Decides when the agent speaks in a room full of people.
 *
 * Two questions are kept apart because group calls break bots that merge them:
 *   1. "Has this person finished, and were they talking to me?" is tracked per speaker.
 *   2. "Is the floor free?" is tracked for the whole room.
 */
export class FloorController implements ConversationPolicy {
  private now = 0;
  private out: EngineEffect[] = [];
  private speakers = new Map<SpeakerId, SpeakerState>();
  private reply: Reply | null = null;
  private pending: ReplyTrigger[] = [];
  private openQuestion: { turn: Turn; deadline: number } | null = null;
  private lastAgent: LastAgentTurn | null = null;
  private lastInterjectionAt = Number.NEGATIVE_INFINITY;
  private agentChain = 0;
  private muted = false;
  private handRaised = false;
  private state: FloorState = 'idle';
  private nextReply = 1;
  private nextTurn = 1;

  constructor(private config: EngineConfig) {}

  /** Live settings changes, e.g. the represented person joined and their name is no longer ours. */
  configure(patch: Partial<EngineConfig>): void {
    this.config = { ...this.config, ...patch };
  }

  dispatch(event: EngineEvent): EngineEffect[] {
    this.out = [];
    // Events from different sources can arrive slightly out of order; time never runs backwards.
    this.now = Math.max(this.now, event.at);
    this.handle(event);
    this.advance();
    this.publishState();
    const effects = this.out;
    this.out = [];
    return effects;
  }

  // ---------------------------------------------------------------- events

  private handle(event: EngineEvent): void {
    switch (event.type) {
      case 'participant_joined':
        if (event.participant.id !== this.config.agentId) this.speaker(event.participant.id, event.participant);
        return;
      case 'participant_left':
        this.onLeft(event.speaker);
        return;
      case 'speech_started':
        this.onSpeechStarted(this.speaker(event.speaker));
        return;
      case 'speech_ended': {
        const s = this.speaker(event.speaker);
        if (!s.speaking) return;
        s.speaking = false;
        s.lastVoiceAt = Math.max(s.speechStartedAt, Math.min(event.lastVoiceAt ?? event.at, this.now));
        s.awaitingFinal = true;
        return;
      }
      case 'transcript':
        this.onTranscript(this.speaker(event.speaker), event.text.trim(), event.final, event.whole ?? false);
        return;
      case 'reply_ready':
        if (this.reply?.id === event.replyId && this.reply.phase === 'preparing') {
          this.reply.phase = 'ready';
          this.reply.readyAt = this.now;
        }
        return;
      case 'reply_finished':
        if (this.reply?.id === event.replyId) this.endReply(event.spokenText);
        return;
      case 'reply_failed':
        if (this.reply?.id === event.replyId) {
          this.decide(
            'stay_silent',
            event.reason === 'declined' ? 'had nothing useful to add' : 'could not produce a reply',
          );
          this.reply = null;
        }
        return;
      case 'interjection':
        this.onInterjection(event.urgency, event.reason);
        return;
      case 'command':
        this.onCommand(event.command);
        return;
      case 'tick':
        return;
    }
  }

  private speaker(id: SpeakerId, participant?: Participant): SpeakerState {
    let s = this.speakers.get(id);
    if (!s) {
      s = {
        participant: participant ?? { id, name: id },
        speaking: false,
        speechStartedAt: 0,
        lastVoiceAt: Number.NEGATIVE_INFINITY,
        awaitingFinal: false,
        segments: [],
        partial: '',
        turnStartedAt: null,
        typicalPause: null,
        interruptedAgent: false,
      };
      this.speakers.set(id, s);
    } else if (participant) {
      s.participant = participant;
    }
    return s;
  }

  private onLeft(id: SpeakerId): void {
    const s = this.speakers.get(id);
    if (!s) return;
    if (turnText(s)) {
      s.speaking = false;
      s.awaitingFinal = false;
      this.commitTurn(s);
    }
    this.speakers.delete(id);
    this.reply?.overlaps.delete(id);
    // Do not answer somebody who is gone, unless others asked too.
    this.pending = this.pending.filter((p) => p.turns.length === 0 || p.turns.some((t) => t.speaker !== id));
    const r = this.reply;
    if (r && unspoken(r) && r.trigger.turns.length > 0 && r.trigger.turns.every((t) => t.speaker === id)) {
      this.discard('retracted', 'the person who asked left the call');
    }
  }

  private onSpeechStarted(s: SpeakerState): void {
    if (s.speaking) return;
    if (s.turnStartedAt !== null && Number.isFinite(s.lastVoiceAt) && turnText(s)) {
      s.typicalPause = updatePause(s.typicalPause, this.now - s.lastVoiceAt);
    }
    s.speaking = true;
    s.awaitingFinal = false;
    s.speechStartedAt = this.now;
    s.turnStartedAt ??= this.now;

    const r = this.reply;
    if (r?.provisionalFor?.speaker === s.participant.id && unspoken(r)) {
      this.discard('speaker_continued', `${s.participant.name} kept talking`, s.participant.id);
    }
    if (r && (r.phase === 'speaking' || r.phase === 'paused')) {
      r.overlaps.set(s.participant.id, {
        since: this.now,
        wordsBefore: words(turnText(s)).length,
        agentInitiated: false,
      });
    }
  }

  private onTranscript(s: SpeakerState, text: string, final: boolean, whole: boolean): void {
    if (whole) s.segments = [];
    if (final) {
      if (text) s.segments.push(text);
      s.partial = '';
      if (!s.speaking) s.awaitingFinal = false;
    } else {
      s.partial = text;
    }
    if (text) s.turnStartedAt ??= this.now;
  }

  private onInterjection(urgency: Urgency, reason: string): void {
    if (this.muted) return;
    const { proactivity, timing } = this.config;
    const allowed =
      proactivity === 'active' || (proactivity === 'balanced' && URGENCY_RANK[urgency] >= URGENCY_RANK.high);
    if (!allowed) {
      this.decide('stay_silent', `kept a ${urgency} point to itself (${proactivity} setting): ${reason}`);
      return;
    }
    if (urgency !== 'critical' && this.now - this.lastInterjectionAt < timing.interjectionCooldown) {
      this.decide('stay_silent', `spoke up too recently to raise: ${reason}`);
      return;
    }
    if (this.reply || this.pending.length > 0) {
      this.decide('stay_silent', `already has something to say; skipped: ${reason}`);
      return;
    }
    this.pending.push({ kind: 'interjection', turns: [], urgency, reason, reconsider: false });
  }

  private onCommand(command: 'mute' | 'unmute' | 'stop' | 'speak_now'): void {
    if (command === 'unmute') {
      this.muted = false;
      return;
    }
    if (command === 'speak_now') {
      if (this.muted || this.reply) return;
      this.pending = [
        { kind: 'manual', turns: [], urgency: 'high', reason: 'someone pressed "ask to speak"', reconsider: false },
      ];
      return;
    }
    if (command === 'mute') this.muted = true;
    this.pending = [];
    this.openQuestion = null;
    const r = this.reply;
    if (!r) return;
    if (unspoken(r)) this.discard(command === 'mute' ? 'muted' : 'command', 'told to be quiet');
    else this.stop(command === 'mute' ? 'muted' : 'command', null, 'told to be quiet');
  }

  // ------------------------------------------------------- time-driven rules

  private advance(): void {
    for (const s of [...this.speakers.values()]) this.maybeCloseTurn(s);
    this.maybeTakeOpenQuestion();
    this.maybeSpeculate();
    this.startNextPending();
    const r = this.reply;
    if (!r) return;
    if (r.phase === 'ready' && !r.provisionalFor) this.maybeTakeFloor(r);
    else if (r.phase === 'speaking') this.handleOverlap(r);
    else if (r.phase === 'paused') this.resolvePause(r);
  }

  private silenceNeeded(s: SpeakerState): number {
    return requiredSilence(
      turnText(s),
      { typicalPause: s.typicalPause, agentNames: [this.config.agentName, ...this.config.aliases] },
      this.config.timing,
    );
  }

  private maybeCloseTurn(s: SpeakerState): void {
    if (s.turnStartedAt === null || s.speaking) return;
    const silence = this.now - s.lastVoiceAt;
    if (s.awaitingFinal && silence < this.config.timing.transcriptGrace) return;
    if (!turnText(s)) {
      this.resetTurn(s); // A cough, a door, a keyboard.
      return;
    }
    if (silence >= this.silenceNeeded(s)) this.commitTurn(s);
  }

  private resetTurn(s: SpeakerState): void {
    s.segments = [];
    s.partial = '';
    s.turnStartedAt = null;
    s.awaitingFinal = false;
    s.interruptedAgent = false;
  }

  private address(s: SpeakerState): Addressee {
    const last = this.lastAgent;
    return detectAddressee(
      clauses(s),
      {
        speaker: s.participant.id,
        others: [...this.speakers.values()].map((x) => x.participant),
        msSinceAgentSpoke: last ? Math.max(0, (s.turnStartedAt ?? this.now) - last.endedAt) : null,
        agentLastSpokeTo: last?.to ?? [],
        agentAskedQuestion: last?.askedQuestion ?? false,
        interruptedAgent: s.interruptedAgent,
        othersSpokeSince: last?.othersSpokeSince ?? false,
      },
      this.config,
    );
  }

  private commitTurn(s: SpeakerState): void {
    const text = turnText(s);
    const id = s.participant.id;
    const addressee = this.address(s);
    const turn: Turn = {
      id: `t${this.nextTurn++}`,
      speaker: id,
      text,
      startedAt: s.turnStartedAt ?? this.now,
      endedAt: s.lastVoiceAt,
      addressee,
    };
    this.resetTurn(s);
    this.out.push({ type: 'turn_committed', turn });

    const chained = this.trackAgentChain(s.participant);
    const r = this.reply;

    if (isRetraction(text) && this.retract(id)) return;

    if (addressee.target.kind === 'agent' && !chained) {
      this.openQuestion = null;
      if (this.isSmallTalk(text)) {
        if (r?.provisionalFor?.speaker === id && unspoken(r)) this.discard('retracted', 'only an acknowledgement', id);
        this.decide('stay_silent', `"${text}" does not need an answer`, turn);
      } else {
        this.onAddressedTurn(turn);
      }
      this.noteHumanTurn(s.participant, text);
      return;
    }

    if (r?.provisionalFor?.speaker === id && unspoken(r)) {
      this.discard('context_changed', 'on reflection, that was not for the agent', id);
    }
    if (chained) {
      this.decide('stay_silent', 'two AIs should not talk between themselves for long', turn);
    } else {
      this.onOtherTurn(turn);
    }
    this.noteHumanTurn(s.participant, text);
  }

  /** "Thanks, Nova", "okay", "hold on": heard, but not something to answer. */
  private isSmallTalk(text: string): boolean {
    const rest = withoutNames(text, [this.config.agentName, ...this.config.aliases]);
    return isBackchannel(rest) || isBareStopPhrase(rest);
  }

  private trackAgentChain(p: Participant): boolean {
    if (!p.isAgent) {
      this.agentChain = 0;
      return false;
    }
    return this.agentChain >= MAX_AGENT_CHAIN;
  }

  private noteHumanTurn(p: Participant, text: string): void {
    if (this.lastAgent && !this.lastAgent.to.includes(p.id) && contentWordCount(text) >= 3) {
      this.lastAgent.othersSpokeSince = true;
    }
  }

  private onAddressedTurn(turn: Turn): void {
    if (this.muted) {
      // Dropped, not queued: answering minutes later, on unmute, would be bizarre.
      this.decide('stay_silent', 'was asked something, but it is muted', turn);
      return;
    }
    const r = this.reply;
    const trigger: ReplyTrigger = {
      kind: 'addressed',
      turns: [turn],
      urgency: 'normal',
      reason: turn.addressee.signals[0] ?? 'addressed',
      reconsider: false,
    };

    if (r && unspoken(r)) {
      const provisional = r.provisionalFor;
      if (provisional?.speaker === turn.speaker && normalize(provisional.text) === normalize(turn.text)) {
        // The guess was right: the silence we waited for has already paid for part of the reply.
        r.provisionalFor = null;
        r.trigger = trigger;
        this.decide('respond', trigger.reason, turn);
        return;
      }
      const earlier = provisional ? [] : r.trigger.turns;
      this.discard('superseded', 'more was asked before it could answer', turn.speaker);
      trigger.turns = [...earlier, turn];
    }
    this.decide('respond', trigger.reason, turn);
    const queued = this.pending.find((p) => p.kind === 'addressed');
    if (queued) queued.turns.push(...trigger.turns);
    else this.pending.unshift(trigger);
    this.pending = this.pending.filter((p) => p.kind === 'addressed');
  }

  private onOtherTurn(turn: Turn): void {
    const { target } = turn.addressee;
    const r = this.reply;
    const substantial = contentWordCount(turn.text) >= 3;

    if (r && unspoken(r) && substantial) {
      if (r.trigger.kind === 'open_question') {
        this.discard('answered_by_human', 'somebody answered first', turn.speaker);
      } else if (r.trigger.kind === 'addressed' && !r.trigger.reconsider && !r.provisionalFor) {
        const trigger = { ...r.trigger, reconsider: true };
        this.discard('context_changed', 'the conversation moved while it waited; thinking again', turn.speaker);
        this.pending.unshift(trigger);
      }
    }

    if (target.kind === 'room' && !this.muted) {
      const patience = OPEN_QUESTION_PATIENCE[this.config.proactivity];
      if (patience === null) {
        this.decide('stay_silent', 'open question, but set to speak only when spoken to', turn);
      } else {
        this.openQuestion = { turn, deadline: this.now + patience };
        this.decide('wait', 'open question: giving people a chance to answer first', turn);
      }
      return;
    }
    if (this.openQuestion && substantial) {
      this.openQuestion = null;
      this.decide('stay_silent', 'the open question was picked up', turn);
      return;
    }
    if (substantial) {
      this.decide(
        'stay_silent',
        target.kind === 'participant' ? `meant for ${this.nameOf(target.id)}` : 'people talking to each other',
        turn,
      );
    }
  }

  private retract(speaker: SpeakerId): boolean {
    const asked = (t: ReplyTrigger) => t.turns.some((x) => x.speaker === speaker);
    const had = this.pending.length;
    this.pending = this.pending.filter((p) => !asked(p));
    const r = this.reply;
    if (r && unspoken(r) && asked(r.trigger)) {
      this.discard('retracted', 'the question was withdrawn', speaker);
      return true;
    }
    if (this.openQuestion?.turn.speaker === speaker) {
      this.openQuestion = null;
      return true;
    }
    return this.pending.length < had;
  }

  private maybeTakeOpenQuestion(): void {
    const q = this.openQuestion;
    if (!q || this.reply || this.muted) return;
    if (this.anyoneActive()) {
      // Someone may be answering. Keep the question alive, but restart a short wait.
      q.deadline = Math.max(q.deadline, this.now + 600);
      return;
    }
    if (this.now < q.deadline) return;
    this.openQuestion = null;
    this.pending.push({
      kind: 'open_question',
      turns: [q.turn],
      urgency: 'normal',
      reason: 'nobody picked up an open question',
      reconsider: false,
    });
    this.decide('respond', 'nobody picked up an open question', q.turn);
  }

  private maybeSpeculate(): void {
    if (!this.config.speculative || this.reply || this.muted || this.pending.length > 0) return;
    for (const s of this.speakers.values()) {
      if (s.turnStartedAt === null || s.speaking || s.awaitingFinal || s.participant.isAgent) continue;
      const text = turnText(s);
      if (!text || this.now - s.lastVoiceAt < this.config.timing.speculateAfter) continue;
      if (completeness(text) === 'incomplete' || this.isSmallTalk(text) || isRetraction(text)) {
        continue;
      }
      const addressee = this.address(s);
      if (addressee.agentProbability < 0.85 || words(text).length < 3) continue;
      const turn: Turn = {
        id: 'provisional',
        speaker: s.participant.id,
        text,
        startedAt: s.turnStartedAt,
        endedAt: s.lastVoiceAt,
        addressee,
      };
      this.prepare(
        {
          kind: 'addressed',
          turns: [turn],
          urgency: 'normal',
          reason: 'likely finished; preparing early',
          reconsider: false,
        },
        { speaker: s.participant.id, text },
      );
      return;
    }
  }

  private startNextPending(): void {
    if (this.reply || this.muted) return;
    const next = this.pending.shift();
    if (next) this.prepare(next, null);
  }

  private prepare(trigger: ReplyTrigger, provisionalFor: Reply['provisionalFor']): void {
    const id = `r${this.nextReply++}`;
    this.reply = {
      id,
      trigger,
      provisionalFor,
      phase: 'preparing',
      requestedAt: this.now,
      readyAt: 0,
      startedAt: 0,
      pausedAt: 0,
      pausedBy: null,
      gain: 1,
      overlaps: new Map(),
    };
    this.out.push({ type: 'prepare_reply', replyId: id, trigger });
  }

  // ---------------------------------------------------------- taking the floor

  private anyoneActive(): boolean {
    for (const s of this.speakers.values()) {
      if (s.speaking || s.turnStartedAt !== null) return true;
    }
    return false;
  }

  private silence(): number {
    let last = Number.NEGATIVE_INFINITY;
    for (const s of this.speakers.values()) {
      if (s.speaking) return 0;
      last = Math.max(last, s.lastVoiceAt);
    }
    return this.now - last;
  }

  private maybeTakeFloor(r: Reply): void {
    const { trigger } = r;
    const waited = this.now - r.readyAt;
    const { timing, canInterrupt } = this.config;

    let free: boolean;
    if (trigger.kind === 'interjection') {
      // May slip into a short gap even if the current speaker has not finished their turn.
      free = this.silence() >= INTERJECTION_GAP[trigger.urgency];
      if (trigger.urgency === 'normal') free &&= !this.anyoneActive();
    } else {
      free = !this.anyoneActive();
    }

    if (free) {
      this.startSpeaking(r, false);
      return;
    }
    if (
      trigger.kind === 'interjection' &&
      trigger.urgency === 'critical' &&
      canInterrupt &&
      waited >= timing.interruptPatience
    ) {
      this.startSpeaking(r, true);
      return;
    }
    if (waited >= timing.holdLimit) {
      this.discard('stale', 'no gap came up in time, and the moment has passed');
      return;
    }
    if (waited >= timing.raiseHandAfter && !this.handRaised) {
      this.setHand(true, trigger.reason);
      this.decide('hold', 'has something to say, waiting for a gap');
    }
  }

  private startSpeaking(r: Reply, interrupting: boolean): void {
    r.phase = 'speaking';
    r.startedAt = this.now;
    this.setHand(false, 'speaking');
    if (r.trigger.kind === 'interjection') this.lastInterjectionAt = this.now;
    for (const s of this.speakers.values()) {
      if (!s.speaking) continue;
      r.overlaps.set(s.participant.id, {
        since: this.now,
        wordsBefore: words(turnText(s)).length,
        agentInitiated: true,
      });
    }
    this.out.push({ type: 'start_playback', replyId: r.id });
    this.decide(
      interrupting ? 'interrupt' : 'take_floor',
      interrupting ? `cutting in: ${r.trigger.reason}` : r.trigger.reason,
    );
  }

  // --------------------------------------------------------- being talked over

  private handleOverlap(r: Reply): void {
    let wantsDuck = false;
    for (const [id, overlap] of r.overlaps) {
      const s = this.speakers.get(id);
      if (!s) {
        r.overlaps.delete(id);
        continue;
      }
      const text = words(turnText(s)).slice(overlap.wordsBefore).join(' ');
      const name = s.participant.name;

      if (text && isStopPhrase(text) && !overlap.agentInitiated) {
        s.interruptedAgent = true;
        this.stop('stop_phrase', id, `${name} said "${text}"`);
        return;
      }
      const content = contentWordCount(text);
      if (content >= 2 && !overlap.agentInitiated) {
        s.interruptedAgent = true;
        this.stop('barge_in', id, `${name} started talking`);
        return;
      }

      if (s.speaking) {
        const duration = this.now - overlap.since;
        const limit = overlap.agentInitiated
          ? this.config.timing.yieldAfterInterrupting
          : isBackchannel(text)
            ? this.config.timing.yieldAfter * 2
            : this.config.timing.yieldAfter;
        if (duration >= limit) {
          if (overlap.agentInitiated || content > 0) {
            s.interruptedAgent = !overlap.agentInitiated;
            this.stop('barge_in', id, `${name} kept talking`);
          } else {
            // Sound but no words yet. Could be a laugh: pause, and only give up once it is speech.
            r.phase = 'paused';
            r.pausedAt = this.now;
            r.pausedBy = id;
            this.out.push({ type: 'pause_playback', replyId: r.id });
            this.decide('yield', `paused: ${name} is making sound but no words yet`);
          }
          return;
        }
        if (duration >= this.config.timing.duckAfter) wantsDuck = true;
      } else if (s.turnStartedAt === null || isBackchannel(text)) {
        r.overlaps.delete(id);
        this.decide(
          'ignore_overlap',
          text ? `"${text}" is encouragement, carrying on` : `noise from ${name}, carrying on`,
        );
      }
    }
    this.setGain(r, wantsDuck ? DUCK_GAIN : 1);
  }

  private resolvePause(r: Reply): void {
    for (const [id, overlap] of r.overlaps) {
      const s = this.speakers.get(id);
      if (!s) continue;
      const text = words(turnText(s)).slice(overlap.wordsBefore).join(' ');
      if (contentWordCount(text) > 0) {
        s.interruptedAgent = true;
        this.stop('barge_in', id, `${s.participant.name} started talking`);
        return;
      }
    }
    const stillSounding = [...r.overlaps.keys()].some((id) => {
      const s = this.speakers.get(id);
      return s && (s.speaking || s.awaitingFinal);
    });
    if (stillSounding) {
      if (this.now - r.pausedAt >= this.config.timing.resumeWindow) {
        this.stop('barge_in', r.pausedBy, 'the interruption went on too long to pick up again');
      }
      return;
    }
    if (this.silence() < 300) return;
    r.phase = 'speaking';
    r.overlaps.clear();
    this.setGain(r, 1);
    this.out.push({ type: 'resume_playback', replyId: r.id });
    this.decide('resume', 'it was only noise, picking up where it left off');
  }

  private stop(reason: StopReason, by: SpeakerId | null, why: string): void {
    const r = this.reply;
    if (!r) return;
    this.out.push({ type: 'stop_playback', replyId: r.id, reason });
    this.lastAgent = {
      endedAt: this.now,
      to: by ? [by, ...r.trigger.turns.map((t) => t.speaker)] : r.trigger.turns.map((t) => t.speaker),
      askedQuestion: false,
      othersSpokeSince: false,
    };
    this.reply = null;
    this.decide('yield', why, by ? { speaker: by } : undefined);
  }

  private endReply(spokenText: string): void {
    const r = this.reply;
    if (!r) return;
    const askers = r.trigger.turns.map((t) => t.speaker);
    if (askers.some((id) => this.speakers.get(id)?.participant.isAgent)) this.agentChain++;
    this.lastAgent = {
      endedAt: this.now,
      to: askers.length > 0 ? askers : [...this.speakers.keys()],
      askedQuestion: /\?\s*$/.test(spokenText),
      othersSpokeSince: false,
    };
    this.reply = null;
  }

  // ----------------------------------------------------------------- outputs

  private discard(reason: DiscardReason, why: string, speaker?: SpeakerId): void {
    const r = this.reply;
    if (!r) return;
    this.out.push({ type: 'discard_reply', replyId: r.id, reason });
    this.reply = null;
    this.setHand(false, why);
    this.decide('discard', why, speaker ? { speaker } : undefined);
  }

  private setGain(r: Reply, gain: number): void {
    if (r.gain === gain) return;
    r.gain = gain;
    this.out.push({ type: 'set_gain', replyId: r.id, gain });
    if (gain < 1) this.decide('duck', 'someone is talking over it, lowering its voice');
  }

  private setHand(raised: boolean, reason: string): void {
    if (this.handRaised === raised) return;
    this.handRaised = raised;
    this.out.push({ type: 'hand', raised, reason });
  }

  private decide(kind: Decision['kind'], reason: string, about?: Turn | { speaker: SpeakerId }): void {
    const decision: Decision = { at: this.now, kind, reason };
    if (about) {
      decision.speaker = about.speaker;
      if ('addressee' in about) {
        decision.confidence = Math.round(about.addressee.agentProbability * 100) / 100;
        decision.signals = about.addressee.signals;
      }
    }
    this.out.push({ type: 'decision', decision });
  }

  private nameOf(id: SpeakerId): string {
    return this.speakers.get(id)?.participant.name ?? id;
  }

  private publishState(): void {
    const r = this.reply;
    let next: FloorState;
    if (this.muted) next = 'muted';
    else if (r?.phase === 'speaking') next = r.gain < 1 ? 'ducked' : 'speaking';
    else if (r?.phase === 'paused') next = 'paused';
    else if (r && this.handRaised) next = 'holding';
    else if (r) next = 'preparing';
    else next = this.anyoneActive() ? 'listening' : 'idle';
    if (next !== this.state) {
      this.state = next;
      this.out.push({ type: 'floor_state', state: next });
    }
  }
}

const unspoken = (r: Reply) => r.phase === 'preparing' || r.phase === 'ready';

function turnText(s: SpeakerState): string {
  return [...s.segments, s.partial].filter(Boolean).join(' ');
}

/** Like `turnText`, but keeps pauses as clause breaks: "hold on [pause] Kabir, can you…" calls Kabir. */
function clauses(s: SpeakerState): string {
  return [...s.segments, s.partial]
    .filter(Boolean)
    .map((x, i, all) => (i < all.length - 1 && !/[.?!,;]$/.test(x) ? `${x};` : x))
    .join(' ');
}
