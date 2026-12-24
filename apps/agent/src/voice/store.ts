import { type VoiceMaker, type VoiceScore, voiceLines } from '@interject/contracts';
import { type Database, JOBS_CHANNEL, schema } from '@interject/db';
import { and, desc, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm';
import type { Clip, Fitted, FittedOnline } from './fitting.ts';
import type { Moment } from './listener.ts';

const { voices, voiceClips, voiceMakers, users } = schema;
/** About two minutes of the best moments. More would not help, and less is kept of people this way. */
const KEEP_MOMENTS = 20;

export const toBytes = (s: Int16Array): Buffer => Buffer.from(s.buffer, s.byteOffset, s.byteLength);
export const fromBytes = (b: Buffer): Int16Array => {
  const copy = new Uint8Array(b.byteLength - (b.byteLength % 2));
  copy.set(b.subarray(0, copy.length));
  return new Int16Array(copy.buffer);
};

export interface Learner {
  userId: string;
  print: Float32Array;
}

export class VoiceStore {
  constructor(private readonly db: Database) {}

  /** The recording to speak with, if this person wants to be stood in for with their own voice. */
  async reference(userId: string): Promise<Int16Array | null> {
    const [row] = await this.db
      .select({ reference: voices.reference })
      .from(voices)
      .where(and(eq(voices.userId, userId), eq(voices.useInStandIn, true)));
    return row?.reference ? fromBytes(row.reference) : null;
  }

  /** The same for an online service, and only of people who agreed that their recording goes there. */
  async onlineReference(userId: string): Promise<{ reference: Int16Array; words: string } | null> {
    const [row] = await this.db
      .select({ reference: voices.reference, words: voices.referenceWords })
      .from(voices)
      .where(and(eq(voices.userId, userId), eq(voices.useInStandIn, true), isNotNull(voices.onlineAgreedAt)));
    return row?.reference && row.words ? { reference: fromBytes(row.reference), words: row.words } : null;
  }

  /** Tells the website how voices can be copied here, so that it offers nothing that does not work. */
  async announce(maker: VoiceMaker): Promise<void> {
    await this.db
      .insert(voiceMakers)
      .values({ maker })
      .onConflictDoUpdate({ target: voiceMakers.maker, set: { seenAt: sql`now()` } });
  }

  /** Whether this person lets Nova learn from meetings, and what to recognise them by. */
  async learner(userId: string): Promise<Learner | null> {
    const [row] = await this.db
      .select({ print: voices.print })
      .from(voices)
      .where(and(eq(voices.userId, userId), eq(voices.learning, true), isNotNull(voices.print)));
    return row?.print ? { userId, print: Float32Array.from(row.print) } : null;
  }

  /** Keeps moments from a meeting. Asks again whether that is still wanted: people change their minds. */
  async addMoments(userId: string, meetingId: string, moments: Moment[]): Promise<number> {
    if (moments.length === 0) return 0;
    const added = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .select({ learning: voices.learning })
        .from(voices)
        .where(eq(voices.userId, userId))
        .for('update');
      if (!row?.learning) return 0;
      await tx.insert(voiceClips).values(
        moments.map((m) => ({
          userId,
          meetingId,
          source: 'meeting' as const,
          seconds: m.seconds,
          quality: m.quality,
          audio: toBytes(m.audio),
        })),
      );
      const all = await tx
        .select({ id: voiceClips.id })
        .from(voiceClips)
        .where(and(eq(voiceClips.userId, userId), eq(voiceClips.source, 'meeting')))
        .orderBy(desc(sql`${voiceClips.quality} * least(${voiceClips.seconds} / 5, 1)`), desc(voiceClips.createdAt));
      const extra = all.slice(KEEP_MOMENTS).map((c) => c.id);
      if (extra.length > 0) await tx.delete(voiceClips).where(inArray(voiceClips.id, extra));
      await tx.update(voices).set({ status: 'queued', problem: '' }).where(eq(voices.userId, userId));
      return moments.length;
    });
    if (added > 0) await this.db.execute(sql`select pg_notify(${JOBS_CHANNEL}, 'voice')`);
    return added;
  }

  /** Takes one voice that is waiting to be worked out. A crashed worker's turn runs out by itself. */
  async claim(leaseMs: number, maker: VoiceMaker = 'here'): Promise<string | null> {
    // The second half of the promise people are given: nothing is even prepared for sending without their yes.
    const allowed = maker === 'online' ? sql`and online_agreed_at is not null` : sql``;
    const [row] = await this.db
      .update(voices)
      .set({ status: 'working', leaseExpiresAt: sql`now() + ${leaseMs} * interval '1 millisecond'` })
      .where(
        eq(
          voices.userId,
          sql`(select user_id from voices
               where (status = 'queued' or (status = 'working' and lease_expires_at < now())) ${allowed}
               order by created_at for update skip locked limit 1)`,
        ),
      )
      .returning({ userId: voices.userId });
    return row?.userId ?? null;
  }

  async renew(userId: string, leaseMs: number): Promise<void> {
    await this.db
      .update(voices)
      .set({ leaseExpiresAt: sql`now() + ${leaseMs} * interval '1 millisecond'` })
      .where(and(eq(voices.userId, userId), eq(voices.status, 'working')));
  }

  async material(userId: string) {
    const [voice] = await this.db
      .select({ reference: voices.reference, name: users.name, assistant: users.assistant })
      .from(voices)
      .innerJoin(users, eq(users.id, voices.userId))
      .where(eq(voices.userId, userId));
    if (!voice) return null;
    const rows = await this.db
      .select({
        id: voiceClips.id,
        source: voiceClips.source,
        line: voiceClips.line,
        audio: voiceClips.audio,
        meetingId: voiceClips.meetingId,
        title: schema.meetings.title,
      })
      .from(voiceClips)
      .leftJoin(schema.meetings, eq(schema.meetings.id, voiceClips.meetingId))
      .where(eq(voiceClips.userId, userId))
      .orderBy(voiceClips.line, desc(voiceClips.createdAt));
    const assistant = voice.assistant?.name ?? 'Nova';
    const lines = voiceLines(voice.name, assistant);
    const clips: Clip[] = rows.map((r) => {
      const words = r.line === null ? undefined : lines[r.line];
      return { id: r.id, recorded: r.source === 'recorded', audio: fromBytes(r.audio), ...(words ? { words } : {}) };
    });
    return {
      name: voice.name,
      assistant,
      current: voice.reference ? fromBytes(voice.reference) : null,
      clips,
      latestMeeting: rows.find((r) => r.source === 'meeting')?.title ?? null,
    };
  }

  /** Does nothing if the voice was deleted or changed in the meantime: then the result is out of date. */
  async save(userId: string, f: Fitted, meeting: string | null): Promise<boolean> {
    const score: VoiceScore = { at: new Date().toISOString(), match: f.match, seconds: f.seconds, meeting };
    const rows = await this.db
      .update(voices)
      .set({
        status: 'ready',
        problem: '',
        reference: toBytes(f.reference),
        referenceWords: null,
        print: [...f.print],
        sample: toBytes(f.sample),
        match: f.match,
        version: sql`${voices.version} + 1`,
        // The last 60 are enough for a chart.
        history: sql`(select coalesce(jsonb_agg(e order by n), '[]'::jsonb) from (
          select e, n from jsonb_array_elements(${voices.history} || ${JSON.stringify([score])}::jsonb)
          with ordinality as t(e, n) order by n desc limit 60) as latest)`,
      })
      .where(and(eq(voices.userId, userId), eq(voices.status, 'working')))
      .returning({ userId: voices.userId });
    return rows.length > 0;
  }

  async saveOnline(userId: string, f: FittedOnline): Promise<boolean> {
    const rows = await this.db
      .update(voices)
      .set({
        status: 'ready',
        problem: '',
        reference: toBytes(f.reference),
        referenceWords: f.words,
        sample: toBytes(f.sample),
        print: null,
        match: null,
        version: sql`${voices.version} + 1`,
      })
      .where(and(eq(voices.userId, userId), eq(voices.status, 'working'), isNotNull(voices.onlineAgreedAt)))
      .returning({ userId: voices.userId });
    return rows.length > 0;
  }

  async fail(userId: string, problem: string): Promise<void> {
    await this.db
      .update(voices)
      .set({ status: 'failed', problem: problem.slice(0, 300) })
      .where(and(eq(voices.userId, userId), eq(voices.status, 'working')));
  }

  /** Says why nothing is happening, without giving up the place in the queue. */
  async explainWaiting(problem: string): Promise<void> {
    await this.db
      .update(voices)
      .set({ problem })
      .where(and(eq(voices.status, 'queued'), ne(voices.problem, problem)));
  }
}
