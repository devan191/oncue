import { createServer } from 'node:http';
import { connect } from '@interject/db';
import { dispose } from '@livekit/rtc-node';
import { sql } from 'drizzle-orm';
import { pino } from 'pino';
import { SileroModel } from './audio/vad.ts';
import { loadEnv } from './env.ts';
import { registry } from './metrics.ts';
import { DeepgramVoice } from './providers/deepgram-tts.ts';
import { OpenAiCompatibleModel } from './providers/openai-llm.ts';
import { chooseTranscriber, transcribers } from './providers/stt.ts';
import { TavilySearch } from './providers/tavily-search.ts';
import type { Providers } from './providers/types.ts';
import { LiveKitTransport } from './transport/livekit.ts';
import { FishVoices } from './voice/fish.ts';
import { VoiceStudio, voiceInstalled } from './voice/studio.ts';
import { Worker } from './worker.ts';

const env = loadEnv();
const log = pino({
  level: env.LOG_LEVEL,
  ...(env.NODE_ENV === 'development' ? { transport: { target: 'pino-pretty' } } : {}),
});

const hearing = transcribers(env, {
  onLocalProblem: (err) =>
    log.warn({ err }, 'the transcription model on this computer stopped; another one takes over'),
  onLocalReady: () => log.info('transcribing on this computer again'),
});
const providers: Providers = {
  transcriber: chooseTranscriber(hearing, (err) => log.warn({ err }, 'another transcriber takes over')),
  llm: new OpenAiCompatibleModel({
    baseUrl: env.LLM_BASE_URL,
    apiKey: env.LLM_API_KEY,
    models: env.LLM_MODELS,
    fastModels: env.LLM_FAST_MODELS,
    onFallback: (model, reason) => log.warn({ model, reason }, 'trying the next model'),
  }),
  voice: new DeepgramVoice({ apiKey: env.DEEPGRAM_API_KEY }),
  ...(env.TAVILY_API_KEY ? { search: new TavilySearch({ apiKey: env.TAVILY_API_KEY }) } : {}),
};
log.info(env.TAVILY_API_KEY ? 'web search is on' : 'web search is off: there is no TAVILY_API_KEY');

if (hearing[0]?.local) {
  const { label } = hearing[0];
  log.info(`loading ${label} for transcription`);
  providers.transcriber.warmUp?.().then(
    () => log.info(`transcribing on this computer with ${label}`),
    (err) => log.warn({ err }, `${label} did not start; ${hearing[1]?.label} transcribes until it does`),
  );
} else if (env.STT_PROVIDER === 'auto' && hearing.length === 1) {
  log.warn('For more accurate transcripts: `pnpm hearing:setup` with a graphics card, or an ASSEMBLYAI_API_KEY');
}
const handle = connect(env.DATABASE_URL, { onError: (err) => log.error({ err }, 'idle database connection failed') });
const vad = await SileroModel.load();
const studio = voiceInstalled() ? new VoiceStudio() : null;
const onlineVoices =
  !studio && env.FISH_API_KEY ? new FishVoices({ apiKey: env.FISH_API_KEY, model: env.FISH_MODEL }) : null;
if (studio) log.info('voices are copied on this computer');
else if (onlineVoices) log.info('voices are copied with Fish Audio, for people who agree to that');
else log.info('voice copies are off: run `pnpm voice:setup` or set FISH_API_KEY');
const worker = new Worker({
  handle,
  providers,
  createScorer: () => vad.createScorer(),
  createTransport: (m) =>
    new LiveKitTransport(
      {
        url: env.LIVEKIT_URL,
        apiKey: env.LIVEKIT_API_KEY,
        apiSecret: env.LIVEKIT_API_SECRET,
        roomName: `meeting_${m.id}`,
        meetingId: m.id,
        displayName:
          m.agent.mode === 'delegate' ? `${m.agent.name} (AI for ${m.agent.principalName})` : `${m.agent.name} (AI)`,
      },
      (err) => log.warn({ err }, 'media problem'),
    ),
  maxSessions: env.AGENT_MAX_SESSIONS,
  maxDurationMs: env.AGENT_MAX_MINUTES * 60_000,
  speculative: env.AGENT_SPECULATIVE,
  ...(studio ? { voices: studio } : {}),
  ...(onlineVoices ? { onlineVoices } : {}),
  log,
});

// Not published outside the private network; see docker-compose.yml.
const http = createServer(async (req, res) => {
  if (req.url === '/healthz') return void res.end('ok');
  if (req.url === '/readyz') {
    const ok = await handle.db.execute(sql`select 1`).then(
      () => true,
      () => false,
    );
    res.statusCode = ok ? 200 : 503;
    return void res.end(ok ? 'ok' : 'database unavailable');
  }
  if (req.url === '/metrics') {
    res.setHeader('content-type', registry.contentType);
    return void res.end(await registry.metrics());
  }
  res.statusCode = 404;
  res.end();
}).listen(env.AGENT_HTTP_PORT);

let closing = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    if (closing) return;
    closing = true;
    log.info({ signal, sessions: worker.sessions }, 'shutting down');
    http.close();
    await worker.stop();
    studio?.close();
    providers.transcriber.close?.();
    await handle.close();
    await dispose();
    process.exit(0);
  });
}

await worker.start();
