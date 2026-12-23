import { randomInt, randomUUID } from 'node:crypto';
import {
  AdmitBody,
  AgentSettings,
  CreateMeetingBody,
  ExportQuery,
  JoinBody,
  type JoinResponse,
  type MeetingDetail,
  type MeetingLobby,
  type MeetingSummary,
  UpdateMeetingBody,
  USER_IDENTITY_PREFIX,
  type WaitingGuest,
} from '@interject/contracts';
import { schema } from '@interject/db';
import { and, asc, desc, eq, gt, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppContext } from '../app.ts';
import { HttpError, notFound, parse } from '../errors.ts';
import { exportMeeting } from '../export/index.ts';

const { meetings, users, turns, recaps, jobs, admissions } = schema;
type MeetingRow = typeof meetings.$inferSelect;
type Meeting = MeetingRow;

/** Fills in settings that did not exist when the meeting was created. */
const complete = (m: MeetingRow): Meeting => ({ ...m, agent: AgentSettings.parse(m.agent) });

/** Guests in the waiting room ask again every few seconds; this long without asking means they left. */
const WAITING_FRESH_MS = 12_000;

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz';
/** Like `kfm-wqzt-hba`: easy to read aloud, about 45 bits, so not guessable behind a rate limit. */
export function newCode(): string {
  const part = (n: number) => Array.from({ length: n }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  return `${part(3)}-${part(4)}-${part(3)}`;
}

const toSummary = (m: Meeting): MeetingSummary => ({
  id: m.id,
  code: m.code,
  title: m.title,
  status: m.status,
  agentName: m.agent.name,
  agentEnabled: m.agent.enabled,
  mode: m.agent.mode,
  waitingRoom: m.waitingRoom,
  scheduledFor: m.scheduledFor?.toISOString() ?? null,
  createdAt: m.createdAt.toISOString(),
  endedAt: m.endedAt?.toISOString() ?? null,
});

export async function meetingRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx.handle;

  /** Other people's meetings look exactly like missing ones. */
  async function owned(req: FastifyRequest): Promise<Meeting> {
    const user = await ctx.requireUser(req);
    const { id } = req.params as { id: string };
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('That meeting');
    const [meeting] = await db
      .select()
      .from(meetings)
      .where(and(eq(meetings.id, id), eq(meetings.ownerId, user.id)));
    if (!meeting) throw notFound('That meeting');
    return complete(meeting);
  }

  async function byCode(req: FastifyRequest) {
    const { code } = req.params as { code: string };
    const [row] = await db
      .select({ meeting: meetings, hostName: users.name })
      .from(meetings)
      .innerJoin(users, eq(users.id, meetings.ownerId))
      .where(eq(meetings.code, code.toLowerCase()));
    if (!row) throw notFound('That meeting');
    return { ...row, meeting: complete(row.meeting) };
  }

  const assertOpen = (m: Meeting) => {
    if (m.status === 'ended') throw new HttpError(409, 'meeting_ended', 'This meeting has ended.');
  };

  app.get('/', async (req): Promise<{ meetings: MeetingSummary[] }> => {
    const user = await ctx.requireUser(req);
    const rows = await db
      .select()
      .from(meetings)
      .where(eq(meetings.ownerId, user.id))
      .orderBy(desc(sql`coalesce(${meetings.scheduledFor}, ${meetings.createdAt})`))
      .limit(200);
    return { meetings: rows.map((m) => toSummary(complete(m))) };
  });

  app.post('/', async (req, reply): Promise<{ meeting: MeetingSummary }> => {
    const user = await ctx.requireUser(req);
    const body = parse(CreateMeetingBody, req.body);
    const [meeting] = await db
      .insert(meetings)
      .values({
        code: newCode(),
        title: body.title,
        ownerId: user.id,
        agent: body.agent ?? user.assistant,
        scheduledFor: body.scheduledFor ? new Date(body.scheduledFor) : null,
        waitingRoom: body.waitingRoom ?? user.defaults.waitingRoom,
      })
      .returning();
    reply.status(201);
    return { meeting: toSummary(meeting as Meeting) };
  });

  async function detail(m: Meeting): Promise<MeetingDetail> {
    const [turnRows, [recap], jobRows] = await Promise.all([
      db.select().from(turns).where(eq(turns.meetingId, m.id)).orderBy(asc(turns.startedAt)).limit(5000),
      db.select().from(recaps).where(eq(recaps.meetingId, m.id)),
      db.select().from(jobs).where(eq(jobs.meetingId, m.id)).orderBy(desc(jobs.createdAt)).limit(20),
    ]);
    const attend = jobRows.find((j) => j.kind === 'attend');
    const recapJob = jobRows.find((j) => j.kind === 'recap');
    return {
      ...toSummary(m),
      agent: m.agent,
      attendance: attend?.status ?? null,
      attendanceError: attend?.status === 'failed' ? attend.lastError : null,
      recapStatus: recapJob?.status ?? null,
      recap: recap?.content ?? null,
      turns: turnRows.map((t) => ({
        id: t.id,
        speakerName: t.speakerName,
        isAgent: t.isAgent,
        text: t.text,
        startedAt: t.startedAt.toISOString(),
        interrupted: t.interrupted,
        viaChat: t.viaChat,
      })),
    };
  }

  app.get('/:id', async (req) => ({ meeting: await detail(await owned(req)) }));

  app.get('/:id/export', async (req, reply) => {
    const m = await owned(req);
    const { format, ...options } = parse(ExportQuery, req.query);
    const file = await exportMeeting(await detail(m), format, options);
    return reply.type(file.type).header('content-disposition', file.disposition).send(file.body);
  });

  app.patch('/:id', async (req): Promise<{ meeting: MeetingSummary }> => {
    const m = await owned(req);
    const { scheduledFor, ...body } = parse(UpdateMeetingBody, req.body);
    // A finished meeting can still get a better name. The rest says how it was held.
    if (scheduledFor !== undefined || body.waitingRoom !== undefined || body.agent) assertOpen(m);
    const changes = {
      ...body,
      ...(scheduledFor === undefined ? {} : { scheduledFor: scheduledFor ? new Date(scheduledFor) : null }),
    };
    if (Object.keys(changes).length === 0) return { meeting: toSummary(m) };
    const [updated] = await db.update(meetings).set(changes).where(eq(meetings.id, m.id)).returning();
    return { meeting: toSummary(complete(updated as MeetingRow)) };
  });

  app.delete('/:id', async (req, reply) => {
    const m = await owned(req);
    await ctx.queue.requestStop('attend', m.id);
    await ctx.media.closeRoom(m.id).catch((err) => req.log.warn({ err }, 'could not close the room'));
    // Transcript, recap and jobs go with it.
    await db.delete(meetings).where(eq(meetings.id, m.id));
    return reply.status(204).send();
  });

  /** Asks a worker to bring the agent into the call. Safe to press twice. */
  app.post('/:id/agent/invite', async (req, reply) => {
    const m = await owned(req);
    assertOpen(m);
    await ctx.queue.enqueue('attend', m.id);
    reply.status(202);
    return { ok: true };
  });

  app.post('/:id/agent/dismiss', async (req) => {
    const m = await owned(req);
    // Otherwise it would walk back in with the next person.
    await db
      .update(meetings)
      .set({ agent: { ...m.agent, autoJoin: false } })
      .where(eq(meetings.id, m.id));
    await ctx.queue.requestStop('attend', m.id);
    return { ok: true };
  });

  const person = (req: FastifyRequest) => {
    const { identity } = req.params as { identity: string };
    if (identity.length > 100) throw notFound('That person');
    return identity;
  };

  app.post('/:id/people/:identity/mute', async (req) => {
    const m = await owned(req);
    await ctx.media.mutePerson(m.id, person(req));
    return { ok: true };
  });

  app.post('/:id/people/:identity/remove', async (req) => {
    const m = await owned(req);
    const identity = person(req);
    if (identity === `${USER_IDENTITY_PREFIX}${m.ownerId}`)
      throw new HttpError(400, 'bad_request', 'You cannot remove yourself.');
    await db
      .insert(admissions)
      .values({ meetingId: m.id, identity, name: '', status: 'denied' })
      .onConflictDoUpdate({ target: [admissions.meetingId, admissions.identity], set: { status: 'denied' } });
    await ctx.media.removePerson(m.id, identity);
    return { ok: true };
  });

  app.get('/:id/waiting', async (req): Promise<{ waiting: WaitingGuest[] }> => {
    const m = await owned(req);
    const rows = await db
      .select()
      .from(admissions)
      .where(
        and(
          eq(admissions.meetingId, m.id),
          eq(admissions.status, 'pending'),
          gt(admissions.lastSeenAt, new Date(Date.now() - WAITING_FRESH_MS)),
        ),
      )
      .orderBy(asc(admissions.createdAt))
      .limit(50);
    return { waiting: rows.map((r) => ({ id: r.id, name: r.name, since: r.createdAt.toISOString() })) };
  });

  app.post('/:id/waiting/:admissionId', async (req) => {
    const m = await owned(req);
    const { admissionId } = req.params as { admissionId: string };
    if (!/^[0-9a-f-]{36}$/i.test(admissionId)) throw notFound('That guest');
    const { admit } = parse(AdmitBody, req.body);
    await db
      .update(admissions)
      .set({ status: admit ? 'admitted' : 'denied' })
      .where(and(eq(admissions.id, admissionId), eq(admissions.meetingId, m.id)));
    return { ok: true };
  });

  app.post('/:id/end', async (req) => {
    const m = await owned(req);
    if (m.status === 'open') {
      await db.update(meetings).set({ status: 'ended', endedAt: new Date() }).where(eq(meetings.id, m.id));
      await ctx.queue.requestStop('attend', m.id);
      await ctx.media.closeRoom(m.id).catch((err) => req.log.warn({ err }, 'could not close the room'));
      await ctx.queue.enqueue('recap', m.id);
    }
    return { ok: true };
  });

  app.post('/:id/recap', async (req, reply) => {
    const m = await owned(req);
    if (m.status !== 'ended') throw new HttpError(409, 'meeting_open', 'End the meeting first.');
    await ctx.queue.enqueue('recap', m.id);
    reply.status(202);
    return { ok: true };
  });

  // Several guests can share one office address, and each asks every few seconds while waiting.
  const guest = { config: { rateLimit: { max: 240, timeWindow: '1 minute' } } };

  app.get('/join/:code', guest, async (req): Promise<MeetingLobby> => {
    const [{ meeting, hostName }, user] = await Promise.all([byCode(req), ctx.currentUser(req)]);
    const isHost = user?.id === meeting.ownerId;
    // Nice to know before joining, not worth failing for.
    const here = meeting.status === 'open' ? await ctx.media.whoIsHere(meeting.id).catch(() => []) : [];
    return {
      code: meeting.code,
      title: meeting.title,
      status: meeting.status,
      hostName,
      scheduledFor: meeting.scheduledFor?.toISOString() ?? null,
      waitingRoom: meeting.waitingRoom,
      agentName: meeting.agent.enabled ? meeting.agent.name : null,
      representing: meeting.agent.enabled && meeting.agent.mode === 'delegate' ? meeting.agent.principalName : null,
      isHost,
      present: { count: here.length, names: isHost || !meeting.waitingRoom ? here.slice(0, 8) : [] },
    };
  });

  app.post('/join/:code', guest, async (req): Promise<JoinResponse> => {
    const body = parse(JoinBody, req.body);
    const [{ meeting }, user] = await Promise.all([byCode(req), ctx.currentUser(req)]);
    assertOpen(meeting);
    const isHost = user?.id === meeting.ownerId;

    // Signed-in people use their account name, so a guest cannot pass for the host's account.
    const name = user?.name ?? body.name;
    let identity = user ? `${USER_IDENTITY_PREFIX}${user.id}` : '';
    let admissionId: string | null = null;
    if (!isHost) {
      const admission = await admissionFor(meeting, { identity, name, claimed: body.admissionId });
      if (admission.status === 'denied') {
        throw new HttpError(403, 'not_admitted', 'The host did not let you into this meeting.');
      }
      if (admission.status === 'pending') return { status: 'waiting', admissionId: admission.id };
      identity = admission.identity;
      admissionId = admission.id;
    }

    const about = user && { photo: user.photo ?? '', title: user.title, pronouns: user.pronouns };
    const token = await ctx.media.joinToken({
      meetingId: meeting.id,
      identity,
      name,
      ...(about ? { attributes: about } : {}),
    });
    if (meeting.agent.enabled && meeting.agent.autoJoin) await ctx.queue.enqueue('attend', meeting.id);
    return {
      status: 'admitted',
      admissionId,
      url: ctx.env.LIVEKIT_PUBLIC_URL,
      token,
      identity,
      meetingId: meeting.id,
      isHost,
    };
  });

  async function admissionFor(m: Meeting, who: { identity: string; name: string; claimed: string | undefined }) {
    // An account is recognised by its identity, a guest by the id we gave them earlier.
    const known = who.identity
      ? eq(admissions.identity, who.identity)
      : who.claimed
        ? eq(admissions.id, who.claimed)
        : null;
    if (known) {
      const [row] = await db
        .update(admissions)
        .set({ lastSeenAt: new Date(), name: who.name })
        .where(and(eq(admissions.meetingId, m.id), known))
        .returning();
      if (row && (who.identity || row.identity.startsWith('guest:'))) return row;
    }
    const [row] = await db
      .insert(admissions)
      .values({
        meetingId: m.id,
        identity: who.identity || `guest:${randomUUID()}`,
        name: who.name,
        status: m.waitingRoom ? 'pending' : 'admitted',
      })
      .onConflictDoUpdate({ target: [admissions.meetingId, admissions.identity], set: { lastSeenAt: new Date() } })
      .returning();
    return row as typeof admissions.$inferSelect;
  }
}
