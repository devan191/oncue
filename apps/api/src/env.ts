import { existsSync } from 'node:fs';
import { z } from 'zod';

const Env = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z.string().default('info'),
    API_PORT: z.coerce.number().default(4000),
    DATABASE_URL: z.string().min(1),
    /** Where browsers load the app from. Used to reject cross-site requests. */
    WEB_ORIGIN: z.url().default('http://localhost:3000'),
    /** Address the browser uses to reach LiveKit. */
    LIVEKIT_PUBLIC_URL: z.string().default('ws://localhost:7880'),
    /** Address this server uses to reach LiveKit. */
    LIVEKIT_URL: z.string().default('ws://localhost:7880'),
    LIVEKIT_API_KEY: z.string().min(1),
    LIVEKIT_API_SECRET: z.string().min(32, 'LiveKit secrets must be at least 32 characters'),
    /** If set, creating an account needs this code. Keeps strangers off your AI credit. */
    SIGNUP_CODE: z
      .string()
      .optional()
      .transform((s) => s?.trim() || undefined),
    SESSION_DAYS: z.coerce.number().default(14),
    /** Bearer token for /metrics. Without one, /metrics is off in production. */
    METRICS_TOKEN: z.string().optional(),
    /** How many proxies sit in front, so rate limits see the real client address. */
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(1),
  })
  .superRefine((e, ctx) => {
    if (e.NODE_ENV !== 'production') return;
    if (e.LIVEKIT_API_SECRET.includes('devsecret')) {
      ctx.addIssue({ code: 'custom', path: ['LIVEKIT_API_SECRET'], message: 'Replace the development secret' });
    }
    if (!e.WEB_ORIGIN.startsWith('https://') && !/localhost|127\.0\.0\.1/.test(e.WEB_ORIGIN)) {
      ctx.addIssue({ code: 'custom', path: ['WEB_ORIGIN'], message: 'Must be https in production' });
    }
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
