import { and, eq, sql } from 'drizzle-orm';
import type { Database } from './client.ts';
import { jobs } from './schema.ts';

export type Job = typeof jobs.$inferSelect;
export type JobKind = Job['kind'];

export const JOBS_CHANNEL = 'interject_jobs';

/**
 * A small job queue on Postgres. Workers hold a lease and renew it; if a worker dies, the lease
 * lapses and another worker picks the job up, so the agent rejoins the call by itself.
 */
export class JobQueue {
  constructor(private readonly db: Database) {}

  /** Adds a job, or returns null if one of this kind is already active for the meeting. */
  async enqueue(kind: JobKind, meetingId: string): Promise<Job | null> {
    const [job] = await this.db.insert(jobs).values({ kind, meetingId }).onConflictDoNothing().returning();
    if (job) await this.db.execute(sql`select pg_notify(${JOBS_CHANNEL}, ${kind})`);
    return job ?? null;
  }

  async claim(workerId: string, kinds: JobKind[], leaseMs: number): Promise<Job | null> {
    if (kinds.length === 0) return null;
    // Give up on jobs whose worker died on the last allowed attempt.
    await this.db.execute(sql`
      update jobs set status = 'failed', finished_at = now(), last_error = coalesce(last_error, 'worker stopped responding')
      where status = 'running' and lease_expires_at < now() and attempts >= max_attempts`);
    const kindList = sql.join(
      kinds.map((k) => sql`${k}::job_kind`),
      sql`, `,
    );
    const [job] = await this.db
      .update(jobs)
      .set({
        status: 'running',
        leaseOwner: workerId,
        leaseExpiresAt: sql`now() + ${leaseMs} * interval '1 millisecond'`,
        attempts: sql`${jobs.attempts} + 1`,
      })
      .where(
        eq(
          jobs.id,
          sql`(select id from jobs
               where kind in (${kindList})
                 and ((status = 'queued' and run_after <= now()) or (status = 'running' and lease_expires_at < now()))
               order by run_after
               for update skip locked
               limit 1)`,
        ),
      )
      .returning();
    return job ?? null;
  }

  /** Renews the lease. `null` means it was lost: stop immediately, someone else has the job. */
  async heartbeat(job: Job, leaseMs: number): Promise<{ stopRequested: boolean } | null> {
    const [row] = await this.db
      .update(jobs)
      .set({ leaseExpiresAt: sql`now() + ${leaseMs} * interval '1 millisecond'` })
      .where(this.mine(job))
      .returning({ stopRequested: jobs.stopRequested });
    return row ?? null;
  }

  async complete(job: Job): Promise<boolean> {
    const rows = await this.db
      .update(jobs)
      .set({ status: 'done', finishedAt: sql`now()`, lastError: null })
      .where(this.mine(job))
      .returning({ id: jobs.id });
    return rows.length > 0;
  }

  /** Retries with exponential backoff until attempts run out. `fatal` skips the retries. */
  async fail(job: Job, error: string, fatal = false): Promise<void> {
    const final = fatal || job.attempts >= job.maxAttempts;
    const backoffMs = Math.min(60_000, 1000 * 2 ** (job.attempts - 1));
    await this.db
      .update(jobs)
      .set({
        status: final ? 'failed' : 'queued',
        lastError: error.slice(0, 500),
        leaseOwner: null,
        leaseExpiresAt: null,
        runAfter: sql`now() + ${backoffMs} * interval '1 millisecond'`,
        finishedAt: final ? sql`now()` : null,
      })
      .where(this.mine(job));
  }

  /** Gives a job back untouched, e.g. when a worker shuts down for a deploy. */
  async release(job: Job): Promise<void> {
    await this.db
      .update(jobs)
      .set({
        status: 'queued',
        leaseOwner: null,
        leaseExpiresAt: null,
        runAfter: sql`now()`,
        attempts: sql`greatest(${jobs.attempts} - 1, 0)`,
      })
      .where(this.mine(job));
    await this.db.execute(sql`select pg_notify(${JOBS_CHANNEL}, ${job.kind})`);
  }

  async requestStop(kind: JobKind, meetingId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      // Nobody is running a queued job, so it can simply be closed.
      await tx
        .update(jobs)
        .set({ status: 'done', finishedAt: sql`now()` })
        .where(and(eq(jobs.meetingId, meetingId), eq(jobs.kind, kind), eq(jobs.status, 'queued')));
      await tx
        .update(jobs)
        .set({ stopRequested: true })
        .where(and(eq(jobs.meetingId, meetingId), eq(jobs.kind, kind), eq(jobs.status, 'running')));
    });
  }

  private mine(job: Job) {
    return and(eq(jobs.id, job.id), eq(jobs.status, 'running'), eq(jobs.leaseOwner, job.leaseOwner ?? ''));
  }
}
