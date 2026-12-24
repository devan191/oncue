import { connect, type DatabaseHandle, JobQueue, schema } from '@interject/db';
import { migrate } from '@interject/db/migrate';
import { eq, sql } from 'drizzle-orm';
import { pino } from 'pino';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Providers } from '../src/providers/types.ts';
import { MemoryTransport } from '../src/transport/memory.ts';
import { VoiceStore } from '../src/voice/store.ts';
import { Worker, type WorkerOptions } from '../src/worker.ts';
import {
  humming,
  loudnessScorer,
  PitchEngine,
  ScriptedModel,
  ScriptedTranscriber,
  settings,
  sleep,
  ToneVoice,
  until,
} from './helpers.ts';

const url = process.env.TEST_DATABASE_URL_AGENT ?? 'postgres://interject:interject@localhost:5432/interject_test_agent';
let handle: DatabaseHandle;
let queue: JobQueue;
const workers: Worker[] = [];

beforeAll(async () => {
  await migrate(url);
  handle = connect(url, { max: 20 });
  queue = new JobQueue(handle.db);
});
afterAll(() => handle.close());
beforeEach(() => handle.db.execute(sql`truncate users, voice_makers cascade`));
afterEach(async () => {
  await Promise.all(workers.splice(0).map((w) => w.stop()));
});

async function meeting(title = 'Standup') {
  const n = Math.random().toString(36).slice(2);
  const [u] = await handle.db.insert(schema.users).values({ email: n, name: 'Dhruv', passwordHash: 'x' }).returning();
  const [m] = await handle.db
    .insert(schema.meetings)
    .values({ code: n, title, ownerId: u!.id, agent: settings() })
    .returning();
  return m!.id;
}
async function worker(over: Partial<WorkerOptions> = {}) {
  const transports: MemoryTransport[] = [];
  const llm = new ScriptedModel(() => JSON.stringify({ summary: 'They talked.' }));
  const providers: Providers = { llm, transcriber: new ScriptedTranscriber([]), voice: new ToneVoice() };
  const w = new Worker({
    handle,
    providers,
    createScorer: loudnessScorer,
    maxSessions: 2,
    speculative: false,
    log: pino({ level: 'silent' }),
    createTransport: () => {
      const t = new MemoryTransport();
      transports.push(t);
      return t;
    },
    ...over,
  });
  workers.push(w);
  await w.start();
  return { w, transports, llm };
}
const job = async (meetingId: string, kind: 'attend' | 'recap' = 'attend') =>
  (await handle.db.select().from(schema.jobs).where(eq(schema.jobs.meetingId, meetingId))).find((j) => j.kind === kind);

describe('Worker', () => {
  it('joins within moments of being invited and leaves when dismissed', async () => {
    const { transports } = await worker({ pollMs: 60_000 });
    const id = await meeting();
    await queue.enqueue('attend', id);
    await until(() => transports.length === 1, 'the agent to join', 500);
    await queue.requestStop('attend', id);
    await until(async () => (await job(id))?.status === 'done', 'the job to finish');
    expect(transports[0]?.closed).toBe(true);
  });

  it('never takes more calls than it can handle', async () => {
    const { w, transports } = await worker();
    const ids = await Promise.all([meeting(), meeting(), meeting()]);
    for (const id of ids) await queue.enqueue('attend', id);
    await until(() => transports.length === 2, 'two calls');
    await sleep(200);
    expect(w.sessions).toBe(2);
    expect((await Promise.all(ids.map((id) => job(id)))).filter((j) => j?.status === 'queued')).toHaveLength(1);
  });

  it('hands its calls to another worker when it shuts down', async () => {
    const a = await worker();
    const id = await meeting();
    await queue.enqueue('attend', id);
    await until(() => a.transports.length === 1, 'the first worker to join');
    const b = await worker();
    await a.w.stop();
    await until(() => b.transports.length === 1, 'the second worker to join');
    expect(a.transports[0]?.closed).toBe(true);
    expect((await job(id))?.attempts).toBe(1);
  });

  it('leaves at once if another worker has taken over its call', async () => {
    const a = await worker({ leaseMs: 300 });
    const id = await meeting();
    await queue.enqueue('attend', id);
    await until(() => a.transports.length === 1, 'the worker to join');
    await handle.db
      .update(schema.jobs)
      .set({ leaseOwner: 'somebody-else', leaseExpiresAt: sql`now() + interval '1 minute'` });
    await until(() => a.transports[0]?.closed, 'the worker to leave');
    expect((await job(id))?.leaseOwner).toBe('somebody-else');
  });

  it('rejoins after losing the connection', async () => {
    const { transports } = await worker({ pollMs: 100 });
    const id = await meeting();
    await queue.enqueue('attend', id);
    await until(() => transports.length === 1, 'the agent to join');
    transports[0]?.handlers?.onDisconnected('SIGNAL_CLOSE');
    await until(() => transports.length === 2, 'the agent to rejoin', 4000);
    expect((await job(id))?.attempts).toBe(2);
  });

  it('ends an abandoned meeting and writes its recap', async () => {
    const { transports, llm } = await worker({ emptyTimeoutMs: 50 });
    const id = await meeting();
    await handle.db.insert(schema.turns).values({
      meetingId: id,
      speakerId: 'a',
      speakerName: 'Priya',
      text: 'Ship it on Monday.',
      startedAt: new Date(),
      endedAt: new Date(),
    });
    await queue.enqueue('attend', id);
    await until(() => transports.length === 1, 'the agent to join');
    transports[0]?.join('p', 'Priya');
    transports[0]?.leave('p');
    await until(async () => (await job(id, 'recap'))?.status === 'done', 'the recap');
    const [recap] = await handle.db.select().from(schema.recaps);
    expect(recap?.content.summary).toBe('They talked.');
    expect(llm.calls[0]?.[1]?.content).toContain('Priya: Ship it on Monday.');
    const [m] = await handle.db.select().from(schema.meetings);
    expect(m?.status).toBe('ended');
  });

  it('keeps a planned meeting open if somebody only tried the link early', async () => {
    const { transports } = await worker({ emptyTimeoutMs: 50 });
    const id = await meeting();
    await handle.db.update(schema.meetings).set({ scheduledFor: new Date(Date.now() + 86_400_000) });
    await queue.enqueue('attend', id);
    await until(() => transports.length === 1, 'the agent to join');
    transports[0]?.join('p', 'Priya');
    transports[0]?.leave('p');
    await until(async () => (await job(id))?.status === 'done', 'the agent to leave');
    const [m] = await handle.db.select().from(schema.meetings);
    expect(m?.status).toBe('open');
    expect(await job(id, 'recap')).toBeUndefined();
  });

  describe('voices', () => {
    const bytes = (s: Int16Array) => Buffer.from(s.buffer, s.byteOffset, s.byteLength);
    const { voices, voiceClips } = schema;
    async function person(o: { queued?: boolean; learning?: boolean } = {}) {
      const id = await meeting();
      const [m] = await handle.db.select().from(schema.meetings).where(eq(schema.meetings.id, id));
      const userId = m!.ownerId;
      await handle.db
        .insert(voices)
        .values({ userId, status: o.queued === false ? 'ready' : 'queued', learning: o.learning ?? false });
      for (const line of [0, 1, 2]) {
        const audio = bytes(humming(150 + line, 3));
        await handle.db.insert(voiceClips).values({ userId, source: 'recorded', line, seconds: 3, audio });
      }
      return { userId, meetingId: id };
    }
    const voice = async (userId: string) => (await handle.db.select().from(voices).where(eq(voices.userId, userId)))[0];

    it('works out a voice that is waiting', async () => {
      const { userId } = await person();
      await worker({ voices: new PitchEngine() });
      await until(async () => (await voice(userId))?.status === 'ready', 'the voice');
      const v = await voice(userId);
      expect(v).toMatchObject({ version: 1, problem: '' });
      expect(v?.match).toBeGreaterThan(0.95);
      expect(v?.history).toHaveLength(1);
      expect(v?.sample?.length).toBeGreaterThan(1000);
    });
    it('says so when voices cannot be copied here', async () => {
      const { userId } = await person();
      await worker();
      await until(async () => (await voice(userId))?.problem, 'an explanation');
      expect(await voice(userId)).toMatchObject({ status: 'queued', problem: expect.stringContaining('not set up') });
      expect(await handle.db.select().from(schema.voiceMakers)).toEqual([]);
    });
    describe('with an online service', () => {
      /** Remembers everything that would have left this server. */
      class Service extends PitchEngine {
        readonly received: string[] = [];
        override async listen(key: string, recording: Int16Array, words = ''): Promise<void> {
          this.received.push(words);
          await super.listen(key, recording);
        }
      }
      const agreeOnline = (userId: string) =>
        handle.db.update(voices).set({ onlineAgreedAt: new Date() }).where(eq(voices.userId, userId));

      it('touches no recording of somebody who agreed only to copies made here', async () => {
        const no = await person();
        const yes = await person();
        await agreeOnline(yes.userId);
        const service = new Service();
        await worker({ onlineVoices: service });
        await until(async () => (await voice(yes.userId))?.status === 'ready', 'the voice of the one who agreed');
        await sleep(100);
        expect(await voice(no.userId)).toMatchObject({ status: 'queued', version: 0, sample: null });
        expect(service.received).toHaveLength(1);
      });
      it('makes a copy from the lines that were read, with their words', async () => {
        const { userId } = await person();
        await agreeOnline(userId);
        const service = new Service();
        await worker({ onlineVoices: service });
        await until(async () => (await voice(userId))?.status === 'ready', 'the voice');
        const v = await voice(userId);
        expect(v).toMatchObject({ version: 1, match: null, print: null });
        expect(v?.referenceWords).toContain('My name is Dhruv, and I agree');
        expect(service.received).toEqual([v?.referenceWords]);
        // Forgotten as soon as it is not needed.
        expect(service.known.size).toBe(0);
        expect(await handle.db.select().from(schema.voiceMakers)).toMatchObject([{ maker: 'online' }]);
      });
      it('speaks with it in a call only while the agreement stands', async () => {
        const { userId } = await person();
        await agreeOnline(userId);
        await worker({ onlineVoices: new Service() });
        await until(async () => (await voice(userId))?.status === 'ready', 'the voice');
        const store = new VoiceStore(handle.db);
        expect((await store.onlineReference(userId))?.words).toContain('Dhruv');
        await handle.db.update(voices).set({ useInStandIn: false });
        expect(await store.onlineReference(userId)).toBeNull();
        await handle.db.update(voices).set({ useInStandIn: true, onlineAgreedAt: null });
        expect(await store.onlineReference(userId)).toBeNull();
      });
      it('is not used where voices can be copied without it', async () => {
        const { userId } = await person();
        await agreeOnline(userId);
        const service = new Service();
        await worker({ voices: new PitchEngine(), onlineVoices: service });
        await until(async () => (await voice(userId))?.status === 'ready', 'the voice');
        expect(service.received).toEqual([]);
        expect(await handle.db.select().from(schema.voiceMakers)).toMatchObject([{ maker: 'here' }]);
      });
    });
    it('explains recordings that cannot be used', async () => {
      const { userId } = await person();
      await handle.db.update(voiceClips).set({ audio: bytes(new Int16Array(72_000)) });
      await worker({ voices: new PitchEngine() });
      await until(async () => (await voice(userId))?.status === 'failed', 'the explanation');
      expect((await voice(userId))?.problem).toContain('microphone');
    });
    it('gets better from a meeting, but only from the person themselves', async () => {
      const { userId, meetingId } = await person({ learning: true });
      const { transports } = await worker({ voices: new PitchEngine() });
      await until(async () => (await voice(userId))?.status === 'ready', 'the first copy');
      await queue.enqueue('attend', meetingId);
      await until(() => transports[0]?.handlers, 'the agent to join');
      const t = transports[0]!;
      const id = `user:${userId}`;
      t.join(id, 'Dhruv');
      await until(() => t.closely.length === 1, 'it to listen');
      const talk = async (pitch: number) => {
        const near = humming(pitch, 3);
        for (let i = 0; i < 190; i++) {
          t.handlers?.onVoice?.(id, near.slice(i * 480, (i + 1) * 480));
          t.handlers?.onAudio(id, i < 145 ? new Int16Array(320).fill(6000) : new Int16Array(320));
          await sleep(19);
        }
      };
      await talk(150);
      // Somebody else borrows the laptop.
      await talk(330);
      await queue.requestStop('attend', meetingId);
      await until(async () => (await voice(userId))?.version === 2, 'the better copy');
      const clips = await handle.db.select().from(voiceClips).where(eq(voiceClips.source, 'meeting'));
      expect(clips).toHaveLength(1);
      expect(clips[0]).toMatchObject({ userId, meetingId });
      expect((await voice(userId))?.history[1]?.meeting).toBe('Standup');
    }, 20_000);
    it('keeps nothing if the person turned learning off, or deleted their voice, during the meeting', async () => {
      const { userId, meetingId } = await person({ queued: false, learning: true });
      const store = new VoiceStore(handle.db);
      const moments = [{ audio: humming(150, 3), seconds: 3, quality: 1 }];
      await handle.db.update(voices).set({ learning: false });
      expect(await store.addMoments(userId, meetingId, moments)).toBe(0);
      await handle.db.delete(voices);
      expect(await store.addMoments(userId, meetingId, moments)).toBe(0);
      expect(await handle.db.select().from(voiceClips)).toEqual([]);
    });
    it('keeps only the best moments of many meetings', async () => {
      const { userId, meetingId } = await person({ queued: false, learning: true });
      const store = new VoiceStore(handle.db);
      for (let i = 0; i < 6; i++) {
        const moments = [1, 2, 3, 4, 5].map((n) => ({ audio: humming(150, 0.1), seconds: 5, quality: (i + n) / 11 }));
        await store.addMoments(userId, meetingId, moments);
      }
      const kept = await handle.db.select().from(voiceClips).where(eq(voiceClips.source, 'meeting'));
      expect(kept).toHaveLength(20);
      expect(Math.min(...kept.map((c) => c.quality))).toBeGreaterThan(0.4);
    });
  });
});
