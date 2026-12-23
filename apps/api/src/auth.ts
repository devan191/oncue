import { createHash, randomBytes } from 'node:crypto';
import {
  AgentSettings,
  MeetingDefaults,
  type SessionView,
  type UpdateAccountInput,
  type UserView,
} from '@interject/contracts';
import { type Database, schema } from '@interject/db';
import { hash, verify } from '@node-rs/argon2';
import { and, desc, eq, getTableColumns, gt, lt, ne } from 'drizzle-orm';

const digest = (token: string) => createHash('sha256').update(token).digest('hex');

// OWASP's minimum for argon2id.
const ARGON = { memoryCost: 19_456, timeCost: 2, parallelism: 1 };
/** Verified when the email is unknown, so response time does not reveal who has an account. */
const decoy = hash('a password nobody has', ARGON);

export const hashPassword = (password: string) => hash(password, ARGON);

const { passwordHash: _, createdAt: __, ...publicColumns } = getTableColumns(schema.users);
const view = { ...publicColumns, photoId: schema.photos.id };
type UserRow = Pick<typeof schema.users.$inferSelect, keyof typeof publicColumns> & { photoId: string | null };

/** Settings stored by an older version may lack newer fields, so they are always read through the schema. */
const toView = (u: UserRow): UserView => ({
  id: u.id,
  email: u.email,
  name: u.name,
  title: u.title,
  pronouns: u.pronouns,
  photo: u.photoId && `/api/v1/photos/${u.photoId}`,
  defaults: MeetingDefaults.parse(u.defaults ?? {}),
  assistant: AgentSettings.parse(u.assistant ?? { principalName: u.name }),
});

/** "Chrome on Windows": enough to recognise your own computer in a list. */
export function deviceName(userAgent: string): string {
  const find = (names: Array<[RegExp, string]>) => names.find(([r]) => r.test(userAgent))?.[1];
  const browser = find([
    [/Edg\//, 'Edge'],
    [/OPR\//, 'Opera'],
    [/Firefox\//, 'Firefox'],
    [/Chrome\//, 'Chrome'],
    [/Safari\//, 'Safari'],
  ]);
  const system = find([
    [/iPhone/, 'iPhone'],
    [/iPad/, 'iPad'],
    [/Android/, 'Android'],
    [/Windows/, 'Windows'],
    [/Mac OS X/, 'Mac'],
    [/Linux|CrOS/, 'Linux'],
  ]);
  return browser && system ? `${browser} on ${system}` : (browser ?? system ?? 'Unknown device');
}

export class Auth {
  constructor(
    private readonly db: Database,
    private readonly sessionDays: number,
  ) {}

  async signup(input: { email: string; name: string; password: string }): Promise<UserView | null> {
    const passwordHash = await hashPassword(input.password);
    const [user] = await this.db
      .insert(schema.users)
      .values({ email: input.email, name: input.name, passwordHash })
      .onConflictDoNothing()
      .returning();
    return user ? toView({ ...user, photoId: null }) : null;
  }

  async login(email: string, password: string): Promise<UserView | null> {
    const [user] = await this.db.select().from(schema.users).where(eq(schema.users.email, email));
    const ok = await verify(user?.passwordHash ?? (await decoy), password);
    return user && ok ? this.find(user.id) : null;
  }

  async update(id: string, changes: UpdateAccountInput): Promise<UserView> {
    if (Object.keys(changes).length > 0) {
      await this.db
        .update(schema.users)
        .set(changes as Partial<typeof schema.users.$inferInsert>)
        .where(eq(schema.users.id, id));
    }
    return this.find(id);
  }

  private async find(id: string): Promise<UserView> {
    const [row] = await this.db
      .select(view)
      .from(schema.users)
      .leftJoin(schema.photos, eq(schema.photos.userId, schema.users.id))
      .where(eq(schema.users.id, id));
    return toView(row as UserRow);
  }

  async checkPassword(id: string, password: string): Promise<boolean> {
    const [user] = await this.db
      .select({ passwordHash: schema.users.passwordHash })
      .from(schema.users)
      .where(eq(schema.users.id, id));
    return user !== undefined && verify(user.passwordHash, password);
  }

  /** Signs every other device out: whoever knew the old password may be on one of them. */
  async changePassword(id: string, password: string, keep: string): Promise<void> {
    const passwordHash = await hashPassword(password);
    await this.db.update(schema.users).set({ passwordHash }).where(eq(schema.users.id, id));
    await this.destroyOtherSessions(id, keep);
  }

  /** False if somebody else uses that address. */
  async changeEmail(id: string, email: string): Promise<boolean> {
    const [taken] = await this.db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(and(eq(schema.users.email, email), ne(schema.users.id, id)));
    if (taken) return false;
    await this.db.update(schema.users).set({ email }).where(eq(schema.users.id, id));
    return true;
  }

  async deleteAccount(id: string): Promise<void> {
    // Meetings, transcripts, notes, the picture and all sessions go with it.
    await this.db.delete(schema.users).where(eq(schema.users.id, id));
  }

  async setPhoto(userId: string, photo: { type: string; bytes: Buffer } | null): Promise<UserView> {
    await this.db.transaction(async (tx) => {
      await tx.delete(schema.photos).where(eq(schema.photos.userId, userId));
      if (photo) await tx.insert(schema.photos).values({ userId, ...photo });
    });
    return this.find(userId);
  }

  async photo(id: string) {
    const [row] = await this.db.select().from(schema.photos).where(eq(schema.photos.id, id));
    return row ?? null;
  }

  async sessions(userId: string, token: string): Promise<SessionView[]> {
    const rows = await this.db
      .select()
      .from(schema.sessions)
      .where(and(eq(schema.sessions.userId, userId), gt(schema.sessions.expiresAt, new Date())))
      .orderBy(desc(schema.sessions.createdAt));
    return rows.map((s) => ({
      // Part of a hash: names the session without being any use for signing in.
      id: s.tokenHash.slice(0, 16),
      device: deviceName(s.userAgent),
      since: s.createdAt.toISOString(),
      current: s.tokenHash === digest(token),
    }));
  }

  async destroyOtherSessions(userId: string, keep: string): Promise<void> {
    await this.db
      .delete(schema.sessions)
      .where(and(eq(schema.sessions.userId, userId), ne(schema.sessions.tokenHash, digest(keep))));
  }

  async createSession(userId: string, userAgent = ''): Promise<{ token: string; maxAge: number }> {
    const token = randomBytes(32).toString('base64url');
    const maxAge = this.sessionDays * 86_400;
    await this.db.insert(schema.sessions).values({
      tokenHash: digest(token),
      userId,
      userAgent: userAgent.slice(0, 300),
      expiresAt: new Date(Date.now() + maxAge * 1000),
    });
    await this.db
      .delete(schema.sessions)
      .where(and(eq(schema.sessions.userId, userId), lt(schema.sessions.expiresAt, new Date())));
    return { token, maxAge };
  }

  async userFor(token: string | undefined): Promise<UserView | null> {
    if (!token) return null;
    const [row] = await this.db
      .select(view)
      .from(schema.sessions)
      .innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId))
      .leftJoin(schema.photos, eq(schema.photos.userId, schema.users.id))
      .where(and(eq(schema.sessions.tokenHash, digest(token)), gt(schema.sessions.expiresAt, new Date())));
    return row ? toView(row) : null;
  }

  async destroySession(token: string): Promise<void> {
    await this.db.delete(schema.sessions).where(eq(schema.sessions.tokenHash, digest(token)));
  }
}
