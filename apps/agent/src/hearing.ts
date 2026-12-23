/**
 * Compares the transcribers on your own voice: pnpm hearing
 * Uses the lines recorded under Settings, Your voice, because what was said there is known, and sends them
 * through the same path as a call: voice detection, live transcription, corrections.
 */
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { voiceLines } from '@interject/contracts';
import { connect, schema } from '@interject/db';
import { words } from '@interject/engine';
import { and, asc, eq, isNotNull } from 'drizzle-orm';
import { concat, INPUT_RATE, msToSamples } from './audio/pcm.ts';
import { SileroModel } from './audio/vad.ts';
import { loadEnv } from './env.ts';
import { explain } from './preflight.ts';
import { type Choice, transcribers } from './providers/stt.ts';
import type { Transcriber } from './providers/types.ts';
import { Microphone } from './session/microphone.ts';
import { to16k, toFloat, toInt16 } from './voice/dsp.ts';
import { fromBytes } from './voice/store.ts';

/** Words that would have to be changed, added or taken out. */
export function mistakes(said: string, heard: string): number {
  const a = words(said);
  const b = words(heard);
  let row = b.map((_, j) => j + 1);
  row.unshift(0);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next.push(
        Math.min(
          (row[j] as number) + 1,
          (next[j - 1] as number) + 1,
          (row[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1),
        ),
      );
    }
    row = next;
  }
  return row[b.length] as number;
}

/** One line, at the speed it was spoken, through a microphone like the ones in a call. */
export async function hear(vad: SileroModel, transcriber: Transcriber, line: Int16Array, keyterms: string[]) {
  let failed: Error | null = null;
  const mic = new Microphone(
    vad.createScorer(),
    transcriber,
    'you',
    { keyterms },
    {
      onSpeechStart() {},
      onSpeechEnd() {},
      onTranscript() {},
      onError: (e) => {
        failed = e;
      },
    },
    () => performance.now(),
  );
  const quiet = (ms: number) => new Int16Array(msToSamples(ms, INPUT_RATE));
  const all = concat([quiet(1500), line, quiet(1200)]);
  const step = msToSamples(20, INPUT_RATE);
  const from = performance.now();
  try {
    for (let n = 0; n * step < all.length; n++) {
      mic.push(all.slice(n * step, (n + 1) * step));
      mic.tick(performance.now());
      const wait = from + (n + 1) * 20 - performance.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      if (failed) throw failed;
    }
    return await mic.commit();
  } finally {
    mic.close();
  }
}

async function main() {
  const env = loadEnv();
  const handle = connect(env.DATABASE_URL, { max: 1 });
  try {
    const { voiceClips, users } = schema;
    const rows = await handle.db
      .select({ line: voiceClips.line, audio: voiceClips.audio, name: users.name, assistant: users.assistant })
      .from(voiceClips)
      .innerJoin(users, eq(users.id, voiceClips.userId))
      .where(and(eq(voiceClips.source, 'recorded'), isNotNull(voiceClips.line)))
      .orderBy(asc(voiceClips.userId), asc(voiceClips.line));
    if (rows.length === 0) {
      console.log('\nNothing to compare with yet. Record the lines under Settings, Your voice, and run this again.\n');
      return;
    }
    let services: Choice[] = transcribers({ ...env, STT_PROVIDER: 'auto' });
    if (services.length === 1) {
      console.log('\nOnly Deepgram can be tried. `pnpm hearing:setup` or an ASSEMBLYAI_API_KEY adds a better one.');
    }

    // The settings page says these recordings go to nobody. Only their owner can change that, each time.
    const ask = createInterface({ input: process.stdin, output: process.stdout });
    const names = services.filter((s) => !s.local).map((s) => s.label);
    const yes = await ask.question(`\nSend the ${rows.length} lines you recorded to ${names.join(' and ')}? (y/n) `);
    ask.close();
    if (!/^y/i.test(yes.trim())) services = services.filter((s) => s.local);
    if (services.length === 0) return;

    const vad = await SileroModel.load();
    const wrong = services.map(() => 0);
    const broken = services.map(() => '');
    await Promise.all(
      services.map(async ({ label, transcriber }, i) => {
        if (!transcriber.warmUp) return;
        console.log(`\nLoading ${label}…`);
        await transcriber.warmUp().catch((e) => {
          broken[i] = `${explain(e)}. Is the app still running? It takes the same memory`;
        });
      }),
    );
    let total = 0;
    for (const r of rows) {
      const nova = r.assistant?.name ?? 'Nova';
      const said = voiceLines(r.name, nova)[r.line as number] ?? '';
      total += words(said).length;
      const line = toInt16(to16k(toFloat(fromBytes(r.audio))));
      console.log(`\n  You read:        ${said}`);
      await Promise.all(
        services.map(async ({ label, transcriber }, i) => {
          if (broken[i]) return;
          try {
            const heard = await hear(vad, transcriber, line, [nova, r.name]);
            const n = mistakes(said, heard);
            wrong[i] = (wrong[i] as number) + n;
            console.log(`  ${`${label}:`.padEnd(16)} ${heard || '(nothing)'}   [${n} wrong]`);
          } catch (e) {
            broken[i] = explain(e);
          }
        }),
      );
    }
    console.log('');
    services.forEach(({ label, transcriber }, i) => {
      const right = Math.max(0, 100 * (1 - (wrong[i] as number) / total));
      console.log(
        `  ${label.padEnd(15)} ${broken[i] ? `failed: ${broken[i]}` : `${right.toFixed(1)}% of words right`}`,
      );
      transcriber.close?.();
    });
    console.log('\nA few lines are a small test. It counts against a service if you read something differently.\n');
  } finally {
    await handle.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
