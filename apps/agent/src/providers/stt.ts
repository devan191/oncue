import type { Env } from '../env.ts';
import { hearingInstalled } from '../local/install.ts';
import { LocalServer } from '../local/server.ts';
import { AssemblyAiTranscriber } from './assemblyai-stt.ts';
import { BackedUpTranscriber } from './backup-stt.ts';
import { DeepgramTranscriber } from './deepgram-stt.ts';
import { LocalTranscriber } from './local-stt.ts';
import type { ProviderError, Transcriber } from './types.ts';
import { WhisperTranscriber } from './whisper-stt.ts';

export interface Choice {
  label: string;
  transcriber: Transcriber;
  /** Nothing leaves this computer. */
  local?: boolean;
}

export interface Reports {
  onLocalProblem?: (e: Error) => void;
  onLocalReady?: () => void;
}

/** Every transcriber that is set up here, best first. The later ones take over when one fails. */
export function transcribers(env: Env, reports: Reports = {}, folder?: string): Choice[] {
  if (env.STT_PROVIDER === 'whisper') {
    const { LLM_BASE_URL: baseUrl, LLM_API_KEY: apiKey, WHISPER_MODEL: model } = env;
    return [{ label: 'Whisper', transcriber: new WhisperTranscriber({ baseUrl, apiKey, model }) }];
  }
  const all: Choice[] = [];
  const installed = env.STT_PROVIDER === 'auto' || env.STT_PROVIDER === 'local' ? hearingInstalled(folder) : null;
  if (installed) {
    const server = new LocalServer(installed, {
      ...(env.LOCAL_STT_LANGUAGE ? { language: env.LOCAL_STT_LANGUAGE } : {}),
      ...(reports.onLocalProblem ? { onProblem: reports.onLocalProblem } : {}),
      ...(reports.onLocalReady ? { onReady: reports.onLocalReady } : {}),
    });
    all.push({ label: installed.name, transcriber: new LocalTranscriber(server), local: true });
  } else if (env.STT_PROVIDER === 'local') {
    throw new Error('STT_PROVIDER=local needs a model on this computer. Run: pnpm hearing:setup');
  }
  if (env.ASSEMBLYAI_API_KEY && env.STT_PROVIDER !== 'deepgram') {
    const transcriber = new AssemblyAiTranscriber({
      apiKey: env.ASSEMBLYAI_API_KEY,
      model: env.ASSEMBLYAI_MODEL,
      ...(env.ASSEMBLYAI_LANGUAGE ? { language: env.ASSEMBLYAI_LANGUAGE } : {}),
      ...(env.ASSEMBLYAI_URL ? { url: env.ASSEMBLYAI_URL } : {}),
    });
    all.push({ label: 'AssemblyAI', transcriber });
  }
  const { DEEPGRAM_API_KEY: apiKey, DEEPGRAM_MODEL: model, DEEPGRAM_LANGUAGE: language } = env;
  all.push({ label: 'Deepgram', transcriber: new DeepgramTranscriber({ apiKey, model, language }) });
  return all;
}

export function chooseTranscriber(choices: Choice[], onSwitch: (e: ProviderError) => void = () => {}): Transcriber {
  return choices
    .map((c) => c.transcriber)
    .reduceRight((second, first) => new BackedUpTranscriber(first, second, onSwitch));
}
