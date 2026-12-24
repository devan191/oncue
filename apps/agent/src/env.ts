import { existsSync } from 'node:fs';
import { z } from 'zod';

const list = (fallback: string) =>
  z
    .string()
    .default(fallback)
    .transform((s) =>
      s
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean),
    );

const flag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');

const Env = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z.string().default('info'),
    DATABASE_URL: z.string().min(1),
    LIVEKIT_URL: z.string().default('ws://localhost:7880'),
    LIVEKIT_API_KEY: z.string().min(1),
    LIVEKIT_API_SECRET: z.string().min(1),

    LLM_BASE_URL: z.url().default('https://api.groq.com/openai/v1'),
    LLM_API_KEY: z.string().min(1, 'Get a free key at https://console.groq.com/keys'),
    LLM_MODELS: list('openai/gpt-oss-120b,openai/gpt-oss-20b,qwen/qwen3.8-27b'),
    LLM_FAST_MODELS: list('openai/gpt-oss-20b,qwen/qwen3.8-27b'),

    /** `auto` takes the model on this computer if there is one, then AssemblyAI if there is a key, then Deepgram. */
    STT_PROVIDER: z.enum(['auto', 'local', 'assemblyai', 'deepgram', 'whisper']).default('auto'),
    ASSEMBLYAI_API_KEY: z.string().trim().default(''),
    ASSEMBLYAI_MODEL: z.string().default('assemblyai-stt-3-7-realtime-agent'),
    /** Their servers in the EU unless set. Audio sent there is not used for training. */
    ASSEMBLYAI_URL: z.union([z.url(), z.literal('')]).default(''),
    /** One code such as `en`, if nobody ever mixes languages. Empty follows whatever is spoken. */
    ASSEMBLYAI_LANGUAGE: z.string().trim().default(''),
    /** For the model on this computer, in English: "Hindi". Empty follows whatever is spoken. */
    LOCAL_STT_LANGUAGE: z.string().trim().default(''),
    DEEPGRAM_API_KEY: z.string().min(1, 'Get a free key at https://console.deepgram.com'),
    DEEPGRAM_MODEL: z.string().default('nova-3'),
    /** `multi` handles people who switch languages mid-sentence. */
    DEEPGRAM_LANGUAGE: z.string().default('multi'),
    WHISPER_MODEL: z.string().default('whisper-large-v3-turbo'),

    /** Without it, the agent cannot look anything up. */
    TAVILY_API_KEY: z.string().trim().default(''),

    /** Copies voices online when the voice models are not installed here. Recordings of people who agree go there. */
    FISH_API_KEY: z.string().trim().default(''),
    FISH_MODEL: z.string().default('s3-pro-free'),

    AGENT_MAX_SESSIONS: z.coerce.number().int().min(1).default(4),
    /** The agent leaves a call after this long, so a forgotten tab cannot use up your credit. */
    AGENT_MAX_MINUTES: z.coerce.number().int().min(5).default(120),
    AGENT_HTTP_PORT: z.coerce.number().default(4100),
    /** Faster replies for more model calls. Off by default to protect free quotas. */
    AGENT_SPECULATIVE: flag,
  })
  .refine((e) => e.STT_PROVIDER !== 'assemblyai' || e.ASSEMBLYAI_API_KEY, {
    path: ['ASSEMBLYAI_API_KEY'],
    message: 'Get a free key at https://www.assemblyai.com/dashboard',
  })
  .refine((e) => e.LLM_MODELS.length > 0 && e.LLM_FAST_MODELS.length > 0, {
    path: ['LLM_MODELS'],
    message: 'List at least one model',
  });
export type Env = z.infer<typeof Env>;

export function loadEnv(): Env {
  for (const file of ['.env', '../../.env']) if (existsSync(file)) process.loadEnvFile(file);
  const result = Env.safeParse(process.env);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Configuration problem:\n${lines.join('\n')}`);
  }
  return result.data;
}
