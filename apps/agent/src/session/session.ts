import {
  AGENT_IDENTITY_PREFIX,
  type AgentMessage,
  type AgentSettings,
  ClientMessage,
  decodeMessage,
  encodeMessage,
  PeerMessage,
} from '@interject/contracts';
import {
  type EngineEffect,
  type EngineEvent,
  FloorController,
  makeConfig,
  nameUse,
  type ReplyTrigger,
} from '@interject/engine';
import { z } from 'zod';
import type { SpeechScorer } from '../audio/vad.ts';
import { type ChatMessage, collect, type LanguageModel, type Providers, type Voice } from '../providers/types.ts';
import type { MeetingTransport, RemoteSpeaker } from '../transport/types.ts';
import { type Moment, VoiceListener } from '../voice/listener.ts';
import { EchoGuard } from './echo.ts';
import { type Interjection, Interjector } from './interjector.ts';
import { ConversationMemory, type Utterance } from './memory.ts';
import { Microphone } from './microphone.ts';
import { Player } from './player.ts';
import { catchUpMessages, chatMessages, condenseMessages, type PromptContext, replyMessages } from './prompts.ts';
import { PASS, type ReplyOutcome, ReplyPipeline } from './reply.ts';
import { type Found, sources, withSearch } from './research.ts';
import { listenFor } from './vocabulary.ts';

const TICK_MS = 20;
const Incoming = z.union([ClientMessage, PeerMessage]);
/** Typed questions wait their turn; beyond this many, the oldest is dropped. */
const MAX_CHAT_BACKLOG = 3;
const CATCH_UP_COOLDOWN_MS = 30_000;
/** The free allowance is for a month. One call, or one guest who likes asking, must not use it up. */
const MAX_SEARCHES = 40;

export interface SessionLogger {
  info(o: object, msg: string): void;
  warn(o: object, msg: string): void;
  error(o: object, msg: string): void;
}

export interface SessionMetrics {
  reply(kind: string, ms: { total: number; model: number; voice: number } | null): void;
  bargeIn(): void;
  decision(kind: string): void;
  transcribed(seconds: number): void;
  providerError(provider: string): void;
  searched(): void;
}

export interface SessionOptions {
  meetingId: string;
  title: string;
  settings: AgentSettings;
  /** LiveKit identity of the person the agent stands in for. If they join, it steps back. */
  principalId: string | null;
  /** What was said before this worker took over, oldest first. */
  history: Utterance[];
  transport: MeetingTransport;
  providers: Providers;
  createScorer: () => SpeechScorer;
  saveTurn: (u: Utterance) => void;
  log: SessionLogger;
  metrics: SessionMetrics;
  speculative: boolean;
  /** A copy of the principal's own voice, used while standing in for them. */
  ownVoice?: Voice & { readonly working: boolean; prepare?(text: string): void };
  /** Whether this person lets Nova learn their voice from meetings. */
  mayLearnFrom?: (participantId: string) => Promise<boolean>;
  /** Gets the clearest moments of such a person when they leave or the call ends. */
  saveMoments?: (participantId: string, moments: Moment[]) => void;
  /** Leave after this long with nobody else in the call. */
  emptyTimeoutMs?: number;
  maxDurationMs?: number;
}

export type EndReason = 'empty' | 'stopped' | 'disconnected' | 'failed';

interface LiveReply {
  id: string;
  trigger: ReplyTrigger;
  pipeline: ReplyPipeline;
  player: Player | null;
  startedAt: number;
  found: Found | null;
}

/** One agent in one call: wires microphones, the engine, the model and the voice together. */
export class MeetingSession {
  private readonly floor: FloorController;
  private readonly memory = new ConversationMemory();
  private readonly echo = new EchoGuard();
  private readonly interjector: Interjector;
  private readonly people = new Map<string, RemoteSpeaker>();
  private readonly mics = new Map<string, Microphone>();
  private readonly replies = new Map<string, LiveReply>();
  private readonly suggestions = new Map<string, string>();
  private readonly listeners = new Map<string, VoiceListener>();
  private readonly talking = new Set<string>();
  private readonly captionIds = new Map<string, number>();
  private readonly revisions = new Set<Promise<void>>();
  private timer: NodeJS.Timeout | null = null;
  private introduced = false;
  private condensing = false;
  private readonly chatBacklog: Array<{ from: string; text: string }> = [];
  private chatting = false;
  private chatId = 0;
  private searches = 0;
  private readonly caughtUpAt = new Map<string, number>();
  private readonly startedAt: number;
  private emptySince: number | null;
  private lastNotice = '';
  private finish!: (r: EndReason) => void;
  private finished = false;
  /** Resolves when the agent is out of the call. */
  readonly done: Promise<EndReason>;

  constructor(private readonly o: SessionOptions) {
    const { settings } = o;
    this.done = new Promise((resolve) => {
      this.finish = resolve;
    });
    this.floor = new FloorController(
      makeConfig({
        agentId: this.agentId,
        agentName: settings.name,
        aliases: this.aliases(false),
        proactivity: settings.proactivity,
        canInterrupt: settings.canInterrupt,
        speculative: o.speculative,
      }),
    );
    for (const u of o.history) {
      this.memory.add(u);
      if (u.isAgent) this.introduced = true;
    }
    this.interjector = new Interjector(
      o.providers.llm,
      () => this.promptContext(),
      (i) => this.onInterjection(i),
      (e) => this.providerProblem('llm', e, false),
    );
    this.emptySince = this.startedAt = this.now();
  }

  private get agentId(): string {
    return `${AGENT_IDENTITY_PREFIX}${this.o.meetingId}`;
  }
  // Wall-clock based so it can be stored, but it never jumps when the system clock is adjusted.
  private now = () => performance.timeOrigin + performance.now();

  private aliases(principalPresent: boolean): string[] {
    const { mode, principalName } = this.o.settings;
    if (mode !== 'delegate' || principalPresent) return [];
    return [principalName];
  }

  async start(): Promise<void> {
    await this.o.transport.connect({
      onJoin: (p) => this.onJoin(p),
      onLeave: (id) => this.onLeave(id),
      onAudio: (id, samples) => this.mics.get(id)?.push(samples),
      onVoice: (id, samples) => this.listeners.get(id)?.hear(samples, this.now()),
      onData: (id, data) => this.onData(id, data),
      onDisconnected: (reason) => {
        this.o.log.warn({ reason }, 'lost the call');
        void this.end(reason === 'ROOM_DELETED' ? 'stopped' : 'disconnected');
      },
    });
    this.timer = setInterval(() => this.tick(), TICK_MS);
    // Its first words are always the same, so they can be ready before anybody asks.
    const introduction = this.introduction();
    if (introduction && this.ownVoice()) this.o.ownVoice?.prepare?.(introduction);
  }

  stop(reason: EndReason = 'stopped'): Promise<EndReason> {
    void this.end(reason);
    return this.done;
  }

  private async end(reason: EndReason): Promise<void> {
    if (this.finished) return;
    this.finished = true;
    if (this.timer) clearInterval(this.timer);
    for (const id of [...this.replies.keys()]) this.silence(id);
    for (const mic of this.mics.values()) this.closeMic(mic);
    this.mics.clear();
    await Promise.all(this.revisions);
    for (const id of [...this.listeners.keys()]) this.handOver(id);
    await this.o.transport.close().catch((err) => this.o.log.warn({ err }, 'leaving the call failed'));
    this.finish(reason);
  }

  // ------------------------------------------------------------------ people

  private onJoin(p: RemoteSpeaker): void {
    if (p.id === this.agentId || this.finished) return;
    this.people.set(p.id, p);
    if (!p.isAgent) this.emptySince = null;
    this.send({
      type: 'participant_joined',
      at: this.now(),
      participant: { id: p.id, name: p.name, isAgent: p.isAgent },
    });

    const { settings, principalId } = this.o;
    if (p.id === principalId && settings.mode === 'delegate') {
      this.floor.configure({ aliases: this.aliases(true) });
      this.broadcast({
        t: 'notice',
        level: 'info',
        text: `${p.name} is here, so ${settings.name} will only answer to its own name.`,
      });
    }

    void this.learnFrom(p);

    // Everybody else is about to say this name.
    for (const mic of this.mics.values()) mic.expect(this.vocabulary());

    // A dropped connection can rejoin before the old one is reported as gone.
    const old = this.mics.get(p.id);
    if (old) this.closeMic(old);
    this.mics.set(
      p.id,
      new Microphone(
        this.o.createScorer(),
        this.o.providers.transcriber,
        p.id,
        this.vocabulary(),
        {
          onSpeechStart: (at) => {
            this.listeners.get(p.id)?.started(at, this.talking.size === 0 && !this.isTalking());
            this.talking.add(p.id);
            this.disturb(p.id);
            this.send({ type: 'speech_started', at, speaker: p.id });
          },
          onSpeechEnd: (at, lastVoiceAt) => {
            this.talking.delete(p.id);
            this.listeners.get(p.id)?.ended(lastVoiceAt);
            this.send({ type: 'speech_ended', at, speaker: p.id, lastVoiceAt });
          },
          onTranscript: (text, final, at) => this.onTranscript(p, text, final, at),
          onError: (e) => this.providerProblem(this.o.providers.transcriber.name, e, true),
        },
        this.now,
      ),
    );
  }

  private vocabulary() {
    const people = [...this.people.values()].filter((x) => !x.isAgent).map((x) => x.name);
    return listenFor(this.o.settings, this.o.title, people);
  }

  private onLeave(id: string): void {
    const p = this.people.get(id);
    if (!p) return;
    this.people.delete(id);
    const mic = this.mics.get(id);
    if (mic) this.closeMic(mic);
    this.mics.delete(id);
    this.talking.delete(id);
    this.handOver(id);
    this.send({ type: 'participant_left', at: this.now(), speaker: id });
    if (id === this.o.principalId) this.floor.configure({ aliases: this.aliases(false) });
    if (![...this.people.values()].some((x) => !x.isAgent)) this.emptySince = this.now();
  }

  // ----------------------------------------------------- learning a voice

  private async learnFrom(p: RemoteSpeaker): Promise<void> {
    const { mayLearnFrom, saveMoments, transport, settings, log } = this.o;
    if (!mayLearnFrom || !saveMoments || !transport.listenClosely || this.listeners.has(p.id)) return;
    try {
      if (!(await mayLearnFrom(p.id)) || this.finished || !this.people.has(p.id)) return;
    } catch (err) {
      log.warn({ err }, 'could not look up whether to learn a voice');
      return;
    }
    this.listeners.set(p.id, new VoiceListener());
    transport.listenClosely(p.id);
    // Only the person themselves is told, and every time.
    this.tell(p.id, {
      t: 'notice',
      level: 'info',
      text: `${settings.name} is learning your voice from this meeting. You can turn this off in Settings.`,
    });
  }

  private handOver(id: string): void {
    const listener = this.listeners.get(id);
    this.listeners.delete(id);
    const moments = listener?.take() ?? [];
    if (moments.length > 0) this.o.saveMoments?.(id, moments);
  }

  private disturb(by: string): void {
    for (const [id, l] of this.listeners) if (id !== by) l.disturbed();
  }
  private isTalking(): boolean {
    return [...this.replies.values()].some((r) => r.player);
  }

  private closeMic(mic: Microphone): void {
    mic.close();
    this.o.metrics.transcribed(mic.transcribedSeconds);
  }

  private onTranscript(p: RemoteSpeaker, heard: string, final: boolean, at: number): void {
    let text = heard;
    if (text && this.echo.isAgentEcho(text, at)) text = '';
    else if (text && final && this.echo.isCrosstalk(p.id, text, at)) text = '';

    // An echo in the middle of a turn would otherwise come back with everything said after it.
    if (heard && !text && final) void this.mics.get(p.id)?.commit();
    // It stays open for corrections until the turn is over. Only "nothing after all" is certain now.
    if (text || final) this.caption(p.id, p.name, text, !text);
    this.send({ type: 'transcript', at, speaker: p.id, text, final, whole: true });
    if (text && !final) this.interjector.considerPartial(p.id, p.name, text, at);
  }

  /** One caption for each turn, which grows and improves while the person talks. */
  private caption(id: string, name: string, text: string, final: boolean): void {
    const captionId = final ? this.closeCaption(id) : `${id}#${this.captionIds.get(id) ?? 0}`;
    this.broadcast({ t: 'caption', id: captionId, speakerId: id, speakerName: name, isAgent: false, text, final });
  }

  /** The next words get a caption of their own. */
  private closeCaption(id: string): string {
    const n = this.captionIds.get(id) ?? 0;
    this.captionIds.set(id, n + 1);
    return `${id}#${n}`;
  }

  /** The answer is already on its way. The record waits a moment for the most accurate version of the words. */
  private revise(u: Utterance, better: Promise<string>): void {
    const id = this.closeCaption(u.speakerId);
    const done = better.then((text) => {
      // Never lose what was understood to a revision that got less.
      if (text.length > u.text.length / 2) u.text = text;
      const { speakerId, speakerName, text: best } = u;
      this.broadcast({ t: 'caption', id, speakerId, speakerName, isAgent: false, text: best, final: true });
      this.o.saveTurn(u);
    });
    this.revisions.add(done);
    void done.finally(() => this.revisions.delete(done));
  }

  private onData(id: string, data: Uint8Array): void {
    const message = decodeMessage(Incoming, data);
    const from = this.people.get(id);
    if (!message || !from) return;
    if (message.t === 'chat') this.onChat(from, message.text);
    if (message.t !== 'command') return;
    this.o.log.info({ by: id, command: message.command }, 'command');
    if (message.command === 'catch_up') void this.catchUp(from);
    else this.send({ type: 'command', at: this.now(), command: message.command });
  }

  // -------------------------------------------------------------------- chat

  private onChat(from: RemoteSpeaker, text: string): void {
    const at = this.now();
    this.record({
      speakerId: from.id,
      speakerName: from.name,
      isAgent: from.isAgent,
      text,
      startedAt: at,
      endedAt: at,
      interrupted: false,
      viaChat: true,
    });
    if (from.isAgent || !this.isForAgent(text)) return;
    this.chatBacklog.push({ from: from.name, text });
    if (this.chatBacklog.length > MAX_CHAT_BACKLOG) this.chatBacklog.shift();
    void this.answerChat();
  }

  private isForAgent(text: string): boolean {
    const names = [this.o.settings.name, ...this.aliases(this.people.has(this.o.principalId ?? ''))];
    if (names.some((n) => text.toLowerCase().includes(`@${n.toLowerCase()}`))) return true;
    const use = nameUse(text, names);
    if (use === 'vocative' || use === 'relayed') return true;
    return [...this.people.values()].filter((p) => !p.isAgent).length === 1;
  }

  /** One at a time, so answers stay in order and a burst of messages cannot use up the quota at once. */
  private async answerChat(): Promise<void> {
    if (this.chatting) return;
    this.chatting = true;
    try {
      for (let next = this.chatBacklog.shift(); next && !this.finished; next = this.chatBacklog.shift()) {
        let found: Found | null = null;
        const llm = this.researcher(false, (f) => {
          found = f;
        });
        const answer = await this.write(chatMessages(this.promptContext(true), next.from, next.text), llm);
        if (!answer || this.finished) continue;
        const text = found ? `${answer}\n\n${sources(found)}` : answer;
        const at = this.now();
        this.broadcast({ t: 'chat', id: `agent-${++this.chatId}`, text, private: false });
        this.record({
          speakerId: this.agentId,
          speakerName: this.o.settings.name,
          isAgent: true,
          text,
          startedAt: at,
          endedAt: at,
          interrupted: false,
          viaChat: true,
        });
      }
    } finally {
      this.chatting = false;
    }
  }

  private async catchUp(reader: RemoteSpeaker): Promise<void> {
    const at = this.now();
    if (at - (this.caughtUpAt.get(reader.id) ?? Number.NEGATIVE_INFINITY) < CATCH_UP_COOLDOWN_MS) return;
    this.caughtUpAt.set(reader.id, at);
    const text =
      this.memory.all.length === 0
        ? 'Nothing has been said since I joined.'
        : await this.write(catchUpMessages(this.promptContext(), reader.name));
    if (!text || this.finished) return;
    const message: AgentMessage = { t: 'chat', id: `agent-${++this.chatId}`, text, private: true };
    this.tell(reader.id, message);
  }

  /** A typed answer, or null if there is nothing to say or the model failed. */
  private async write(messages: ChatMessage[], llm = this.o.providers.llm): Promise<string | null> {
    try {
      const text = (await collect(llm.stream(messages, { patienceMs: 8000 }))).trim();
      return text && !text.startsWith(PASS) ? text : null;
    } catch (e) {
      this.providerProblem('reply', e as Error, true);
      return null;
    }
  }

  // ------------------------------------------------------------------ engine

  private tick(): void {
    const at = this.now();
    for (const mic of this.mics.values()) mic.tick(at);
    this.send({ type: 'tick', at });
    if (this.o.maxDurationMs && at - this.startedAt > this.o.maxDurationMs) {
      this.broadcast({
        t: 'notice',
        level: 'info',
        text: `${this.o.settings.name} has reached its time limit and left the call.`,
      });
      void this.end('stopped');
      return;
    }
    if (this.emptySince !== null && at - this.emptySince > (this.o.emptyTimeoutMs ?? 180_000)) void this.end('empty');
  }

  private send(event: EngineEvent): void {
    if (this.finished) return;
    for (const fx of this.floor.dispatch(event)) this.apply(fx);
  }

  private apply(fx: EngineEffect): void {
    switch (fx.type) {
      case 'prepare_reply':
        this.prepare(fx.replyId, fx.trigger);
        return;
      case 'discard_reply':
        this.silence(fx.replyId);
        return;
      case 'start_playback':
        void this.play(fx.replyId);
        return;
      case 'pause_playback':
        this.replies.get(fx.replyId)?.player?.pause();
        return;
      case 'resume_playback':
        this.replies.get(fx.replyId)?.player?.unpause();
        return;
      case 'stop_playback': {
        this.o.metrics.bargeIn();
        this.recordSpoken(fx.replyId, true);
        this.silence(fx.replyId);
        return;
      }
      case 'set_gain':
        this.replies.get(fx.replyId)?.player?.setGain(fx.gain);
        return;
      case 'hand':
        this.broadcast({ t: 'hand', raised: fx.raised, reason: fx.reason });
        return;
      case 'floor_state':
        this.broadcast({ t: 'state', state: fx.state });
        return;
      case 'turn_committed': {
        const { turn } = fx;
        const speakerName = this.nameOf(turn.speaker);
        const mic = this.mics.get(turn.speaker);
        const said: Utterance = {
          speakerId: turn.speaker,
          speakerName,
          isAgent: this.people.get(turn.speaker)?.isAgent ?? false,
          text: turn.text,
          startedAt: turn.startedAt,
          endedAt: turn.endedAt,
          interrupted: false,
        };
        this.remember(said);
        this.revise(said, mic?.commit() ?? Promise.resolve(turn.text));
        if (turn.addressee.target.kind !== 'agent') this.interjector.considerTurn(turn, speakerName, turn.endedAt);
        return;
      }
      case 'decision': {
        const { speaker, ...d } = fx.decision;
        this.o.metrics.decision(d.kind);
        this.broadcast({ t: 'decision', ...d, ...(speaker ? { speakerName: this.nameOf(speaker) } : {}) });
        return;
      }
    }
  }

  // ----------------------------------------------------------------- replies

  private prepare(id: string, trigger: ReplyTrigger): void {
    const { settings, providers } = this.o;
    const pipeline = new ReplyPipeline({
      voice: this.ownVoice() ?? providers.voice,
      voiceId: settings.voice,
      preamble: this.introduction(),
      now: this.now,
      onFirstAudio: () => this.send({ type: 'reply_ready', at: this.now(), replyId: id }),
    });
    const reply: LiveReply = { id, trigger, pipeline, player: null, startedAt: 0, found: null };
    this.replies.set(id, reply);

    const suggestion = trigger.kind === 'interjection' ? this.suggestions.get(trigger.reason) : undefined;
    this.suggestions.clear();
    // For an interjection the words already exist: they came with the decision to speak up.
    let run: Promise<ReplyOutcome>;
    if (suggestion) {
      run = pipeline.fromText([this.introduction(), suggestion].filter(Boolean).join(' '));
    } else if (trigger.kind === 'open_question') {
      // Nobody asked the agent. It may help if it knows, but not go looking.
      run = pipeline.fromModel(providers.llm, replyMessages(this.promptContext(), trigger));
    } else {
      const llm = this.researcher(true, (f) => {
        reply.found = f;
      });
      run = pipeline.fromModel(llm, replyMessages(this.promptContext(true), trigger));
    }
    void run.then((outcome) => {
      if (outcome.ok || outcome.reason === 'cancelled' || this.finished) return;
      this.replies.delete(id);
      this.o.metrics.reply(outcome.reason, null);
      if (outcome.error) this.providerProblem('reply', outcome.error, true);
      this.send({
        type: 'reply_failed',
        at: this.now(),
        replyId: id,
        reason: outcome.reason === 'declined' ? 'declined' : 'error',
      });
    });
  }

  /** A stand-in always says what it is before anything else. This is not left to the model. */
  private introduction(): string | undefined {
    const { mode, name, principalName } = this.o.settings;
    if (mode !== 'delegate' || this.introduced) return undefined;
    const intro = `Hi, this is ${name}, an AI standing in for ${principalName}.`;
    // Sounding like somebody makes it more important, not less, to say who is not in the room.
    return this.ownVoice() ? `${intro} You are hearing a copy of their voice.` : intro;
  }

  /** Two of the same voice in one room would confuse everybody, so not while the person is here. */
  private ownVoice(): Voice | null {
    const { ownVoice, settings, principalId } = this.o;
    if (!ownVoice?.working || settings.mode !== 'delegate') return null;
    return principalId && this.people.has(principalId) ? null : ownVoice;
  }

  private async play(id: string): Promise<void> {
    const r = this.replies.get(id);
    if (!r) return;
    r.startedAt = this.now();
    this.disturb(this.agentId);
    r.player = new Player(r.pipeline.buffer, this.o.transport.sink);
    if (this.o.settings.mode === 'delegate') this.introduced = true;
    this.reportLatency(r);
    const captions = setInterval(() => this.captionAgent(r, false), 200);
    try {
      if (!(await r.player.play())) return;
      const spoken = r.pipeline.buffer.text;
      this.recordSpoken(id, false);
      this.replies.delete(id);
      this.send({ type: 'reply_finished', at: this.now(), replyId: id, spokenText: spoken });
    } catch (err) {
      this.o.log.error({ err }, 'playback failed');
      this.replies.delete(id);
      this.send({ type: 'reply_failed', at: this.now(), replyId: id, reason: 'error' });
    } finally {
      clearInterval(captions);
    }
  }

  private captionAgent(r: LiveReply, final: boolean, text = r.pipeline.buffer.text): void {
    this.echo.agentSaying(text, this.now() + 1500);
    this.broadcast({
      t: 'caption',
      id: `agent#${r.id}`,
      speakerId: this.agentId,
      speakerName: this.o.settings.name,
      isAgent: true,
      text,
      final,
    });
  }

  private reportLatency(r: LiveReply): void {
    const asked = r.trigger.turns.at(-1)?.endedAt;
    const { requestedAt, firstSentenceAt, firstAudioAt } = r.pipeline.timings;
    const ms = {
      total: r.startedAt - (asked ?? requestedAt),
      model: firstSentenceAt - requestedAt,
      voice: firstAudioAt - firstSentenceAt,
    };
    this.o.metrics.reply(r.trigger.kind, asked ? ms : null);
    this.broadcast({
      t: 'latency',
      replyId: r.id,
      totalMs: Math.round(ms.total),
      modelMs: Math.round(ms.model),
      voiceMs: Math.round(ms.voice),
    });
  }

  /** Stores only what was audible, so the agent never refers back to words nobody heard. */
  private recordSpoken(id: string, interrupted: boolean): void {
    const r = this.replies.get(id);
    if (!r?.player) return;
    const text = interrupted ? r.player.stop() : r.pipeline.buffer.text;
    this.captionAgent(r, true, text);
    if (!text) return;
    this.record({
      speakerId: this.agentId,
      speakerName: this.o.settings.name,
      isAgent: true,
      text,
      startedAt: r.startedAt,
      endedAt: this.now(),
      interrupted,
    });
    if (r.found) this.showSources(r.found);
  }

  /** A voice cannot give a link, so they go into the chat and the saved transcript. The model need not read them again. */
  private showSources(found: Found): void {
    const at = this.now();
    const text = sources(found);
    this.broadcast({ t: 'chat', id: `agent-${++this.chatId}`, text, private: false });
    this.o.saveTurn({
      speakerId: this.agentId,
      speakerName: this.o.settings.name,
      isAgent: true,
      text,
      startedAt: at,
      endedAt: at,
      interrupted: false,
      viaChat: true,
    });
  }

  /** Not while standing in for somebody: then it says only what that person wrote down. */
  private get maySearch(): boolean {
    const { providers, settings } = this.o;
    return (
      Boolean(providers.search) && settings.webSearch && settings.mode !== 'delegate' && this.searches < MAX_SEARCHES
    );
  }

  /** The model, with the web if that is allowed here. */
  private researcher(aloud: boolean, onFound: (f: Found) => void): LanguageModel {
    const { llm, search } = this.o.providers;
    if (!search || !this.maySearch) return llm;
    return withSearch({
      llm,
      search,
      aloud,
      onFound,
      onSearch: () => {
        this.searches++;
        this.o.metrics.searched();
      },
      onProblem: (e) => this.providerProblem('search', e, false),
    });
  }

  private silence(id: string): void {
    const r = this.replies.get(id);
    if (!r) return;
    this.replies.delete(id);
    r.player?.stop();
    r.pipeline.cancel();
  }

  private onInterjection(i: Interjection): void {
    this.suggestions.set(i.reason, i.say);
    this.send({ type: 'interjection', at: this.now(), urgency: i.urgency, reason: i.reason });
  }

  // ------------------------------------------------------------------ shared

  private record(u: Utterance): void {
    this.remember(u);
    this.o.saveTurn(u);
  }

  private remember(u: Utterance): void {
    this.memory.add(u);
    const backlog = this.memory.backlog();
    if (!backlog || this.condensing || this.o.providers.llm.headroom() < 0.2) return;
    this.condensing = true;
    collect(this.o.providers.llm.stream(condenseMessages(backlog.text), { tier: 'fast', patienceMs: 60_000 }))
      .then((summary) => this.memory.condense(summary.trim(), backlog.upTo))
      .catch((err) => this.o.log.warn({ err }, 'could not condense the transcript'))
      .finally(() => {
        this.condensing = false;
      });
  }

  /** `search`: the request will come with the means to look things up, if that is allowed at all. */
  private promptContext(search = false): PromptContext {
    return {
      canSearch: search && this.maySearch,
      settings: this.o.settings,
      meetingTitle: this.o.title,
      people: [...this.people.values()].map((p) => (p.isAgent ? `${p.name} (AI)` : p.name)),
      memory: this.memory,
      nameOf: (id) => this.nameOf(id),
    };
  }

  private nameOf(id: string): string {
    return this.people.get(id)?.name ?? 'Someone who left';
  }

  /** For messages everybody should see that do not come from the conversation. */
  announce(level: 'info' | 'warning', text: string): void {
    if (!this.finished) this.broadcast({ t: 'notice', level, text });
  }

  private tell(id: string, message: AgentMessage): void {
    this.o.transport.sendData(encodeMessage(message), true, [id]);
  }

  private broadcast(message: AgentMessage): void {
    // Live captions are replaced a moment later, so they may be dropped. Everything else may not.
    const reliable = message.t !== 'caption' || message.final;
    this.o.transport.sendData(encodeMessage(message), reliable);
  }

  private providerProblem(provider: string, error: Error, tell: boolean): void {
    this.o.metrics.providerError(provider);
    this.o.log.error({ provider, err: error }, 'provider problem');
    if (!tell) return;
    const status = (error as { status?: number }).status;
    const what = provider === 'reply' ? 'answer' : 'hear everyone';
    const text =
      status === 429
        ? `${this.o.settings.name} has used up its free quota for now, so it cannot ${what}.`
        : status === 401 || status === 403
          ? `${this.o.settings.name} cannot ${what}: an API key was rejected.`
          : `${this.o.settings.name} is having trouble and may not ${what}.`;
    if (text === this.lastNotice) return;
    this.lastNotice = text;
    this.broadcast({ t: 'notice', level: 'warning', text });
  }
}
