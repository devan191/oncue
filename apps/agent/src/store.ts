import { AgentSettings, type Recap } from '@interject/contracts';
import { type Database, schema } from '@interject/db';
import { and, asc, eq, isNull, lt, or } from 'drizzle-orm';
import type { Utterance } from './session/memory.ts';

const { meetings, turns, recaps } = schema;
export type MeetingRow = typeof meetings.$inferSelect;

export class MeetingStore {
  constructor(private readonly db: Database) {}

  async meeting(id: string): Promise<MeetingRow | null> {
    const [row] = await this.db.select().from(meetings).where(eq(meetings.id, id));
    // Settings saved by an older version may lack newer fields.
    return row ? { ...row, agent: AgentSettings.parse(row.agent) } : null;
  }

  async transcript(meetingId: string): Promise<Utterance[]> {
    const rows = await this.db.select().from(turns).where(eq(turns.meetingId, meetingId)).orderBy(asc(turns.startedAt));
    return rows.map((r) => ({
      speakerId: r.speakerId,
      speakerName: r.speakerName,
      isAgent: r.isAgent,
      text: r.text,
      startedAt: r.startedAt.getTime(),
      endedAt: r.endedAt.getTime(),
      interrupted: r.interrupted,
      viaChat: r.viaChat,
    }));
  }

  async saveTurn(meetingId: string, u: Utterance): Promise<void> {
    await this.db.insert(turns).values({
      meetingId,
      speakerId: u.speakerId,
      speakerName: u.speakerName,
      isAgent: u.isAgent,
      text: u.text,
      startedAt: new Date(u.startedAt),
      endedAt: new Date(u.endedAt),
      interrupted: u.interrupted,
      viaChat: u.viaChat ?? false,
    });
  }

  async saveRecap(meetingId: string, content: Recap): Promise<void> {
    await this.db
      .insert(recaps)
      .values({ meetingId, content })
      .onConflictDoUpdate({ target: recaps.meetingId, set: { content, createdAt: new Date() } });
  }

  /**
   * Ends a meeting everybody has left. True if this call is the one that ended it. A planned meeting
   * stays open until its time has come: somebody may have opened the link early to try it.
   */
  async endAbandoned(id: string): Promise<boolean> {
    const rows = await this.db
      .update(meetings)
      .set({ status: 'ended', endedAt: new Date() })
      .where(
        and(
          eq(meetings.id, id),
          eq(meetings.status, 'open'),
          or(isNull(meetings.scheduledFor), lt(meetings.scheduledFor, new Date())),
        ),
      )
      .returning({ id: meetings.id });
    return rows.length > 0;
  }
}

/** Writes turns in order in the background, so a slow database never delays the conversation. */
export class TurnWriter {
  private chain: Promise<void> = Promise.resolve();
  constructor(
    private readonly store: Pick<MeetingStore, 'saveTurn'>,
    private readonly meetingId: string,
    private readonly onLost: (err: unknown, u: Utterance) => void,
    private readonly retryDelays: number[] = [200, 1000, 4000],
  ) {}

  add(u: Utterance): void {
    this.chain = this.chain.then(async () => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await this.store.saveTurn(this.meetingId, u);
        } catch (err) {
          const delay = this.retryDelays[attempt];
          if (delay === undefined) return this.onLost(err, u);
          await new Promise((r) => setTimeout(r, delay));
        }
      }
    });
  }
  flush(): Promise<void> {
    return this.chain;
  }
}
