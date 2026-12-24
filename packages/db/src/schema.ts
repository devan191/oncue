import type { AgentSettings, MeetingDefaults, Recap, VoiceMaker, VoiceScore } from '@interject/contracts';
import { sql } from 'drizzle-orm';
import {
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });
const at = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => at('created_at').notNull().defaultNow();

export const meetingStatus = pgEnum('meeting_status', ['open', 'ended']);
export const jobKind = pgEnum('job_kind', ['attend', 'recap']);
export const jobStatus = pgEnum('job_status', ['queued', 'running', 'done', 'failed']);

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  /** The assistant used for new meetings. Null until it is changed. */
  assistant: jsonb('assistant').$type<AgentSettings>(),
  title: text('title').notNull().default(''),
  pronouns: text('pronouns').notNull().default(''),
  /** What new meetings start with. Null until it is changed. */
  defaults: jsonb('defaults').$type<MeetingDefaults>(),
  createdAt: createdAt(),
});

/**
 * Apart from the account, so that reading an account never loads a picture. The id is random and changes
 * with every upload: whoever has the address may see the picture, and it can be cached for good.
 */
export const photos = pgTable('photos', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }),
  type: text('type').notNull(),
  bytes: bytea('bytes').notNull(),
  createdAt: createdAt(),
});

export const sessions = pgTable(
  'sessions',
  {
    /** SHA-256 of the cookie value, so a database leak does not leak live sessions. */
    tokenHash: text('token_hash').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Only to tell people where they are signed in. */
    userAgent: text('user_agent').notNull().default(''),
    expiresAt: at('expires_at').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

export const meetings = pgTable(
  'meetings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    code: text('code').notNull().unique(),
    title: text('title').notNull(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: meetingStatus('status').notNull().default('open'),
    agent: jsonb('agent').$type<AgentSettings>().notNull(),
    scheduledFor: at('scheduled_for'),
    waitingRoom: boolean('waiting_room').notNull().default(false),
    createdAt: createdAt(),
    endedAt: at('ended_at'),
  },
  (t) => [index('meetings_owner_idx').on(t.ownerId, t.createdAt)],
);

export const admissionStatus = pgEnum('admission_status', ['pending', 'admitted', 'denied']);

/**
 * One row per guest per meeting. The id is known only to that guest and the server: it is what lets
 * them reload the page and still be the same person, or be turned away again after being removed.
 */
export const admissions = pgTable(
  'admissions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    meetingId: uuid('meeting_id')
      .notNull()
      .references(() => meetings.id, { onDelete: 'cascade' }),
    identity: text('identity').notNull(),
    name: text('name').notNull(),
    status: admissionStatus('status').notNull(),
    lastSeenAt: at('last_seen_at').notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('admissions_identity_idx').on(t.meetingId, t.identity)],
);

export const turns = pgTable(
  'turns',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    meetingId: uuid('meeting_id')
      .notNull()
      .references(() => meetings.id, { onDelete: 'cascade' }),
    speakerId: text('speaker_id').notNull(),
    speakerName: text('speaker_name').notNull(),
    isAgent: boolean('is_agent').notNull().default(false),
    text: text('text').notNull(),
    startedAt: at('started_at').notNull(),
    endedAt: at('ended_at').notNull(),
    /** The agent was cut off; `text` holds only what people actually heard. */
    interrupted: boolean('interrupted').notNull().default(false),
    /** Typed, not spoken. */
    viaChat: boolean('via_chat').notNull().default(false),
  },
  (t) => [index('turns_meeting_idx').on(t.meetingId, t.startedAt)],
);

export const recaps = pgTable('recaps', {
  meetingId: uuid('meeting_id')
    .primaryKey()
    .references(() => meetings.id, { onDelete: 'cascade' }),
  content: jsonb('content').$type<Recap>().notNull(),
  createdAt: createdAt(),
});

export const jobs = pgTable(
  'jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: jobKind('kind').notNull(),
    meetingId: uuid('meeting_id')
      .notNull()
      .references(() => meetings.id, { onDelete: 'cascade' }),
    status: jobStatus('status').notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    runAfter: at('run_after').notNull().defaultNow(),
    leaseOwner: text('lease_owner'),
    leaseExpiresAt: at('lease_expires_at'),
    stopRequested: boolean('stop_requested').notNull().default(false),
    lastError: text('last_error'),
    createdAt: createdAt(),
    finishedAt: at('finished_at'),
  },
  (t) => [
    // At most one live job of each kind per meeting, enforced by the database rather than by hope.
    uniqueIndex('jobs_one_active_idx').on(t.meetingId, t.kind).where(sql`${t.status} in ('queued', 'running')`),
    index('jobs_claim_idx').on(t.status, t.runAfter),
  ],
);

export const voiceStatus = pgEnum('voice_status', ['empty', 'queued', 'working', 'ready', 'failed']);
export const voiceSource = pgEnum('voice_source', ['recorded', 'meeting']);

/**
 * A copy of somebody's voice, made and used only with their agreement. The row exists only once they have
 * agreed; deleting it deletes every recording with it.
 */
export const voices = pgTable(
  'voices',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    agreedAt: at('agreed_at').notNull().defaultNow(),
    status: voiceStatus('status').notNull().default('empty'),
    problem: text('problem').notNull().default(''),
    useInStandIn: boolean('use_in_stand_in').notNull().default(true),
    /** Whether clear moments from meetings may be kept to improve the copy. Off until switched on. */
    learning: boolean('learning').notNull().default(false),
    /** The recording the copy is made from, 24 kHz 16-bit mono, chosen from the clips. */
    reference: bytea('reference'),
    /** What is said in it. Only for a copy made by the online service, which has to know. */
    referenceWords: text('reference_words'),
    /** When they agreed that their recordings go to that service. Without it, nothing is ever sent. */
    onlineAgreedAt: at('online_agreed_at'),
    /** What sets this voice apart from others, for making sure a new clip is really theirs. */
    print: real('print').array(),
    sample: bytea('sample'),
    match: real('match'),
    version: integer('version').notNull().default(0),
    history: jsonb('history').$type<VoiceScore[]>().notNull().default([]),
    leaseExpiresAt: at('lease_expires_at'),
    createdAt: createdAt(),
  },
  (t) => [index('voices_status_idx').on(t.status)],
);

/** How voices can be copied here. Every agent that can says so again and again; old rows count for nothing. */
export const voiceMakers = pgTable('voice_makers', {
  maker: text('maker').$type<VoiceMaker>().primaryKey(),
  seenAt: at('seen_at').notNull().defaultNow(),
});

export const voiceClips = pgTable(
  'voice_clips',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => voices.userId, { onDelete: 'cascade' }),
    source: voiceSource('source').notNull(),
    line: integer('line'),
    meetingId: uuid('meeting_id').references(() => meetings.id, { onDelete: 'set null' }),
    seconds: real('seconds').notNull(),
    /** 0 to 1: how clear the recording is. */
    quality: real('quality').notNull().default(1),
    audio: bytea('audio').notNull(),
    createdAt: createdAt(),
  },
  // Reading a line again replaces the old recording.
  (t) => [uniqueIndex('voice_clips_line_idx').on(t.userId, t.line), index('voice_clips_user_idx').on(t.userId)],
);
