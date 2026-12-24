import { z } from 'zod';

/** Recordings are 24 kHz, mono, 16 bit: what the voice model listens to. */
export const VOICE_SAMPLE_RATE = 24_000;
export const VOICE_CLIP_MIN_SECONDS = 1.5;
export const VOICE_CLIP_MAX_SECONDS = 20;
export const VOICE_CLIP_MAX_BYTES = 44 + VOICE_SAMPLE_RATE * 2 * (VOICE_CLIP_MAX_SECONDS + 1);

/**
 * What people read out. The first line is the agreement, in their own voice. The others move between a
 * statement, a question, surprise and a list, because the copy can only be as lively as the recording.
 */
export const voiceLines = (name: string, assistant: string): string[] => [
  `My name is ${name}, and I agree that ${assistant} may speak with a copy of my voice in my meetings.`,
  "Morning, everyone. Yesterday I finished the search page, and today I'm fixing the two bugs you found in it.",
  'Sorry, can I stop you there for a second? When you say next week, do you mean Monday or Friday?',
  "Oh, that's brilliant! I honestly didn't think we'd get it working before the holidays.",
  "So we need three things: the final design, a list of who's testing, and somebody to write to the customers.",
];
export const VOICE_LINE_COUNT = 5;
/** Enough for a first copy. The rest makes it better. */
export const VOICE_LINES_NEEDED = 3;

export const VOICE_STATUSES = ['empty', 'queued', 'working', 'ready', 'failed'] as const;
export type VoiceStatus = (typeof VOICE_STATUSES)[number];

/**
 * Where voices are copied: on the computer that runs the agent, or with an online service on servers that are
 * too small for the model. The second needs an agreement of its own, because recordings then leave the server.
 */
export type VoiceMaker = 'here' | 'online';
export const ONLINE_VOICE_SERVICE = { name: 'Fish Audio', privacy: 'https://fish.audio/privacy/' };

export const VoiceConsentBody = z.object({ agree: z.literal(true), online: z.literal(true).optional() });
export const UpdateVoiceBody = z.object({
  useInStandIn: z.boolean().optional(),
  learning: z.boolean().optional(),
});
export type UpdateVoiceInput = z.input<typeof UpdateVoiceBody>;
export const VoiceClipQuery = z.object({
  line: z.coerce
    .number()
    .int()
    .min(0)
    .max(VOICE_LINE_COUNT - 1),
});

/** One point in the history of a voice: how close the copy was after it was last worked out. */
export interface VoiceScore {
  at: string;
  /** 0 to 1, compared with how much the person's own recordings differ from each other. */
  match: number;
  /** Seconds of their voice it could choose from. */
  seconds: number;
  /** Null for the first copy, or the meeting it learned from. */
  meeting: string | null;
}
export interface VoiceClipView {
  id: string;
  source: 'recorded' | 'meeting';
  /** Which line was read. Null for a moment from a meeting. */
  line: number | null;
  meetingTitle: string | null;
  seconds: number;
  createdAt: string;
}
export interface VoiceView {
  status: VoiceStatus;
  /** Why it failed or is waiting, in words for the person. */
  problem: string;
  agreedAt: string;
  /** They also agreed that their recordings go to the online service. */
  onlineAgreed: boolean;
  useInStandIn: boolean;
  learning: boolean;
  /** Null for a copy made online: nothing here can measure it. */
  match: number | null;
  /** There is a copy to listen to and to use. Stays true while a better one is being worked out. */
  usable: boolean;
  /** Changes with every new copy, so the browser does not play an old one. */
  version: number;
  history: VoiceScore[];
  clips: VoiceClipView[];
}
export interface VoiceResponse {
  voice: VoiceView | null;
  /** Null if voices cannot be copied on this server at the moment. */
  maker: VoiceMaker | null;
}
