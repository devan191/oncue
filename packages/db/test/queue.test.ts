import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connect, type DatabaseHandle, JobQueue, schema } from '../src/index.ts';
import { migrate } from '../src/migrate.ts';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://interject:interject@localhost:5432/interject_test';
const LEASE = 30_000;
let handle: DatabaseHandle;
let queue: JobQueue;
let meetingId: string;

beforeAll(async () => {
  await migrate(url);
  handle = connect(url);
  queue = new JobQueue(handle.db);
});
afterAll(() => handle.close());
beforeEach(async () => {
  await handle.db.execute(sql`truncate users cascade`);
  meetingId = await newMeeting();
});

async function newMeeting() {
  const n = Math.random().toString(36).slice(2);
  const [user] = await handle.db
    .insert(schema.users)
    .values({ email: `${n}@example.com`, name: 'T', passwordHash: 'x' })
    .returning();
  const [meeting] = await handle.db
    .insert(schema.meetings)
    .values({ code: n, title: 'T', ownerId: user!.id, agent: {} as never })
    .returning();
  return meeting!.id;
}
const expireLeases = () => handle.db.execute(sql`update jobs set lease_expires_at = now() - interval '1 second'`);

describe('JobQueue', () => {
  it('allows one active job of a kind per meeting', async () => {
    expect(await queue.enqueue('attend', meetingId)).not.toBeNull();
    expect(await queue.enqueue('attend', meetingId)).toBeNull();
    expect(await queue.enqueue('recap', meetingId)).not.toBeNull();
    const job = await queue.claim('w1', ['attend'], LEASE);
    expect(await queue.enqueue('attend', meetingId)).toBeNull();
    await queue.complete(job!);
    expect(await queue.enqueue('attend', meetingId)).not.toBeNull();
  });

  it('never gives one job to two workers', async () => {
    const ids = await Promise.all(Array.from({ length: 12 }, newMeeting));
    for (const id of ids) await queue.enqueue('attend', id);
    const claims = await Promise.all(Array.from({ length: 40 }, (_, i) => queue.claim(`w${i}`, ['attend'], LEASE)));
    const got = claims.filter((j) => j !== null).map((j) => j.id);
    expect(got).toHaveLength(12);
    expect(new Set(got).size).toBe(12);
  });

  it('hands a dead worker’s job to another, and locks the first one out', async () => {
    await queue.enqueue('attend', meetingId);
    const first = await queue.claim('w1', ['attend'], LEASE);
    expect(await queue.claim('w2', ['attend'], LEASE)).toBeNull();
    await expireLeases();
    const second = await queue.claim('w2', ['attend'], LEASE);
    expect(second).toMatchObject({ id: first!.id, attempts: 2, leaseOwner: 'w2' });
    expect(await queue.heartbeat(first!, LEASE)).toBeNull();
    expect(await queue.complete(first!)).toBe(false);
    expect(await queue.heartbeat(second!, LEASE)).toEqual({ stopRequested: false });
  });

  it('backs off between retries and then gives up', async () => {
    await queue.enqueue('recap', meetingId);
    for (let attempt = 1; attempt <= 5; attempt++) {
      const job = await queue.claim('w1', ['recap'], LEASE);
      expect(job?.attempts).toBe(attempt);
      await queue.fail(job!, 'model unavailable');
      expect(await queue.claim('w1', ['recap'], LEASE)).toBeNull();
      await handle.db.execute(sql`update jobs set run_after = now()`);
    }
    const { rows } = await handle.db.execute(sql`select status, last_error from jobs`);
    expect(rows).toEqual([{ status: 'failed', last_error: 'model unavailable' }]);
  });

  it('gives up on a job that keeps killing its worker', async () => {
    await queue.enqueue('attend', meetingId);
    for (let i = 0; i < 5; i++) {
      expect(await queue.claim('w1', ['attend'], LEASE)).not.toBeNull();
      await expireLeases();
    }
    expect(await queue.claim('w1', ['attend'], LEASE)).toBeNull();
    expect(await queue.enqueue('attend', meetingId)).not.toBeNull();
  });

  it('releases work on shutdown without using up an attempt', async () => {
    await queue.enqueue('attend', meetingId);
    await queue.release((await queue.claim('w1', ['attend'], LEASE))!);
    expect((await queue.claim('w2', ['attend'], LEASE))?.attempts).toBe(1);
  });

  it('passes a stop request to whoever holds the job', async () => {
    await queue.enqueue('attend', meetingId);
    const job = await queue.claim('w1', ['attend'], LEASE);
    await queue.requestStop('attend', meetingId);
    expect(await queue.heartbeat(job!, LEASE)).toEqual({ stopRequested: true });
  });
});
