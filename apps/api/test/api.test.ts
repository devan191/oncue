import { AgentSettings } from '@interject/contracts';
import { connect, type DatabaseHandle, schema } from '@interject/db';
import { migrate } from '@interject/db/migrate';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { TokenVerifier } from 'livekit-server-sdk';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import type { Env } from '../src/env.ts';
import { LiveKitMedia, type MediaServer } from '../src/livekit.ts';
import { writeWav } from '../src/routes/voice.ts';

const url = process.env.TEST_DATABASE_URL_API ?? 'postgres://interject:interject@localhost:5432/interject_test_api';
const env: Env = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  API_PORT: 0,
  DATABASE_URL: url,
  WEB_ORIGIN: 'http://localhost:3000',
  LIVEKIT_PUBLIC_URL: 'wss://media.example.com',
  LIVEKIT_URL: 'ws://localhost:7880',
  LIVEKIT_API_KEY: 'key',
  LIVEKIT_API_SECRET: 'secret-secret-secret-secret-secret-secret',
  SESSION_DAYS: 1,
  SIGNUP_CODE: '',
  TRUST_PROXY_HOPS: 1,
};

let handle: DatabaseHandle;
let app: FastifyInstance;
const closed: string[] = [];
const removed: string[] = [];
const muted: string[] = [];
let here: string[] = [];

beforeAll(async () => {
  await migrate(url);
  handle = connect(url);
});
afterAll(() => handle.close());
beforeEach(async () => {
  await handle.db.execute(sql`truncate users, voice_makers cascade`);
  closed.length = removed.length = muted.length = 0;
  here = [];
  const real = new LiveKitMedia(env);
  const media: MediaServer = {
    whoIsHere: async () => here,
    joinToken: (i) => real.joinToken(i),
    closeRoom: async (id) => void closed.push(id),
    removePerson: async (_id, who) => void removed.push(who),
    mutePerson: async (_id, who) => void muted.push(who),
  };
  // A fresh app per test also gives each test fresh rate limits.
  app = await buildApp({ env, handle, media });
  return () => app.close();
});

type Options = { cookie?: string; body?: unknown; origin?: string };
async function call(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, o: Options = {}) {
  const res = await app.inject({
    method,
    url: `/v1${path}`,
    headers: { ...(o.cookie ? { cookie: o.cookie } : {}), ...(o.origin ? { origin: o.origin } : {}) },
    ...(o.body === undefined ? {} : { payload: o.body as object }),
  });
  return { status: res.statusCode, body: res.body ? res.json() : null, cookies: res.cookies, headers: res.headers };
}
async function signup(name = 'Dhruv', email = `${name.toLowerCase()}@example.com`) {
  const res = await call('POST', '/auth/signup', { body: { name, email, password: 'correct horse battery' } });
  expect(res.status).toBe(201);
  const c = res.cookies[0] as { name: string; value: string };
  return { cookie: `${c.name}=${c.value}`, id: res.body.user.id as string, raw: res.cookies[0] };
}
const agent = AgentSettings.parse({ mode: 'delegate', principalName: 'Dhruv' });
async function createMeeting(cookie: string) {
  const res = await call('POST', '/meetings', { cookie, body: { title: 'Standup', agent } });
  expect(res.status).toBe(201);
  return res.body.meeting as { id: string; code: string };
}
const jobs = async () => (await handle.db.select().from(schema.jobs)).map((j) => `${j.kind}:${j.status}`).sort();

describe('accounts', () => {
  it('signs up, signs out and signs back in', async () => {
    const { cookie, raw } = await signup();
    expect(raw).toMatchObject({ httpOnly: true, sameSite: 'Lax' });
    expect((await call('GET', '/auth/me', { cookie })).body.user.name).toBe('Dhruv');
    await call('POST', '/auth/logout', { cookie });
    expect((await call('GET', '/auth/me', { cookie })).body.user).toBeNull();
    const login = { email: 'DHRUV@example.com', password: 'correct horse battery' };
    expect((await call('POST', '/auth/login', { body: login })).status).toBe(200);
    expect((await call('POST', '/auth/login', { body: { ...login, password: 'nope' } })).status).toBe(401);
  });
  it('stores neither passwords nor session tokens', async () => {
    const { cookie } = await signup();
    const [user] = await handle.db.select().from(schema.users);
    const [session] = await handle.db.select().from(schema.sessions);
    expect(user?.passwordHash).toMatch(/^\$argon2id\$/);
    expect(cookie).not.toContain(session?.tokenHash);
  });
  it('explains what is wrong with a form', async () => {
    const res = await call('POST', '/auth/signup', { body: { email: 'nope', name: '', password: 'short' } });
    expect(res.status).toBe(400);
    expect(Object.keys(res.body.error.fields).sort()).toEqual(['email', 'name', 'password']);
  });
  it('refuses a duplicate email', async () => {
    await signup();
    const res = await call('POST', '/auth/signup', {
      body: { name: 'X', email: 'dhruv@example.com', password: 'correct horse battery' },
    });
    expect(res.body.error.code).toBe('email_taken');
  });
  it('slows down password guessing', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++)
      statuses.push((await call('POST', '/auth/login', { body: { email: 'a@b.co', password: 'x' } })).status);
    expect(statuses.filter((s) => s === 401)).toHaveLength(10);
    expect(statuses.at(-1)).toBe(429);
  });
  it('rejects requests sent from another site', async () => {
    const { cookie } = await signup();
    const res = await call('POST', '/meetings', {
      cookie,
      origin: 'https://evil.example',
      body: { title: 'x', agent },
    });
    expect(res.status).toBe(403);
  });
});

describe('meetings', () => {
  it('needs an account to create or list', async () => {
    expect((await call('GET', '/meetings')).status).toBe(401);
    expect((await call('POST', '/meetings', { body: { title: 'x', agent } })).status).toBe(401);
  });
  it('requires a person to represent in delegate mode', async () => {
    const { cookie } = await signup();
    const res = await call('POST', '/meetings', { cookie, body: { title: 'x', agent: { mode: 'delegate' } } });
    expect(res.body.error.fields).toHaveProperty(['agent.principalName']);
  });
  it('hides one person’s meetings from another', async () => {
    const a = await signup('Asha');
    const b = await signup('Bilal');
    const { id } = await createMeeting(a.cookie);
    for (const [method, path] of [
      ['GET', ''],
      ['DELETE', ''],
      ['POST', '/end'],
      ['POST', '/agent/invite'],
      ['POST', '/agent/dismiss'],
      ['POST', '/recap'],
    ] as const) {
      expect((await call(method, `/meetings/${id}${path}`, { cookie: b.cookie })).status, path).toBe(404);
    }
    expect((await call('GET', '/meetings', { cookie: b.cookie })).body.meetings).toEqual([]);
    expect((await call('GET', '/meetings/not-a-uuid', { cookie: a.cookie })).status).toBe(404);
  });

  it('lets guests join with a token for that one room and no more', async () => {
    const { cookie } = await signup();
    const m = await createMeeting(cookie);
    const lobby = await call('GET', `/meetings/join/${m.code}`);
    expect(lobby.body).toMatchObject({ title: 'Standup', hostName: 'Dhruv', representing: 'Dhruv', isHost: false });
    expect(JSON.stringify(lobby.body)).not.toContain('brief');

    const res = await call('POST', `/meetings/join/${m.code}`, { body: { name: 'Priya' } });
    expect(res.body).toMatchObject({ url: 'wss://media.example.com', isHost: false });
    const claims = await new TokenVerifier(env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET).verify(res.body.token);
    expect(claims.sub).toMatch(/^guest:/);
    expect(claims.video).toMatchObject({
      room: `meeting_${m.id}`,
      canPublishSources: ['microphone', 'camera', 'screen_share', 'screen_share_audio'],
      canUpdateOwnMetadata: false,
    });
    expect(claims.video?.roomAdmin).toBeFalsy();
  });
  it('uses the account name for signed-in people, whatever they type', async () => {
    const { cookie, id } = await signup('Meera');
    const m = await createMeeting(cookie);
    const res = await call('POST', `/meetings/join/${m.code}`, { cookie, body: { name: 'The CEO' } });
    const claims = await new TokenVerifier(env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET).verify(res.body.token);
    expect(claims).toMatchObject({ sub: `user:${id}`, name: 'Meera' });
    expect(res.body.isHost).toBe(true);
  });

  it('invites the agent once however often it is pressed', async () => {
    const { cookie } = await signup();
    const { id } = await createMeeting(cookie);
    await Promise.all(Array.from({ length: 5 }, () => call('POST', `/meetings/${id}/agent/invite`, { cookie })));
    expect(await jobs()).toEqual(['attend:queued']);
    expect((await call('GET', `/meetings/${id}`, { cookie })).body.meeting.attendance).toBe('queued');
  });
  it('ending closes the room, sends the agent home and asks for a recap', async () => {
    const { cookie } = await signup();
    const m = await createMeeting(cookie);
    await call('POST', `/meetings/${m.id}/agent/invite`, { cookie });
    await call('POST', `/meetings/${m.id}/end`, { cookie });
    await call('POST', `/meetings/${m.id}/end`, { cookie });
    expect(closed).toEqual([m.id]);
    expect(await jobs()).toEqual(['attend:done', 'recap:queued']);
    expect((await call('POST', `/meetings/join/${m.code}`, { body: { name: 'Late' } })).body.error.code).toBe(
      'meeting_ended',
    );
    expect((await call('POST', `/meetings/${m.id}/agent/invite`, { cookie })).status).toBe(409);
  });
  it('deletes everything when asked', async () => {
    const { cookie } = await signup();
    const { id } = await createMeeting(cookie);
    await handle.db.insert(schema.turns).values({
      meetingId: id,
      speakerId: 'a',
      speakerName: 'A',
      text: 'private',
      startedAt: new Date(),
      endedAt: new Date(),
    });
    expect((await call('GET', `/meetings/${id}`, { cookie })).body.meeting.turns).toHaveLength(1);
    expect((await call('DELETE', `/meetings/${id}`, { cookie })).status).toBe(204);
    expect(await handle.db.select().from(schema.turns)).toEqual([]);
    expect((await call('GET', `/meetings/${id}`, { cookie })).status).toBe(404);
  });
});

describe('the account', () => {
  const password = 'correct horse battery';
  const login = (email: string, pass: string) => call('POST', '/auth/login', { body: { email, password: pass } });

  it('keeps a profile and shows it to the others in a call', async () => {
    const { cookie } = await signup();
    const body = { title: 'Engineer', pronouns: 'he/him', defaults: { waitingRoom: true } };
    expect((await call('PATCH', '/auth/me', { cookie, body })).body.user).toMatchObject({ ...body, photo: null });
    const m = await createMeeting(cookie);
    expect((await call('GET', `/meetings/join/${m.code}`)).body.waitingRoom).toBe(true);
    const { token } = (await call('POST', `/meetings/join/${m.code}`, { cookie, body: { name: 'x' } })).body;
    const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
    expect(claims).toMatchObject({ name: 'Dhruv', attributes: { title: 'Engineer', pronouns: 'he/him', photo: '' } });
  });

  it('takes a picture, and only a picture', async () => {
    const { cookie } = await signup();
    const put = (payload: Buffer, type = 'image/png') =>
      app.inject({ method: 'PUT', url: '/v1/auth/me/photo', headers: { cookie, 'content-type': type }, payload });
    const png = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(40)]);
    expect((await put(Buffer.from('<svg onload=alert(1)>'))).statusCode).toBe(400);
    expect((await put(Buffer.concat([png, Buffer.alloc(400_000)]))).statusCode).toBe(413);
    const first = (await put(png)).json().user.photo as string;
    const second = (await put(png)).json().user.photo as string;
    // A new address every time, so an old picture is never shown from a cache.
    expect(second).not.toBe(first);
    expect((await app.inject(first.replace('/api', ''))).statusCode).toBe(404);
    const shown = await app.inject(second.replace('/api', ''));
    expect(shown.headers).toMatchObject({ 'content-type': 'image/png', 'x-content-type-options': 'nosniff' });
    expect(shown.rawPayload.equals(png)).toBe(true);
    expect((await call('DELETE', '/auth/me/photo', { cookie })).body.user.photo).toBeNull();
  });

  it('changes the password, and signs out everywhere else', async () => {
    const { cookie } = await signup();
    const other = (await login('dhruv@example.com', password)).cookies[0] as { name: string; value: string };
    const elsewhere = `${other.name}=${other.value}`;
    const list = (await call('GET', '/auth/me/sessions', { cookie })).body.sessions;
    expect(list.map((s: { current: boolean }) => s.current).sort()).toEqual([false, true]);
    const change = (current: string, next: string) =>
      call('POST', '/auth/me/password', { cookie, body: { current, next } });
    expect((await change('wrong', 'a brand new secret')).body.error.fields).toHaveProperty('current');
    expect((await change(password, 'short')).body.error.fields).toHaveProperty('next');
    expect((await change(password, 'a brand new secret')).status).toBe(200);
    expect((await call('GET', '/auth/me', { cookie })).body.user).not.toBeNull();
    expect((await call('GET', '/auth/me', { cookie: elsewhere })).body.user).toBeNull();
    expect((await login('dhruv@example.com', password)).status).toBe(401);
    expect((await login('dhruv@example.com', 'a brand new secret')).status).toBe(200);
  });

  it('changes the email address, unless it is taken', async () => {
    const { cookie } = await signup();
    await signup('Priya');
    const change = (email: string, pass = password) =>
      call('POST', '/auth/me/email', { cookie, body: { email, password: pass } });
    expect((await change('new@example.com', 'wrong')).body.error.fields).toHaveProperty('password');
    expect((await change('PRIYA@example.com')).status).toBe(409);
    expect((await change('new@example.com')).status).toBe(200);
    expect((await login('new@example.com', password)).status).toBe(200);
  });

  it('can be deleted, with everything in it', async () => {
    const { cookie } = await signup();
    const { id } = await createMeeting(cookie);
    expect((await call('POST', '/auth/me/delete', { cookie, body: { password: 'wrong' } })).status).toBe(400);
    expect((await call('POST', '/auth/me/delete', { cookie, body: { password } })).status).toBe(200);
    expect(closed).toEqual([id]);
    expect(await handle.db.select().from(schema.users)).toEqual([]);
    expect(await handle.db.select().from(schema.meetings)).toEqual([]);
    expect(await handle.db.select().from(schema.sessions)).toEqual([]);
  });

  it('says who is in the call, but not to people who still have to be let in', async () => {
    const { cookie } = await signup();
    const { code, id } = await createMeeting(cookie);
    here = ['Priya', 'Arjun'];
    const present = async (as?: string) =>
      (await call('GET', `/meetings/join/${code}`, as ? { cookie: as } : {})).body.present;
    expect(await present()).toEqual({ count: 2, names: ['Priya', 'Arjun'] });
    await call('PATCH', `/meetings/${id}`, { cookie, body: { waitingRoom: true } });
    expect(await present()).toEqual({ count: 2, names: [] });
    expect((await present(cookie)).names).toHaveLength(2);
  });
});

describe('downloads', () => {
  it('come as PDF, Word or text, for the owner only', async () => {
    const { cookie } = await signup();
    const { id } = await createMeeting(cookie);
    const turn = { meetingId: id, speakerId: 'a', startedAt: new Date(), endedAt: new Date() };
    await handle.db.insert(schema.turns).values({ ...turn, speakerName: 'Priya', text: 'The launch is on Friday.' });
    const get = (query: string, as = cookie) =>
      app.inject({ url: `/v1/meetings/${id}/export?${query}`, headers: { cookie: as } });
    const txt = await get('format=txt&timeZone=Asia/Calcutta');
    expect(txt.headers['content-disposition']).toContain('filename="Standup.txt"');
    expect(txt.body).toContain('The launch is on Friday.');
    expect((await get('format=txt&transcript=0')).body).not.toContain('launch');
    expect((await get('format=pdf')).rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    expect((await get('format=docx')).rawPayload.subarray(0, 2).toString()).toBe('PK');
    expect((await get('format=exe')).statusCode).toBe(400);
    expect((await get('format=pdf', (await signup('Eve')).cookie)).statusCode).toBe(404);
  });
});

describe('joining', () => {
  const join = (code: string, body: object, cookie?: string) =>
    call('POST', `/meetings/join/${code}`, { body, ...(cookie ? { cookie } : {}) });
  const create = async (cookie: string, body: object) =>
    (await call('POST', '/meetings', { cookie, body })).body.meeting as { id: string; code: string };

  it('starts an instant meeting with the saved assistant', async () => {
    const { cookie } = await signup();
    const assistant = AgentSettings.parse({ name: 'Iris', brief: { context: 'Launch is on Monday.' } });
    expect((await call('PATCH', '/auth/me', { cookie, body: { assistant } })).body.user.assistant.name).toBe('Iris');
    const m = await create(cookie, {});
    const detail = (await call('GET', `/meetings/${m.id}`, { cookie })).body.meeting;
    expect(detail).toMatchObject({ title: 'Quick meeting', agent: { name: 'Iris' }, scheduledFor: null });
  });

  it('brings the stand-in along with the first person, even without the host', async () => {
    const { cookie } = await signup();
    const { code, id } = await create(cookie, { title: 'Standup', agent });
    await join(code, { name: 'Priya' });
    await join(code, { name: 'Arjun' });
    expect(await jobs()).toEqual(['attend:queued']);
    // Sent away on purpose: it must not come back with the next person.
    await call('POST', `/meetings/${id}/agent/dismiss`, { cookie });
    await join(code, { name: 'Meera' });
    expect(await jobs()).toEqual(['attend:done']);
  });

  it('leaves the agent out of meetings without one', async () => {
    const { cookie } = await signup();
    const { code } = await create(cookie, { agent: { ...agent, enabled: false } });
    expect((await call('GET', `/meetings/join/${code}`)).body).toMatchObject({ agentName: null, representing: null });
    await join(code, { name: 'Priya' });
    expect(await jobs()).toEqual([]);
  });

  it('keeps a guest the same person across a reload', async () => {
    const { cookie } = await signup();
    const { code } = await create(cookie, {});
    const first = await join(code, { name: 'Priya' });
    const again = await join(code, { name: 'Priya', admissionId: first.body.admissionId });
    expect(again.body.identity).toBe(first.body.identity);
    expect((await join(code, { name: 'Priya' })).body.identity).not.toBe(first.body.identity);
  });

  it('holds guests in the waiting room until the host decides, but never the host', async () => {
    const { cookie } = await signup();
    const { code, id } = await create(cookie, { waitingRoom: true });
    expect((await join(code, { name: 'x' }, cookie)).body.status).toBe('admitted');

    const priya = (await join(code, { name: 'Priya' })).body;
    const eve = (await join(code, { name: 'Eve' })).body;
    expect(priya).toEqual({ status: 'waiting', admissionId: expect.any(String) });
    const { waiting } = (await call('GET', `/meetings/${id}/waiting`, { cookie })).body;
    expect(waiting.map((w: { name: string }) => w.name)).toEqual(['Priya', 'Eve']);

    const other = await signup('Mallory');
    const decide = (who: string, admit: boolean, as = cookie) =>
      call('POST', `/meetings/${id}/waiting/${who}`, { cookie: as, body: { admit } });
    expect((await decide(eve.admissionId, true, other.cookie)).status).toBe(404);
    await decide(priya.admissionId, true);
    await decide(eve.admissionId, false);
    expect((await join(code, { name: 'Priya', admissionId: priya.admissionId })).body.status).toBe('admitted');
    expect((await join(code, { name: 'Eve', admissionId: eve.admissionId })).body.error.code).toBe('not_admitted');
    expect((await call('GET', `/meetings/${id}/waiting`, { cookie })).body.waiting).toEqual([]);
  });

  it('lets only the host mute and remove, and keeps removed people out', async () => {
    const { cookie, id: hostId } = await signup();
    const { code, id } = await create(cookie, {});
    const eve = (await join(code, { name: 'Eve' })).body;
    const path = `/meetings/${id}/people/${encodeURIComponent(eve.identity)}`;
    const other = await signup('Mallory');
    expect((await call('POST', `${path}/remove`, { cookie: other.cookie })).status).toBe(404);
    await call('POST', `${path}/mute`, { cookie });
    await call('POST', `${path}/remove`, { cookie });
    expect(muted).toEqual([eve.identity]);
    expect(removed).toEqual([eve.identity]);
    expect((await join(code, { name: 'Eve', admissionId: eve.admissionId })).status).toBe(403);
    const self = `/meetings/${id}/people/${encodeURIComponent(`user:${hostId}`)}/remove`;
    expect((await call('POST', self, { cookie })).status).toBe(400);
  });

  it('can be planned and changed until it ends', async () => {
    const { cookie } = await signup();
    const { id, code } = await create(cookie, { title: 'Demo', scheduledFor: '2030-01-05T10:00:00+05:30' });
    expect((await call('GET', `/meetings/join/${code}`)).body.scheduledFor).toBe('2030-01-05T04:30:00.000Z');
    const res = await call('PATCH', `/meetings/${id}`, { cookie, body: { title: 'Big demo', scheduledFor: null } });
    expect(res.body.meeting).toMatchObject({ title: 'Big demo', scheduledFor: null });
    expect((await call('POST', '/meetings', { cookie, body: { scheduledFor: 'tomorrow' } })).status).toBe(400);
    await call('POST', `/meetings/${id}/end`, { cookie });
    const renamed = await call('PATCH', `/meetings/${id}`, { cookie, body: { title: 'Bigger demo' } });
    expect(renamed.body.meeting).toMatchObject({ title: 'Bigger demo', status: 'ended' });
    for (const change of [{ waitingRoom: true }, { title: 'x', scheduledFor: null }]) {
      expect((await call('PATCH', `/meetings/${id}`, { cookie, body: change })).status).toBe(409);
    }
    expect((await call('PATCH', `/meetings/${id}`, { cookie, body: { title: ' ' } })).status).toBe(400);
    expect((await call('GET', `/meetings/${id}`, { cookie })).body.meeting.title).toBe('Bigger demo');
  });

  it('can ask for an invite code before creating accounts', async () => {
    const closed = await buildApp({ env: { ...env, SIGNUP_CODE: 'mango' }, handle, media: new LiveKitMedia(env) });
    const attempt = (code?: string) =>
      closed.inject({
        method: 'POST',
        url: '/v1/auth/signup',
        payload: { name: 'A', email: 'a@example.com', password: 'correct horse battery', ...(code ? { code } : {}) },
      });
    expect((await closed.inject('/v1/auth/options')).json()).toEqual({ signupCode: true });
    expect((await attempt()).json().error.fields).toHaveProperty('code');
    expect((await attempt('mango')).statusCode).toBe(201);
    await closed.close();
  });
});

describe('operations', () => {
  it('reports health and metrics', async () => {
    expect((await app.inject('/readyz')).json()).toEqual({ ok: true });
    await call('GET', '/meetings/join/abc-defg-hjk');
    const metrics = (await app.inject('/metrics')).body;
    expect(metrics).toContain('route="/v1/meetings/join/:code"');
    expect(metrics).not.toContain('abc-defg-hjk');
  });
  it('hides metrics in production unless the token matches', async () => {
    const prod = await buildApp({
      env: { ...env, NODE_ENV: 'production', METRICS_TOKEN: 't0ken' },
      handle,
      media: new LiveKitMedia(env),
    });
    expect((await prod.inject('/metrics')).statusCode).toBe(404);
    expect((await prod.inject({ url: '/metrics', headers: { authorization: 'Bearer t0ken' } })).statusCode).toBe(200);
    await prod.close();
  });
});

describe('a copy of your voice', () => {
  const wav = (seconds: number, rate = 24_000) => {
    const w = writeWav(Buffer.alloc(Math.round(seconds * rate) * 2, 7));
    w.writeUInt32LE(rate, 24);
    return w;
  };
  const record = (cookie: string, line: number, payload: Buffer = wav(3)) =>
    app.inject({
      method: 'POST',
      url: `/v1/voice/clips?line=${line}`,
      headers: { cookie, 'content-type': 'audio/wav' },
      payload,
    });
  const agree = (cookie: string) =>
    app.inject({ method: 'PUT', url: '/v1/voice', headers: { cookie }, payload: { agree: true } });

  it('takes recordings only after the person agreed', async () => {
    const { cookie } = await signup();
    expect((await call('GET', '/voice', { cookie })).body.voice).toBeNull();
    expect((await record(cookie, 0)).statusCode).toBe(409);
    expect((await agree(cookie)).json().voice).toMatchObject({ status: 'empty', learning: false, usable: false });
    expect((await record(cookie, 0)).statusCode).toBe(201);
    expect((await call('GET', '/voice')).status).toBe(401);
  });
  it('accepts only the kind of recording it can use, and replaces a line read again', async () => {
    const { cookie } = await signup();
    await agree(cookie);
    expect((await record(cookie, 1, Buffer.from('not a recording'))).statusCode).toBe(400);
    expect((await record(cookie, 1, wav(3, 44_100))).statusCode).toBe(400);
    expect((await record(cookie, 1, wav(0.5))).statusCode).toBe(400);
    expect((await record(cookie, 9)).statusCode).toBe(400);
    await record(cookie, 1);
    const { voice } = (await record(cookie, 1, wav(4))).json();
    expect(voice.clips).toMatchObject([{ line: 1, seconds: 4, source: 'recorded' }]);
  });
  it('waits for enough lines before it makes the voice', async () => {
    const { cookie } = await signup();
    await agree(cookie);
    for (const line of [0, 1]) await record(cookie, line);
    expect((await call('POST', '/voice/build', { cookie })).status).toBe(409);
    await record(cookie, 2);
    expect((await call('POST', '/voice/build', { cookie })).body.voice.status).toBe('queued');
  });
  it('forgets the copy when a recording it may be made of is deleted', async () => {
    const { cookie, id } = await signup();
    await agree(cookie);
    for (const line of [0, 1, 2]) await record(cookie, line);
    await handle.db
      .update(schema.voices)
      .set({ status: 'ready', reference: Buffer.alloc(8), sample: Buffer.alloc(8), match: 0.8 });
    const [clip] = (await call('GET', '/voice', { cookie })).body.voice.clips;
    const after = (await call('DELETE', `/voice/clips/${clip.id}`, { cookie })).body.voice;
    expect(after).toMatchObject({ usable: false, status: 'empty', match: null });
    expect(after.clips).toHaveLength(2);
    const [row] = await handle.db.select().from(schema.voices);
    expect(row).toMatchObject({ userId: id, reference: null, sample: null });
  });
  it('keeps every voice private to its owner, and deletes all of it on request', async () => {
    const me = await signup();
    const other = await signup('Priya');
    await agree(me.cookie);
    await agree(other.cookie);
    const [clip] = (await record(me.cookie, 0)).json().voice.clips;
    const get = (cookie: string, path: string) =>
      app.inject({ method: 'GET', url: `/v1/voice/${path}`, headers: { cookie } });
    expect((await get(me.cookie, `clips/${clip.id}`)).headers['cache-control']).toBe('private, no-store');
    expect((await get(me.cookie, `clips/${clip.id}`)).rawPayload.length).toBe(44 + 3 * 48_000);
    expect((await get(other.cookie, `clips/${clip.id}`)).statusCode).toBe(404);
    expect((await call('DELETE', `/voice/clips/${clip.id}`, { cookie: other.cookie })).status).toBe(404);
    expect((await get(other.cookie, 'sample')).statusCode).toBe(404);
    expect((await call('DELETE', '/voice', { cookie: me.cookie })).body.voice).toBeNull();
    expect(await handle.db.select().from(schema.voiceClips)).toEqual([]);
    expect(await handle.db.select().from(schema.voices)).toHaveLength(1);
  });
  describe('made by an online service', () => {
    const made = (maker: 'here' | 'online', seenAt = new Date()) =>
      handle.db.insert(schema.voiceMakers).values({ maker, seenAt });
    const get = async (cookie: string) => (await call('GET', '/voice', { cookie })).body;

    it('says how voices are copied here, and prefers the way in which nothing leaves the server', async () => {
      const { cookie } = await signup();
      expect((await get(cookie)).maker).toBeNull();
      await made('online');
      expect((await get(cookie)).maker).toBe('online');
      await made('here');
      expect((await get(cookie)).maker).toBe('here');
      await handle.db.update(schema.voiceMakers).set({ seenAt: new Date(Date.now() - 3_600_000) });
      expect((await get(cookie)).maker).toBeNull();
    });
    it('does not take the first agreement for the second', async () => {
      await made('online');
      const { cookie } = await signup();
      await agree(cookie);
      for (const line of [0, 1, 2]) await record(cookie, line);
      expect((await get(cookie)).voice).toMatchObject({ onlineAgreed: false, status: 'empty' });
      // The recordings are there already, so the second yes is all it takes.
      const { voice } = (await call('PUT', '/voice', { cookie, body: { agree: true, online: true } })).body;
      expect(voice).toMatchObject({ onlineAgreed: true, status: 'queued' });
      expect((await call('PUT', '/voice', { cookie, body: { agree: true, online: false } })).status).toBe(400);
    });
    it('does not offer a copy that was made here to the online service', async () => {
      await made('online');
      const { cookie } = await signup();
      await call('PUT', '/voice', { cookie, body: { agree: true, online: true } });
      await handle.db.update(schema.voices).set({ status: 'ready', reference: Buffer.alloc(8), match: 0.8 });
      expect((await get(cookie)).voice.usable).toBe(false);
      await handle.db.update(schema.voices).set({ referenceWords: 'My name is Dhruv.', match: null });
      expect((await get(cookie)).voice.usable).toBe(true);
    });
  });
  it('changes only the switches that were sent', async () => {
    const { cookie } = await signup();
    await agree(cookie);
    const { voice } = (await call('PATCH', '/voice', { cookie, body: { learning: true } })).body;
    expect(voice).toMatchObject({ learning: true, useInStandIn: true });
    expect((await call('PATCH', '/voice', { cookie, body: {} })).status).toBe(200);
  });
});
