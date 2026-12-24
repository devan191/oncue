/**
 * The real worker with scripted AI services, for browser tests and for trying the app without keys:
 *   pnpm --filter @interject/agent dev:scripted
 * Whatever anybody says is "heard" as the next scripted line, and the voice is a tone.
 */
import { existsSync } from 'node:fs';
import { connect } from '@interject/db';
import { pino } from 'pino';
import { SileroModel } from '../src/audio/vad.ts';
import { LiveKitTransport } from '../src/transport/livekit.ts';
import { VoiceStudio, voiceInstalled } from '../src/voice/studio.ts';
import { Worker } from '../src/worker.ts';
import { PitchEngine, ScriptedModel, ToneVoice } from './helpers.ts';

for (const file of ['.env', '../../.env']) if (existsSync(file)) process.loadEnvFile(file);
const {
  DATABASE_URL = '',
  LIVEKIT_URL = '',
  LIVEKIT_API_KEY = '',
  LIVEKIT_API_SECRET = '',
  LOG_LEVEL = 'info',
} = process.env;
const log = pino({ level: LOG_LEVEL });
const vad = await SileroModel.load();

const worker = new Worker({
  handle: connect(DATABASE_URL),
  providers: {
    voice: new ToneVoice(),
    llm: new ScriptedModel((messages) =>
      messages[0]?.content.startsWith('You write meeting recaps')
        ? JSON.stringify({
            summary: 'Priya asked when the demo is. It is on Friday at four.',
            decisions: ['The demo stays on Friday.'],
            actionItems: [{ owner: 'Dhruv', task: 'Share the demo link', due: 'Friday' }],
            openQuestions: ['Who is presenting the demo?'],
          })
        : 'The demo is on Friday at four.',
    ),
    transcriber: {
      name: 'scripted',
      open: ({ onTranscript }) => ({
        write: () => {},
        finalize: () =>
          setTimeout(() => onTranscript({ text: 'Nova, when is the demo?', final: true, flushed: true }), 150),
        close: () => {},
      }),
    },
  },
  createScorer: () => vad.createScorer(),
  createTransport: (m) =>
    new LiveKitTransport(
      {
        url: LIVEKIT_URL,
        apiKey: LIVEKIT_API_KEY,
        apiSecret: LIVEKIT_API_SECRET,
        roomName: `meeting_${m.id}`,
        meetingId: m.id,
        displayName: `${m.agent.name} (AI)`,
      },
      (err) => log.warn({ err }, 'media problem'),
    ),
  maxSessions: 8,
  emptyTimeoutMs: 15_000,
  speculative: false,
  // The real models are slow for a test. Set SCRIPTED_VOICES=real to hear them.
  // Real speech from a browser is no steady tone, and its pitch differs a lot from one recording to the next.
  voices: process.env.SCRIPTED_VOICES === 'real' && voiceInstalled() ? new VoiceStudio() : new PitchEngine(2000),
  log,
});
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () => worker.stop().then(() => process.exit(0)));
await worker.start();
