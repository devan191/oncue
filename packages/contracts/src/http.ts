import { z } from 'zod';

const trimmed = (max: number) => z.string().trim().max(max);

export const VOICES = [
  { id: 'aura-2-thalia-en', label: 'Thalia' },
  { id: 'aura-2-andromeda-en', label: 'Andromeda' },
  { id: 'aura-2-apollo-en', label: 'Apollo' },
  { id: 'aura-2-arcas-en', label: 'Arcas' },
] as const;

export const Brief = z.object({
  /** What to say when asked for an update. */
  update: trimmed(2000).default(''),
  /** Background it may use to answer questions. */
  context: trimmed(6000).default(''),
  /** Topics to decline and hand back. */
  boundaries: trimmed(1000).default(''),
});
export type Brief = z.infer<typeof Brief>;

export const AgentSettings = z
  .object({
    name: trimmed(30)
      .min(2)
      .regex(/^[\p{L}][\p{L}\p{M} '-]*$/u, 'Use letters only, so people can say it')
      .default('Nova'),
    voice: z.enum(VOICES.map((v) => v.id) as [string, ...string[]]).default(VOICES[0].id),
    mode: z.enum(['participant', 'delegate']).default('participant'),
    /** Delegate mode: the person being represented. */
    principalName: trimmed(60).default(''),
    proactivity: z.enum(['quiet', 'balanced', 'active']).default('balanced'),
    canInterrupt: z.boolean().default(false),
    /** Off for meetings without an AI. */
    enabled: z.boolean().default(true),
    /** Come in with the first person. A stand-in is no use if its owner has to be there to invite it. */
    autoJoin: z.boolean().default(true),
    /** May look things up on the web, if the server has a key for it. Never while standing in for somebody. */
    webSearch: z.boolean().default(true),
    brief: Brief.default({ update: '', context: '', boundaries: '' }),
    /** Names and terms that are easily misheard. */
    vocabulary: z.array(trimmed(50).min(1)).max(60, 'At most 60 words').default([]),
  })
  .refine((s) => s.mode !== 'delegate' || s.principalName.length > 0, {
    path: ['principalName'],
    message: 'Say who the agent is standing in for',
  });
export type AgentSettings = z.infer<typeof AgentSettings>;

export const SignupBody = z.object({
  email: z
    .email()
    .max(254)
    .transform((e) => e.toLowerCase()),
  name: trimmed(60).min(1),
  password: z.string().min(10, 'Use at least 10 characters').max(200),
  /** Only checked if the server sets SIGNUP_CODE. */
  code: trimmed(100).default(''),
});
export const LoginBody = z.object({
  email: z
    .email()
    .max(254)
    .transform((e) => e.toLowerCase()),
  password: z.string().max(200),
});
const when = z.iso.datetime({ offset: true }).nullable();
export const CreateMeetingBody = z.object({
  title: trimmed(120).min(1).default('Quick meeting'),
  scheduledFor: when.default(null),
  /** Left out: what the account is set to. */
  waitingRoom: z.boolean().optional(),
  /** Left out: use the assistant saved on the account. */
  agent: AgentSettings.optional(),
});
export type CreateMeetingInput = z.input<typeof CreateMeetingBody>;
export const UpdateMeetingBody = z.object({
  title: trimmed(120).min(1).optional(),
  scheduledFor: when.optional(),
  waitingRoom: z.boolean().optional(),
  agent: AgentSettings.optional(),
});
export type UpdateMeetingInput = z.input<typeof UpdateMeetingBody>;
export const MeetingDefaults = z.object({ waitingRoom: z.boolean().default(false) });
export type MeetingDefaults = z.infer<typeof MeetingDefaults>;
export const UpdateAccountBody = z.object({
  name: trimmed(60).min(1).optional(),
  title: trimmed(60).optional(),
  pronouns: trimmed(30).optional(),
  defaults: MeetingDefaults.optional(),
  assistant: AgentSettings.optional(),
});
export type UpdateAccountInput = z.input<typeof UpdateAccountBody>;
/** Changing how you sign in needs the password, so an unlocked computer is not enough. */
export const ChangePasswordBody = z.object({
  current: z.string().max(200),
  next: z.string().min(10, 'Use at least 10 characters').max(200),
});
export const ChangeEmailBody = z.object({
  email: z
    .email('That is not an email address')
    .max(254)
    .transform((e) => e.toLowerCase()),
  password: z.string().max(200),
});
export const DeleteAccountBody = z.object({ password: z.string().max(200) });

export const PHOTO_TYPES = ['image/webp', 'image/jpeg', 'image/png'] as const;
export const PHOTO_MAX_BYTES = 300 * 1024;

export const EXPORT_FORMATS = ['pdf', 'docx', 'txt'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];
const flag = (on: boolean) =>
  z
    .enum(['0', '1'])
    .default(on ? '1' : '0')
    .transform((v) => v === '1');
export const ExportQuery = z.object({
  format: z.enum(EXPORT_FORMATS),
  notes: flag(true),
  transcript: flag(true),
  times: flag(true),
  /** Dates are written the way they read on the person's own clock. */
  timeZone: trimmed(60).default('UTC'),
});

export const JoinBody = z.object({
  name: trimmed(60).min(1),
  /** Given back by an earlier join. Keeps a guest the same person across a reload. */
  admissionId: z.uuid().optional(),
});
export const AdmitBody = z.object({ admit: z.boolean() });

export interface UserView {
  id: string;
  email: string;
  name: string;
  title: string;
  pronouns: string;
  /** Address of the picture, or null for initials. */
  photo: string | null;
  defaults: MeetingDefaults;
  assistant: AgentSettings;
}
export interface SessionView {
  id: string;
  device: string;
  since: string;
  current: boolean;
}
export type JobStatus = 'queued' | 'running' | 'done' | 'failed';

export interface MeetingSummary {
  id: string;
  code: string;
  title: string;
  status: 'open' | 'ended';
  agentName: string;
  agentEnabled: boolean;
  mode: AgentSettings['mode'];
  waitingRoom: boolean;
  scheduledFor: string | null;
  createdAt: string;
  endedAt: string | null;
}

export interface TurnView {
  id: string;
  speakerName: string;
  isAgent: boolean;
  text: string;
  startedAt: string;
  interrupted: boolean;
  viaChat: boolean;
}

export interface MeetingDetail extends MeetingSummary {
  agent: AgentSettings;
  attendance: JobStatus | null;
  attendanceError: string | null;
  recapStatus: JobStatus | null;
  recap: import('./recap.ts').Recap | null;
  turns: TurnView[];
}

/** What anyone with the link may see before joining. */
export interface MeetingLobby {
  code: string;
  title: string;
  status: 'open' | 'ended';
  hostName: string;
  scheduledFor: string | null;
  waitingRoom: boolean;
  /** Null when there is no AI in this meeting. */
  agentName: string | null;
  representing: string | null;
  isHost: boolean;
  /** Who is in the call now. Names only where the link alone lets you in. */
  present: { count: number; names: string[] };
}

export interface JoinAdmitted {
  status: 'admitted';
  admissionId: string | null;
  url: string;
  token: string;
  identity: string;
  meetingId: string;
  isHost: boolean;
}
export type JoinResponse = JoinAdmitted | { status: 'waiting'; admissionId: string };
export type WaitingGuest = { id: string; name: string; since: string };

export interface ApiError {
  error: { code: string; message: string; fields?: Record<string, string> };
}
