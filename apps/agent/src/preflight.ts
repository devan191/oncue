/**
 * Tries every outside service with your real keys and times it: pnpm preflight
 * Uses a few model requests and about a cent of Deepgram credit.
 */

import { pathToFileURL } from 'node:url';
import { AgentSettings } from '@interject/contracts';
import { connect } from '@interject/db';
import { sql } from 'drizzle-orm';
import { RoomServiceClient } from 'livekit-server-sdk';
import { concat, INPUT_RATE, msToSamples, OUTPUT_RATE } from './audio/pcm.ts';
import { loadEnv } from './env.ts';
import { DeepgramVoice } from './providers/deepgram-tts.ts';
import { OpenAiCompatibleModel } from './providers/openai-llm.ts';
import { transcribers } from './providers/stt.ts';
import { TavilySearch } from './providers/tavily-search.ts';
import type { LanguageModel, Transcriber, Voice } from './providers/types.ts';
import { ConversationMemory } from './session/memory.ts';
import { replyMessages } from './session/prompts.ts';
import { SentenceSplitter } from './session/sentences.ts';
import { VoiceStudio, voiceInstalled } from './voice/studio.ts';

const QUESTION = 'Nova, when is the demo, and who is presenting it?';
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] as number;

/** 24 kHz to 16 kHz by averaging neighbours: plenty for speech recognition. */
export function to16k(input: Int16Array): Int16Array {
  const out = new Int16Array(Math.floor((input.length * INPUT_RATE) / OUTPUT_RATE));
  for (let i = 0; i < out.length; i++) {
    const at = (i * OUTPUT_RATE) / INPUT_RATE;
    const low = Math.floor(at);
    const a = input[low] as number;
    out[i] = Math.round(a + ((input[low + 1] ?? a) - a) * (at - low));
  }
  return out;
}

export async function checkVoice(voice: Voice, voiceId: string, runs = 3) {
  const times: number[] = [];
  let audio: Int16Array = new Int16Array(0);
  for (let i = 0; i < runs; i++) {
    const started = performance.now();
    const chunks: Int16Array[] = [];
    for await (const c of voice.synthesize(QUESTION, { voice: voiceId, signal: AbortSignal.timeout(15_000) })) {
      if (chunks.length === 0) times.push(performance.now() - started);
      chunks.push(c);
    }
    audio = concat(chunks);
  }
  if (audio.length === 0) throw new Error('no audio came back');
  return { ms: median(times), audio };
}

/** Plays the audio in at talking speed, like a microphone, then times the final transcript. */
export async function checkHearing(transcriber: Transcriber, audio: Int16Array) {
  return new Promise<{ ms: number; text: string }>((resolve, reject) => {
    let stopped = 0;
    let done = false;
    let text = '';
    const timer = setTimeout(
      () => reject(new Error('no transcript within 15 seconds of the question')),
      15_000 + audio.length / 16,
    );
    const finish = (f: () => void) => {
      clearTimeout(timer);
      done = true;
      stream.close();
      f();
    };
    const stream = transcriber.open({
      speakerId: 'preflight',
      keyterms: ['Nova'],
      onTranscript: (e) => {
        const all = [text, e.text].filter(Boolean).join(' ');
        if (e.final) text = all;
        if (e.flushed && stopped > 0) finish(() => resolve({ ms: performance.now() - stopped, text: all }));
      },
      onError: (e) => finish(() => reject(e)),
    });
    void (async () => {
      // Let the connection open first, as it has in a call by the time anyone speaks.
      await new Promise((r) => setTimeout(r, 1500));
      const step = msToSamples(20, INPUT_RATE);
      const quiet = new Int16Array(step);
      const spoken = Math.ceil(audio.length / step);
      // A call notices the end of speech after 200 ms. Some transcribers want to hear the silence as well.
      const end = spoken + (stream.continuous ? 10 : 0);
      const from = performance.now();
      stream.speechStarted?.();
      for (let n = 0; n < end || (stream.continuous && !done); n++) {
        stream.write(n < spoken ? audio.slice(n * step, (n + 1) * step) : quiet);
        const wait = from + (n + 1) * 20 - performance.now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        if (n + 1 === end) {
          stopped = performance.now();
          stream.finalize();
        }
      }
    })();
  });
}

/** Uses the real prompt, and times the first speakable piece, because that is what a caller waits for. */
export async function checkThinking(llm: LanguageModel) {
  const settings = AgentSettings.parse({
    brief: { context: 'The demo is on Friday at four. Priya is presenting it.' },
  });
  const addressee = { target: { kind: 'agent' as const }, agentProbability: 1, signals: [] };
  const messages = replyMessages(
    {
      settings,
      meetingTitle: 'Weekly sync',
      people: ['Arjun', 'Priya'],
      memory: new ConversationMemory(),
      nameOf: () => 'Arjun',
    },
    {
      kind: 'addressed',
      urgency: 'normal',
      reason: '',
      reconsider: false,
      turns: [{ id: 't', speaker: 'arjun', text: QUESTION, startedAt: 0, endedAt: 0, addressee }],
    },
  );
  const started = performance.now();
  const splitter = new SentenceSplitter();
  let ms = 0;
  let text = '';
  for await (const piece of llm.stream(messages)) {
    text += piece;
    if (splitter.push(piece).length > 0 && ms === 0) ms = performance.now() - started;
  }
  return { ms: ms || performance.now() - started, text: text.trim() };
}

export function explain(e: unknown): string {
  const { status, message, code, cause } = e as { status?: number; message?: string; code?: string; cause?: unknown };
  if (status === 401 || status === 403) return 'the key was rejected. Check it in .env for typos or missing characters';
  if (status === 402) return 'the account has no credit left';
  if (status === 404) return 'not available on your account. The model may have been renamed; see LLM_MODELS in .env';
  if (status === 429)
    return 'the free limit is used up for now. Wait a minute, or until tomorrow if it was the daily limit';
  // Node reports every network problem as "fetch failed" and hides the reason one level down.
  if (message === 'fetch failed') {
    return cause ? `could not connect (${explain(cause)}). Check your internet, VPN or firewall` : 'could not connect';
  }
  const reason = message || code || String(e);
  return /ECONNREFUSED/.test(`${code} ${reason}`) ? 'nothing is listening there. Is it running?' : reason;
}

async function main() {
  const env = loadEnv();
  let failed = 0;
  async function step<T>(name: string, run: () => Promise<T>, show: (v: T) => string): Promise<T | null> {
    try {
      const value = await run();
      console.log(`  OK    ${name}: ${show(value)}`);
      return value;
    } catch (e) {
      failed++;
      console.log(`  FAIL  ${name}: ${explain(e)}`);
      return null;
    }
  }

  console.log('\nChecking with your real keys. This takes about 20 seconds.\n');
  await step(
    'Database',
    async () => {
      const handle = connect(env.DATABASE_URL, { max: 1 });
      try {
        await handle.db.execute(sql`select 1`);
        await handle.db.execute(sql`select 1 from jobs limit 1`).catch(() => {
          throw new Error('connected, but empty. Run: pnpm db:migrate');
        });
      } finally {
        await handle.close();
      }
    },
    () => 'connected',
  );
  await step(
    'LiveKit (call audio)',
    () =>
      new RoomServiceClient(
        env.LIVEKIT_URL.replace(/^ws/, 'http'),
        env.LIVEKIT_API_KEY,
        env.LIVEKIT_API_SECRET,
      ).listRooms(),
    () => env.LIVEKIT_URL,
  );
  const voice = await step(
    'Speaking (Deepgram Aura)',
    () => checkVoice(new DeepgramVoice({ apiKey: env.DEEPGRAM_API_KEY }), 'aura-2-thalia-en'),
    (v) => `first sound after ${Math.round(v.ms)} ms`,
  );
  let hearing: { ms: number; text: string } | null = null;
  if (voice) {
    // All of them are tried: the later ones take over when the first fails.
    const all = transcribers(env);
    for (const [i, { label, transcriber }] of all.entries()) {
      const r = await step(
        `Hearing (${label}${i > 0 ? ', in reserve' : ''})`,
        async () => {
          await transcriber.warmUp?.();
          return checkHearing(transcriber, to16k(voice.audio));
        },
        (v) => `${Math.round(v.ms)} ms, heard "${v.text}"`,
      );
      hearing ??= r;
      transcriber.close?.();
    }
    if (all.length === 1 && env.STT_PROVIDER === 'auto') {
      console.log('  --    More accurate hearing: pnpm hearing:setup if you have a graphics card, or a free');
      console.log('        ASSEMBLYAI_API_KEY from https://www.assemblyai.com/dashboard');
    }
  }
  let thinking: number | null = null;
  for (const model of env.LLM_MODELS) {
    const llm = new OpenAiCompatibleModel({
      baseUrl: env.LLM_BASE_URL,
      apiKey: env.LLM_API_KEY,
      models: [model],
      fastModels: [model],
      firstTokenTimeoutMs: 15_000,
    });
    const r = await step(
      `Thinking (${model})`,
      () => checkThinking(llm),
      (v) => `${Math.round(v.ms)} ms, said "${v.text}"`,
    );
    if (r) thinking ??= r.ms;
  }

  if (env.TAVILY_API_KEY) {
    await step(
      'Searching the web (Tavily)',
      async () => {
        const started = performance.now();
        const results = await new TavilySearch({ apiKey: env.TAVILY_API_KEY }).search('LiveKit');
        return { ms: performance.now() - started, count: results.length };
      },
      (v) => `${Math.round(v.ms)} ms, ${v.count} results`,
    );
  } else console.log('  --    Searching the web: no TAVILY_API_KEY. Optional, free: https://app.tavily.com');

  if (voiceInstalled() && voice) {
    const studio = new VoiceStudio();
    await step(
      'Your own voice',
      async () => {
        // Copies the voice from above, only to time it.
        await studio.listen('preflight', concat([voice.audio, voice.audio]));
        const started = performance.now();
        let first = 0;
        let samples = 0;
        for await (const c of studio.speak('preflight', QUESTION)) {
          first ||= performance.now() - started;
          samples += c.length;
        }
        return { first, pace: ((samples / OUTPUT_RATE) * 1000) / (performance.now() - started) };
      },
      (v) =>
        `first sound after ${Math.round(v.first)} ms, ${v.pace.toFixed(1)} times as fast as speech` +
        (v.pace < 1.1 ? '. That is too slow for a call, so Nova will use its ordinary voice' : ''),
    );
    studio.close();
  } else if (!voiceInstalled() && env.FISH_API_KEY) {
    console.log(`  --    Your own voice: copied online with Fish Audio (${env.FISH_MODEL}). Record it to try it`);
  } else if (!voiceInstalled()) console.log('  --    Your own voice: not set up. Optional: pnpm voice:setup');

  if (voice && hearing && thinking !== null) {
    // The engine waits 350 ms after a finished question; detecting the silence (200 ms) and transcribing overlap with that.
    const total = Math.max(350, 200 + hearing.ms) + thinking + voice.ms;
    console.log(
      `\nExpect an answer to start roughly ${(total / 1000).toFixed(1)} s after a question, plus network delay in the call.`,
    );
    console.log('The call page shows the measured time for every real answer.');
  }
  console.log(
    failed
      ? `\n${failed} problem${failed > 1 ? 's' : ''} to fix before a call.\n`
      : '\nAll good. Start it with: pnpm dev\n',
  );
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
