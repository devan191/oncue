import { z } from 'zod';

/** LiveKit data topic used in both directions. */
export const TOPIC = 'interject';
export const AGENT_IDENTITY_PREFIX = 'agent:';
export const USER_IDENTITY_PREFIX = 'user:';

const FloorState = z.enum(['idle', 'listening', 'preparing', 'holding', 'speaking', 'ducked', 'paused', 'muted']);

export const DecisionMessage = z.object({
  t: z.literal('decision'),
  at: z.number(),
  kind: z.string(),
  reason: z.string(),
  speakerName: z.string().optional(),
  confidence: z.number().optional(),
  signals: z.array(z.string()).optional(),
});

/** Agent to browsers. Clients must check that the sender is the agent. */
export const AgentMessage = z.discriminatedUnion('t', [
  z.object({ t: z.literal('state'), state: FloorState }),
  z.object({ t: z.literal('hand'), raised: z.boolean(), reason: z.string() }),
  z.object({
    t: z.literal('caption'),
    /** Stable for one utterance: later messages replace earlier ones. */
    id: z.string(),
    speakerId: z.string(),
    speakerName: z.string(),
    isAgent: z.boolean(),
    text: z.string(),
    final: z.boolean(),
  }),
  DecisionMessage,
  z.object({
    t: z.literal('latency'),
    replyId: z.string(),
    totalMs: z.number(),
    modelMs: z.number(),
    voiceMs: z.number(),
  }),
  /** An answer typed into the chat. `private` ones were sent to one person only. */
  z.object({ t: z.literal('chat'), id: z.string(), text: z.string(), private: z.boolean() }),
  z.object({ t: z.literal('notice'), level: z.enum(['info', 'warning']), text: z.string() }),
]);
export type AgentMessage = z.infer<typeof AgentMessage>;

/** Browser to agent. */
export const ClientMessage = z.object({
  t: z.literal('command'),
  /** `catch_up` is answered privately to whoever asked. */
  command: z.enum(['mute', 'unmute', 'stop', 'speak_now', 'catch_up']),
});
export type ClientMessage = z.infer<typeof ClientMessage>;

export const REACTIONS = ['👍', '👏', '❤️', '😂', '🎉', '😮'] as const;

/** Between people. The agent reads the chat too. */
export const PeerMessage = z.discriminatedUnion('t', [
  z.object({ t: z.literal('chat'), id: z.string().max(60), text: z.string().trim().min(1).max(2000) }),
  z.object({ t: z.literal('reaction'), emoji: z.enum(REACTIONS) }),
  z.object({ t: z.literal('raise'), raised: z.boolean() }),
]);
export type PeerMessage = z.infer<typeof PeerMessage>;

const encoder = new TextEncoder();
const decoder = new TextDecoder();
export const encodeMessage = (m: AgentMessage | ClientMessage | PeerMessage) =>
  encoder.encode(JSON.stringify(m)) as Uint8Array<ArrayBuffer>;

/** Returns null for anything malformed: peers are not trusted. */
export function decodeMessage<T>(schema: z.ZodType<T>, data: Uint8Array): T | null {
  try {
    const parsed = schema.safeParse(JSON.parse(decoder.decode(data)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
