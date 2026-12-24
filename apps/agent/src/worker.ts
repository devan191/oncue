import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { USER_IDENTITY_PREFIX, type VoiceMaker } from '@interject/contracts';
import { type DatabaseHandle, JOBS_CHANNEL, type Job, type JobKind, JobQueue } from '@interject/db';
import type pg from 'pg';
import type { Logger } from 'pino';
import type { SpeechScorer } from './audio/vad.ts';
import { activeSessions, jobResults, sessionMetrics } from './metrics.ts';
import { ProviderError, type Providers } from './providers/types.ts';
import { writeRecap } from './recap.ts';
import { MeetingSession } from './session/session.ts';
import { type MeetingRow, MeetingStore, TurnWriter } from './store.ts';
import type { MeetingTransport } from './transport/types.ts';
import { fitOnline, fitVoice, SAME_PERSON, VoiceProblem } from './voice/fitting.ts';
import type { Moment } from './voice/listener.ts';
import { OwnVoice } from './voice/own-voice.ts';
import { similarity } from './voice/speaker.ts';
import { type Learner, VoiceStore } from './voice/store.ts';
import type { VoiceEngine, VoiceSpeaker } from './voice/studio.ts';

export interface WorkerOptions {
  handle: DatabaseHandle;
  providers: Providers;
  createScorer: () => SpeechScorer;
  createTransport: (meeting: MeetingRow) => MeetingTransport;
  maxSessions: number;
  speculative: boolean;
  /** Absent if the voice models are not installed. */
  voices?: VoiceEngine;
  /** Copies voices with a service instead, for people who agreed to that. Not used if the models are installed. */
  onlineVoices?: VoiceSpeaker;
  log: Logger;
  leaseMs?: number;
  pollMs?: number;
  emptyTimeoutMs?: number;
  maxDurationMs?: number;
}

const VOICE_LEASE_MS = 60_000;
/** The website stops offering a copy when nobody has said for ten minutes that they can make one. */
const ANNOUNCE_MS = 120_000;

/**
 * Takes jobs from Postgres: attend a call, or write a recap. Run as many workers as you like; each
 * job has exactly one owner at a time, and a crashed worker's calls move to another one.
 */
export class Worker {
  readonly id = `${hostname()}-${randomUUID().slice(0, 8)}`;
  private readonly queue: JobQueue;
  private readonly store: MeetingStore;
  private readonly voices: VoiceStore;
  private fitting: Promise<void> | null = null;
  private readonly running = new Map<string, { kind: JobKind; done: Promise<void>; handBack: () => void }>();
  private readonly leaseMs: number;
  private listener: pg.PoolClient | null = null;
  private timer: NodeJS.Timeout | null = null;
  private announcing: NodeJS.Timeout | null = null;
  private polling = false;
  private again = false;
  private stopping = false;

  constructor(private readonly o: WorkerOptions) {
    this.queue = new JobQueue(o.handle.db);
    this.store = new MeetingStore(o.handle.db);
    this.voices = new VoiceStore(o.handle.db);
    this.leaseMs = o.leaseMs ?? 30_000;
  }

  get sessions(): number {
    return [...this.running.values()].filter((r) => r.kind === 'attend').length;
  }

  private get maker(): VoiceMaker | null {
    return this.o.voices ? 'here' : this.o.onlineVoices ? 'online' : null;
  }

  async start(): Promise<void> {
    await this.listen();
    const { maker } = this;
    if (maker) {
      const announce = () =>
        this.voices.announce(maker).catch((err) => this.o.log.warn({ err }, 'could not say that voices work here'));
      this.announcing = setInterval(announce, ANNOUNCE_MS);
      await announce();
    }
    // Notifications make it instant; polling makes it certain.
    this.timer = setInterval(() => {
      if (!this.listener) void this.listen();
      void this.poll();
    }, this.o.pollMs ?? 2000);
    await this.poll();
    this.o.log.info({ worker: this.id, maxSessions: this.o.maxSessions }, 'worker ready');
  }

  private async listen(): Promise<void> {
    try {
      const client = await this.o.handle.pool.connect();
      client.on('notification', () => void this.poll());
      client.on('error', () => {
        this.listener = null;
        client.release(true);
      });
      await client.query(`listen ${JOBS_CHANNEL}`);
      this.listener = client;
    } catch (err) {
      this.o.log.warn({ err }, 'cannot listen for jobs, falling back to polling');
    }
  }

  private async poll(): Promise<void> {
    if (this.polling) {
      this.again = true;
      return;
    }
    this.polling = true;
    try {
      do {
        this.again = false;
        while (!this.stopping) {
          const kinds: JobKind[] = [];
          if (this.sessions < this.o.maxSessions) kinds.push('attend');
          // One recap at a time: it shares the model quota with live calls.
          if (![...this.running.values()].some((r) => r.kind === 'recap')) kinds.push('recap');
          const job = await this.queue.claim(this.id, kinds, this.leaseMs);
          if (!job) break;
          this.run(job);
        }
        if (!this.stopping) await this.fitNext();
      } while (this.again && !this.stopping);
    } catch (err) {
      this.o.log.error({ err }, 'could not claim jobs');
    } finally {
      this.polling = false;
    }
  }

  private run(job: Job): void {
    const log = this.o.log.child({ job: job.id, kind: job.kind, meeting: job.meetingId, attempt: job.attempts });
    let handBack = () => {};
    const done = (job.kind === 'attend' ? this.attend(job, log, (f) => (handBack = f)) : this.recap(job, log))
      .then((result) => jobResults.inc({ kind: job.kind, result }))
      .catch(async (err) => {
        log.error({ err }, 'job failed');
        jobResults.inc({ kind: job.kind, result: 'error' });
        const fatal = err instanceof ProviderError && (err.status === 401 || err.status === 403);
        await this.queue.fail(job, err instanceof Error ? err.message : String(err), fatal).catch(() => {});
      })
      .finally(() => {
        this.running.delete(job.id);
        activeSessions.set(this.sessions);
        void this.poll();
      });
    this.running.set(job.id, { kind: job.kind, done, handBack: () => handBack() });
    activeSessions.set(this.sessions);
  }

  private async attend(job: Job, log: Logger, onHandBack: (f: () => void) => void): Promise<string> {
    const meeting = await this.store.meeting(job.meetingId);
    if (!meeting || meeting.status === 'ended') {
      await this.queue.complete(job);
      return 'skipped';
    }
    const writer = new TurnWriter(this.store, meeting.id, (err) => log.error({ err }, 'a turn could not be saved'));
    const own = await this.ownVoice(meeting, log, () =>
      session.announce('info', `${meeting.agent.name} is using its own voice from now on.`),
    );
    const learners = new Map<string, Learner>();
    const learned: Promise<void>[] = [];
    const session: MeetingSession = new MeetingSession({
      meetingId: meeting.id,
      title: meeting.title,
      settings: meeting.agent,
      principalId: `${USER_IDENTITY_PREFIX}${meeting.ownerId}`,
      history: await this.store.transcript(meeting.id),
      transport: this.o.createTransport(meeting),
      providers: this.o.providers,
      createScorer: this.o.createScorer,
      saveTurn: (u) => writer.add(u),
      log,
      metrics: sessionMetrics,
      speculative: this.o.speculative,
      ...(own ? { ownVoice: own } : {}),
      ...(this.o.voices
        ? {
            mayLearnFrom: async (id: string) => {
              if (!id.startsWith(USER_IDENTITY_PREFIX)) return false;
              const learner = await this.voices.learner(id.slice(USER_IDENTITY_PREFIX.length));
              if (learner) learners.set(id, learner);
              return learner !== null;
            },
            saveMoments: (id: string, moments: Moment[]) => {
              const learner = learners.get(id);
              if (learner) learned.push(this.learn(learner, meeting.id, moments, log));
            },
          }
        : {}),
      ...(this.o.emptyTimeoutMs ? { emptyTimeoutMs: this.o.emptyTimeoutMs } : {}),
      ...(this.o.maxDurationMs ? { maxDurationMs: this.o.maxDurationMs } : {}),
    });

    let outcome: 'lease_lost' | 'handed_back' | null = null;
    onHandBack(() => {
      outcome ??= 'handed_back';
      void session.stop();
    });
    let lastRenewed = Date.now();
    const heartbeat = setInterval(
      async () => {
        try {
          const state = await this.queue.heartbeat(job, this.leaseMs);
          if (!state) {
            // Someone else has this call now. Two agents in one room would be worse than none.
            outcome ??= 'lease_lost';
            void session.stop();
          } else {
            lastRenewed = Date.now();
            if (state.stopRequested) void session.stop();
          }
        } catch (err) {
          log.warn({ err }, 'heartbeat failed');
          if (Date.now() - lastRenewed > this.leaseMs) {
            outcome ??= 'lease_lost';
            void session.stop();
          }
        }
      },
      Math.min(this.leaseMs / 3, 2000),
    );

    try {
      await session.start();
      log.info('joined the call');
      const reason = await session.done;
      await writer.flush();
      await Promise.all(learned);
      log.info({ reason, outcome }, 'left the call');
      if (outcome === 'lease_lost') return 'lease_lost';
      if (outcome === 'handed_back') {
        await this.queue.release(job);
        return 'handed_back';
      }
      if (reason === 'disconnected') throw new Error('Lost the connection to the call');
      await this.queue.complete(job);
      if (reason === 'empty' && (await this.store.endAbandoned(meeting.id)))
        await this.queue.enqueue('recap', meeting.id);
      return reason;
    } catch (e) {
      await session.stop('failed');
      await writer.flush();
      throw e;
    } finally {
      clearInterval(heartbeat);
      own?.close();
    }
  }

  // ------------------------------------------------------------------ voices

  private async ownVoice(meeting: MeetingRow, log: Logger, onGiveUp: () => void): Promise<OwnVoice | null> {
    const engine = this.o.voices ?? this.o.onlineVoices;
    if (meeting.agent.mode !== 'delegate' || !engine) return null;
    const load = async () => {
      if (!this.o.voices) return this.voices.onlineReference(meeting.ownerId);
      const reference = await this.voices.reference(meeting.ownerId);
      return reference && { reference };
    };
    const voice = await load().catch((err) => {
      log.warn({ err }, 'could not load the voice');
      return null;
    });
    if (!voice) return null;
    return new OwnVoice({
      engine,
      key: `call-${meeting.id}`,
      ...voice,
      fallback: this.o.providers.voice,
      onSpoken: ({ pace, heldMs }) =>
        log.info({ pace: Math.round(pace * 100) / 100, heldMs: Math.round(heldMs) }, 'spoke with the copied voice'),
      onGiveUp: (reason) => {
        log.warn({ reason }, 'went back to the ordinary voice');
        onGiveUp();
      },
    });
  }

  /** Keeps only what is certainly the person themselves: a brother at the same laptop must not get in. */
  private async learn(learner: Learner, meetingId: string, moments: Moment[], log: Logger): Promise<void> {
    try {
      const theirs: Moment[] = [];
      for (const m of moments) {
        const print = await (this.o.voices as VoiceEngine).embed(m.audio);
        if (similarity(print, learner.print) >= SAME_PERSON) theirs.push(m);
      }
      const kept = await this.voices.addMoments(learner.userId, meetingId, theirs);
      log.info({ heard: moments.length, kept }, 'learned from a voice');
    } catch (err) {
      log.warn({ err }, 'could not learn from this meeting');
    }
  }

  /** Works out one waiting voice. Calls come first: it stops between steps while one is going on. */
  private async fitNext(): Promise<void> {
    const { maker } = this;
    if (this.fitting) return;
    if (!maker) {
      await this.voices.explainWaiting('Voice copies are not set up on this server.');
      return;
    }
    if (this.sessions > 0) return;
    const userId = await this.voices.claim(VOICE_LEASE_MS, maker);
    if (!userId) return;
    this.fitting = this.fit(userId, this.o.log.child({ kind: 'voice' })).finally(() => {
      this.fitting = null;
      void this.poll();
    });
  }

  private async fit(userId: string, log: Logger): Promise<void> {
    const { voices: engine, onlineVoices: online } = this.o;
    const started = Date.now();
    const heartbeat = setInterval(
      () => void this.voices.renew(userId, VOICE_LEASE_MS).catch(() => {}),
      VOICE_LEASE_MS / 3,
    );
    try {
      const m = await this.voices.material(userId);
      if (!m) return;
      const introduction = `Hi, this is ${m.assistant}, an AI standing in for ${m.name}. You are hearing a copy of their voice.`;
      if (!engine) {
        if (!online) return;
        const saved = await this.voices.saveOnline(userId, await fitOnline(online, m.clips, introduction));
        log.info({ saved, ms: Date.now() - started }, 'worked out a voice with the online service');
        return;
      }
      const fitted = await fitVoice(engine, m.clips, {
        current: m.current,
        introduction,
        pause: async () => {
          while (this.sessions > 0 && !this.stopping) await new Promise((r) => setTimeout(r, 1000));
          if (this.stopping) throw new Error('stopping');
        },
      });
      const saved = await this.voices.save(userId, fitted, m.latestMeeting);
      log.info({ saved, match: fitted.match, ms: Date.now() - started }, 'worked out a voice');
    } catch (err) {
      // Its turn runs out soon, and the next worker starts again.
      if (this.stopping) return;
      const theirs = err instanceof VoiceProblem;
      log[theirs ? 'info' : 'error']({ err }, 'could not work out a voice');
      await this.voices
        .fail(userId, theirs ? err.message : 'Something went wrong while making your voice. Try again.')
        .catch(() => {});
    } finally {
      clearInterval(heartbeat);
    }
  }

  private async recap(job: Job, log: Logger): Promise<string> {
    const heartbeat = setInterval(() => void this.queue.heartbeat(job, this.leaseMs).catch(() => {}), this.leaseMs / 3);
    try {
      const meeting = await this.store.meeting(job.meetingId);
      if (meeting) {
        const turns = await this.store.transcript(meeting.id);
        const recap = await writeRecap(this.o.providers.llm, { title: meeting.title, settings: meeting.agent, turns });
        await this.store.saveRecap(meeting.id, recap);
        log.info({ turns: turns.length }, 'recap written');
      }
      await this.queue.complete(job);
      return 'done';
    } finally {
      clearInterval(heartbeat);
    }
  }

  /** Leaves calls cleanly and gives them back, so another worker can rejoin within seconds. */
  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    if (this.announcing) clearInterval(this.announcing);
    this.listener?.release(true);
    this.listener = null;
    for (const r of this.running.values()) r.handBack();
    const deadline = new Promise((r) => setTimeout(r, 10_000).unref());
    await Promise.race([Promise.allSettled([...this.running.values()].map((r) => r.done)), deadline]);
  }
}
