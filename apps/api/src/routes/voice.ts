import {
  UpdateVoiceBody,
  VOICE_CLIP_MAX_BYTES,
  VOICE_CLIP_MAX_SECONDS,
  VOICE_CLIP_MIN_SECONDS,
  VOICE_LINES_NEEDED,
  VOICE_SAMPLE_RATE,
  VoiceClipQuery,
  VoiceConsentBody,
  type VoiceMaker,
  type VoiceResponse,
} from '@interject/contracts';
import { JOBS_CHANNEL, schema } from '@interject/db';
import { and, asc, count, eq, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { AppContext } from '../app.ts';
import { HttpError, notFound, parse } from '../errors.ts';

const { voices, voiceClips, voiceMakers, meetings } = schema;

/** The sound inside a WAV file, if it is the one kind this app records. */
export function readWav(file: Buffer): Buffer | null {
  if (file.length < 44 || file.toString('latin1', 0, 4) !== 'RIFF' || file.toString('latin1', 8, 12) !== 'WAVE') {
    return null;
  }
  let right = false;
  for (let at = 12; at + 8 <= file.length; ) {
    const kind = file.toString('latin1', at, at + 4);
    const size = file.readUInt32LE(at + 4);
    const from = at + 8;
    if (kind === 'fmt ' && size >= 16 && from + 16 <= file.length) {
      right =
        file.readUInt16LE(from) === 1 &&
        file.readUInt16LE(from + 2) === 1 &&
        file.readUInt32LE(from + 4) === VOICE_SAMPLE_RATE &&
        file.readUInt16LE(from + 14) === 16;
    }
    if (kind === 'data') {
      const sound = file.subarray(from, Math.min(from + size, file.length));
      return right ? sound.subarray(0, sound.length - (sound.length % 2)) : null;
    }
    at = from + size + (size % 2);
  }
  return null;
}

export function writeWav(sound: Buffer): Buffer {
  const head = Buffer.alloc(44);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(36 + sound.length, 4);
  head.write('WAVEfmt ', 8, 'latin1');
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(VOICE_SAMPLE_RATE, 24);
  head.writeUInt32LE(VOICE_SAMPLE_RATE * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36, 'latin1');
  head.writeUInt32LE(sound.length, 40);
  return Buffer.concat([head, sound]);
}

/** Everything here is about the signed-in person's own voice. Nobody can reach anybody else's. */
export async function voiceRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx.handle;

  /** What an agent has said lately. One that copies voices itself wins: then nothing has to leave the server. */
  const maker = async (): Promise<VoiceMaker | null> => {
    const rows = await db
      .select({ maker: voiceMakers.maker })
      .from(voiceMakers)
      .where(sql`${voiceMakers.seenAt} > now() - interval '10 minutes'`);
    return rows.find((r) => r.maker === 'here')?.maker ?? rows[0]?.maker ?? null;
  };
  const view = async (userId: string): Promise<VoiceResponse> => {
    const by = await maker();
    const [row] = await db
      .select({
        status: voices.status,
        problem: voices.problem,
        agreedAt: voices.agreedAt,
        useInStandIn: voices.useInStandIn,
        learning: voices.learning,
        match: voices.match,
        version: voices.version,
        history: voices.history,
        onlineAgreed: sql<boolean>`${voices.onlineAgreedAt} is not null`,
        // The online service cannot use a copy that was made here, because it needs to know the words.
        usable:
          by === 'online'
            ? sql<boolean>`${voices.reference} is not null and ${voices.referenceWords} is not null and ${voices.onlineAgreedAt} is not null`
            : sql<boolean>`${voices.reference} is not null`,
      })
      .from(voices)
      .where(eq(voices.userId, userId));
    if (!row) return { voice: null, maker: by };
    const clips = await db
      .select({
        id: voiceClips.id,
        source: voiceClips.source,
        line: voiceClips.line,
        meetingTitle: meetings.title,
        seconds: voiceClips.seconds,
        createdAt: voiceClips.createdAt,
      })
      .from(voiceClips)
      .leftJoin(meetings, eq(meetings.id, voiceClips.meetingId))
      .where(eq(voiceClips.userId, userId))
      .orderBy(asc(voiceClips.line), asc(voiceClips.createdAt));
    return {
      voice: {
        ...row,
        agreedAt: row.agreedAt.toISOString(),
        clips: clips.map((c) => ({ ...c, createdAt: c.createdAt.toISOString() })),
      },
      maker: by,
    };
  };
  const mine = async (userId: string) => {
    const [row] = await db
      .select({ status: voices.status, usable: sql<boolean>`${voices.reference} is not null` })
      .from(voices)
      .where(eq(voices.userId, userId));
    if (!row) throw new HttpError(409, 'no_agreement', 'Agree to the use of your voice first.');
    return row;
  };
  const queue = async (userId: string) => {
    await db.update(voices).set({ status: 'queued', problem: '' }).where(eq(voices.userId, userId));
    await db.execute(sql`select pg_notify(${JOBS_CHANNEL}, 'voice')`);
  };
  const recordedLines = async (userId: string) => {
    const [row] = await db
      .select({ n: count() })
      .from(voiceClips)
      .where(and(eq(voiceClips.userId, userId), eq(voiceClips.source, 'recorded')));
    return row?.n ?? 0;
  };
  const sound = (reply: FastifyReply, pcm: Buffer) =>
    reply.type('audio/wav').header('cache-control', 'private, no-store').send(writeWav(pcm));

  app.get('/', async (req) => view((await ctx.requireUser(req)).id));

  app.put('/', async (req) => {
    const user = await ctx.requireUser(req);
    const { online } = parse(VoiceConsentBody, req.body);
    await db.insert(voices).values({ userId: user.id }).onConflictDoNothing();
    if (online) {
      await db
        .update(voices)
        .set({ onlineAgreedAt: sql`coalesce(${voices.onlineAgreedAt}, now())` })
        .where(eq(voices.userId, user.id));
      // Somebody who recorded their voice before does not have to do it again.
      const now = await view(user.id);
      if (!now.voice?.usable && (await recordedLines(user.id)) >= VOICE_LINES_NEEDED) await queue(user.id);
    }
    return view(user.id);
  });

  app.patch('/', async (req) => {
    const user = await ctx.requireUser(req);
    const body = parse(UpdateVoiceBody, req.body);
    await mine(user.id);
    if (Object.keys(body).length > 0) await db.update(voices).set(body).where(eq(voices.userId, user.id));
    return view(user.id);
  });

  app.delete('/', async (req) => {
    const user = await ctx.requireUser(req);
    await db.delete(voices).where(eq(voices.userId, user.id));
    return view(user.id);
  });

  app.addContentTypeParser('audio/wav', { parseAs: 'buffer', bodyLimit: VOICE_CLIP_MAX_BYTES }, (_req, body, done) =>
    done(null, body),
  );
  app.post(
    '/clips',
    { bodyLimit: VOICE_CLIP_MAX_BYTES, config: { rateLimit: { max: 40, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const user = await ctx.requireUser(req);
      const { line } = parse(VoiceClipQuery, req.query);
      await mine(user.id);
      const audio = Buffer.isBuffer(req.body) ? readWav(req.body) : null;
      if (!audio) throw new HttpError(400, 'bad_recording', 'That is not a recording this app can use.');
      const seconds = audio.length / 2 / VOICE_SAMPLE_RATE;
      if (seconds < VOICE_CLIP_MIN_SECONDS || seconds > VOICE_CLIP_MAX_SECONDS + 1) {
        throw new HttpError(400, 'bad_recording', 'Read the whole line, in one go.');
      }
      const clip = { source: 'recorded' as const, seconds, audio, createdAt: new Date() };
      await db
        .insert(voiceClips)
        .values({ userId: user.id, line, ...clip })
        .onConflictDoUpdate({ target: [voiceClips.userId, voiceClips.line], set: clip });
      reply.status(201);
      return view(user.id);
    },
  );

  app.get('/clips/:id', async (req, reply) => {
    const user = await ctx.requireUser(req);
    const { id } = req.params as { id: string };
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('That recording');
    const [clip] = await db
      .select({ audio: voiceClips.audio })
      .from(voiceClips)
      .where(and(eq(voiceClips.id, id), eq(voiceClips.userId, user.id)));
    if (!clip) throw notFound('That recording');
    return sound(reply, clip.audio);
  });

  app.delete('/clips/:id', async (req) => {
    const user = await ctx.requireUser(req);
    const { id } = req.params as { id: string };
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('That recording');
    const gone = await db
      .delete(voiceClips)
      .where(and(eq(voiceClips.id, id), eq(voiceClips.userId, user.id)))
      .returning({ id: voiceClips.id });
    if (gone.length === 0) throw notFound('That recording');
    // The copy may have been made from it, so it has to be made again without it.
    if ((await mine(user.id)).usable) {
      const enough = (await recordedLines(user.id)) >= VOICE_LINES_NEEDED;
      await db
        .update(voices)
        .set({
          status: 'empty',
          reference: null,
          referenceWords: null,
          sample: null,
          print: null,
          match: null,
          problem: '',
        })
        .where(eq(voices.userId, user.id));
      if (enough) await queue(user.id);
    }
    return view(user.id);
  });

  app.post('/build', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const user = await ctx.requireUser(req);
    await mine(user.id);
    if ((await recordedLines(user.id)) < VOICE_LINES_NEEDED) {
      throw new HttpError(409, 'not_enough', `Read at least ${VOICE_LINES_NEEDED} lines first.`);
    }
    await queue(user.id);
    return view(user.id);
  });

  app.get('/sample', async (req, reply) => {
    const user = await ctx.requireUser(req);
    const [row] = await db.select({ sample: voices.sample }).from(voices).where(eq(voices.userId, user.id));
    if (!row?.sample) throw notFound('A sample');
    return sound(reply, row.sample);
  });
}
