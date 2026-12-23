import { AGENT_IDENTITY_PREFIX, AgentMessage, decodeMessage, encodeMessage, TOPIC } from '@interject/contracts';
import { connect, type DatabaseHandle, JobQueue, schema } from '@interject/db';
import { migrate } from '@interject/db/migrate';
import {
  AudioFrame,
  AudioSource,
  AudioStream,
  dispose,
  LocalAudioTrack,
  Room,
  RoomEvent,
  TrackKind,
  TrackPublishOptions,
  TrackSource,
} from '@livekit/rtc-node';
import { eq, sql } from 'drizzle-orm';
import { AccessToken } from 'livekit-server-sdk';
import { pino } from 'pino';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { concat, INPUT_RATE, msToSamples } from '../src/audio/pcm.ts';
import { SileroModel } from '../src/audio/vad.ts';
import type { Transcriber } from '../src/providers/types.ts';
import { LiveKitTransport } from '../src/transport/livekit.ts';
import { Worker } from '../src/worker.ts';
import { clip, ScriptedModel, settings, silence, sleep, ToneVoice, until } from './helpers.ts';

/**
 * A real call: a real LiveKit server, real WebRTC audio and the real voice detector. Only the paid
 * services are scripted. Start a server first: `livekit-server --dev`, or `docker compose up livekit`.
 */
const LIVEKIT = {
  url: process.env.LIVEKIT_URL ?? 'ws://127.0.0.1:7880',
  apiKey: process.env.LIVEKIT_API_KEY ?? 'devkey',
  apiSecret: process.env.LIVEKIT_API_SECRET ?? 'devsecret-devsecret-devsecret-devsecret',
};
const DATABASE =
  process.env.TEST_DATABASE_URL_AGENT ?? 'postgres://interject:interject@localhost:5432/interject_test_agent';

const LINES = {
  'ask-nova': 'Nova, when is the demo?',
  interrupt: 'Sorry, which region goes first?',
  'small-talk': 'I moved the client call to three so Kabir can join us.',
} as const;
type Line = keyof typeof LINES;

/**
 * Knows what each person is about to say, and reveals it word by word as their audio arrives
 * through the call. If audio is lost or cut short, so are the words.
 */
class FollowAlong implements Transcriber {
  readonly name = 'follow-along';
  private readonly lines = new Map<string, { words: string[]; samples: number; heard: number; given: number }>();

  expect(speaker: string, line: Line) {
    this.lines.set(speaker, { words: LINES[line].split(' '), samples: clip(line).length, heard: 0, given: 0 });
  }
  open({ speakerId, onTranscript }: Parameters<Transcriber['open']>[0]) {
    const soFar = () => {
      const l = this.lines.get(speakerId);
      if (!l) return '';
      // Clips have a little silence at both ends, which is never sent.
      const share = Math.min(1, l.heard / (l.samples * 0.8));
      return l.words.slice(l.given, Math.round(l.words.length * share)).join(' ');
    };
    const emit = (text: string, final: boolean) => setTimeout(() => onTranscript({ text, final, flushed: final }), 150);
    let last = '';
    return {
      write: (s: Int16Array) => {
        const l = this.lines.get(speakerId);
        if (l) l.heard += s.length;
        const text = soFar();
        if (text === last) return;
        last = text;
        emit(text, false);
      },
      finalize: () => {
        const text = soFar();
        const l = this.lines.get(speakerId);
        if (l) l.given += text ? text.split(' ').length : 0;
        last = '';
        emit(text, true);
      },
      close: () => {},
    };
  }
}

/** Somebody in the call: can talk, and listens to what the agent sounds like. */
class Person {
  readonly room = new Room();
  private readonly source = new AudioSource(INPUT_RATE, 1, 200);
  readonly messages: AgentMessage[] = [];
  /** When the agent was audible, in 20 ms steps. */
  readonly loud: Array<{ at: number; peak: number }> = [];

  constructor(
    private readonly name: string,
    private readonly transcriber: FollowAlong,
  ) {}

  async join(roomName: string) {
    const { name } = this;
    const token = new AccessToken(LIVEKIT.apiKey, LIVEKIT.apiSecret, { identity: name.toLowerCase(), name });
    token.addGrant({ roomJoin: true, room: roomName });
    this.room.on(RoomEvent.DataReceived, (data, p, _k, topic) => {
      const m =
        topic === TOPIC && p?.identity.startsWith(AGENT_IDENTITY_PREFIX) ? decodeMessage(AgentMessage, data) : null;
      if (m) this.messages.push(m);
    });
    this.room.on(RoomEvent.TrackSubscribed, async (track, _pub, p) => {
      if (track.kind !== TrackKind.KIND_AUDIO || !p.identity.startsWith(AGENT_IDENTITY_PREFIX)) return;
      for await (const frame of new AudioStream(track, { sampleRate: INPUT_RATE, numChannels: 1, frameSizeMs: 20 })) {
        this.loud.push({ at: performance.now(), peak: frame.data.reduce((m, s) => Math.max(m, Math.abs(s)), 0) });
      }
    });
    await this.room.connect(LIVEKIT.url, await token.toJwt(), { autoSubscribe: true, dynacast: false });
    const track = LocalAudioTrack.createAudioTrack('mic', this.source);
    await this.room.localParticipant!.publishTrack(
      track,
      new TrackPublishOptions({ source: TrackSource.SOURCE_MICROPHONE }),
    );
    return this;
  }
  /** Resolves with the time the last word left the microphone. */
  async say(line: Line) {
    this.transcriber.expect(this.name.toLowerCase(), line);
    const audio = clip(line);
    const step = msToSamples(20, INPUT_RATE);
    const padded = concat([audio, silence(900)]);
    let end = 0;
    for (let i = 0; i < padded.length; i += step) {
      const chunk = padded.slice(i, i + step);
      await this.source.captureFrame(new AudioFrame(chunk, INPUT_RATE, 1, chunk.length));
      if (end === 0 && i >= audio.length) end = performance.now();
    }
    return end;
  }
  hears(since = 0, threshold = 3000) {
    return this.loud.filter((l) => l.at > since && l.peak > threshold);
  }
  of<T extends AgentMessage['t']>(t: T) {
    return this.messages.filter((m): m is Extract<AgentMessage, { t: T }> => m.t === t);
  }
  leave() {
    return this.room.disconnect();
  }
}

let handle: DatabaseHandle;
let vad: SileroModel;
const cleanup: Array<() => Promise<unknown>> = [];

beforeAll(async () => {
  await migrate(DATABASE);
  handle = connect(DATABASE, { max: 20 });
  await handle.db.execute(sql`truncate users cascade`);
  vad = await SileroModel.load();
});
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
});
afterAll(async () => {
  await handle.close();
  await dispose();
});

async function setUp(names: string[], answer: (call: number) => string) {
  const n = Math.random().toString(36).slice(2);
  const [user] = await handle.db
    .insert(schema.users)
    .values({ email: n, name: 'Dhruv', passwordHash: 'x' })
    .returning();
  const [meeting] = await handle.db
    .insert(schema.meetings)
    .values({ code: n, title: 'Standup', ownerId: user!.id, agent: settings() })
    .returning();
  const { id } = meeting!;
  const transcriber = new FollowAlong();
  const llm = new ScriptedModel((_m, call) => answer(call));
  const people: Person[] = [];
  for (const name of names) {
    const p = await new Person(name, transcriber).join(`meeting_${id}`);
    people.push(p);
    cleanup.push(() => p.leave());
  }
  const startWorker = async () => {
    const worker = new Worker({
      handle,
      providers: { llm, transcriber, voice: new ToneVoice() },
      createScorer: () => vad.createScorer(),
      createTransport: (m) =>
        new LiveKitTransport(
          { ...LIVEKIT, roomName: `meeting_${m.id}`, meetingId: m.id, displayName: 'Nova (AI)' },
          (e) => console.warn('media problem', e),
        ),
      maxSessions: 2,
      speculative: false,
      log: pino({ level: process.env.LOG_LEVEL ?? 'silent' }),
    });
    await worker.start();
    cleanup.push(() => worker.stop());
    return worker;
  };
  const turns = () =>
    handle.db.select().from(schema.turns).where(eq(schema.turns.meetingId, id)).orderBy(schema.turns.startedAt);
  const agentsPresent = () =>
    [...people[0]!.room.remoteParticipants.keys()].filter((k) => k.startsWith(AGENT_IDENTITY_PREFIX)).length;
  return { id, people, llm, queue: new JobQueue(handle.db), startWorker, turns, agentsPresent };
}

describe('a call with several people on a real LiveKit server', () => {
  it('stays out of small talk, answers when asked, gives way when interrupted and leaves when told', async () => {
    const plan =
      'It is on Friday at four and we start with the new search page and then the ranking work before questions from the sales team and a short break.';
    const c = await setUp(['Priya', 'Arjun', 'Meera'], (n) => (n === 1 ? plan : 'Mumbai.'));
    const [priya, arjun, meera] = c.people as [Person, Person, Person];
    await c.startWorker();
    await c.queue.enqueue('attend', c.id);
    await until(() => c.agentsPresent() === 1, 'the agent to join');
    await sleep(700);

    await meera.say('small-talk');
    await sleep(800);
    expect(c.llm.calls).toHaveLength(0);
    expect(meera.hears()).toHaveLength(0);

    const asked = await priya.say('ask-nova');
    await until(() => meera.hears().length > 3, 'Meera to hear the agent');
    const replyDelay = meera.hears()[0]!.at - asked;

    await sleep(900);
    const cut = performance.now();
    void arjun.say('interrupt');
    await until(async () => (await c.turns()).some((t) => t.isAgent && t.interrupted), 'the agent to stop');
    await sleep(300);
    const silentAfter = meera.hears(cut).at(-1)!.at - cut;
    console.log(
      `LiveKit: reply heard ${Math.round(replyDelay)} ms after the question; silent ${Math.round(silentAfter)} ms after being cut off`,
    );
    expect(replyDelay).toBeGreaterThan(200);
    expect(replyDelay).toBeLessThan(2000);
    expect(silentAfter).toBeLessThan(1800);

    await until(async () => (await c.turns()).filter((t) => t.isAgent).length === 2, 'the answer to Arjun');
    const turns = await c.turns();
    expect(turns.filter((t) => !t.isAgent).map((t) => `${t.speakerName}: ${t.text}`)).toEqual([
      `Meera: ${LINES['small-talk']}`,
      `Priya: ${LINES['ask-nova']}`,
      `Arjun: ${LINES.interrupt}`,
    ]);
    expect(plan.startsWith(turns.find((t) => t.interrupted)!.text)).toBe(true);
    expect(meera.of('caption').some((m) => m.final && m.speakerName === 'Priya')).toBe(true);

    await meera.room.localParticipant!.publishData(encodeMessage({ t: 'command', command: 'mute' }), {
      reliable: true,
      topic: TOPIC,
    });
    await until(() => priya.of('state').at(-1)?.state === 'muted', 'the mute to reach everyone');
    await c.queue.requestStop('attend', c.id);
    await until(() => c.agentsPresent() === 0, 'the agent to leave');
  }, 60_000);

  it('moves to another worker mid-call without ever putting two agents in the room', async () => {
    const c = await setUp(['Priya', 'Arjun'], () => 'It is on Friday.');
    const first = await c.startWorker();
    await c.queue.enqueue('attend', c.id);
    await until(() => c.agentsPresent() === 1, 'the agent to join');
    await c.startWorker();
    let most = 0;
    const watch = setInterval(() => (most = Math.max(most, c.agentsPresent())), 5);
    const started = performance.now();
    await first.stop();
    await sleep(100);
    await until(() => c.agentsPresent() === 1, 'the agent to come back');
    console.log(`LiveKit: handed to another worker in ${Math.round(performance.now() - started)} ms`);
    await sleep(700);
    await c.people[0]!.say('ask-nova');
    await until(async () => (await c.turns()).some((t) => t.isAgent), 'an answer from the second worker');
    clearInterval(watch);
    expect(most).toBe(1);
  }, 60_000);
});
