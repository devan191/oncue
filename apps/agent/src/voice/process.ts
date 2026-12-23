import { constants, setPriority } from 'node:os';
import path from 'node:path';
import { to16k, toFloat, toInt16 } from './dsp.ts';
import { PocketModel, type PrimedVoice } from './pocket.ts';
import { SpeakerModel } from './speaker.ts';
import { type Answer, type Request, VOICE_MODEL } from './studio.ts';

// Started by VoiceStudio. One thing at a time, in the order it was asked for.
const folder = process.argv[2] as string;
const voices = new Map<string, PrimedVoice>();
const cancelled = new Map<number, AbortController>();
let pocket: Promise<PocketModel> | null = null;
let speaker: Promise<SpeakerModel> | null = null;
let chain: Promise<void> = Promise.resolve();

// People are waiting for the next word. Not every system allows this, and it works without.
try {
  setPriority(constants.priority.PRIORITY_ABOVE_NORMAL);
} catch {}

const answer = (a: Answer) => {
  if (process.connected) process.send?.(a);
};
const loadPocket = () => (pocket ??= PocketModel.load(path.join(folder, VOICE_MODEL)));
const loadSpeaker = () => (speaker ??= SpeakerModel.load(path.join(folder, 'speaker.onnx')));

async function run(r: Request): Promise<Float32Array | undefined> {
  if (r.do === 'listen') {
    voices.set(r.key, await (await loadPocket()).listen(toFloat(r.audio)));
  } else if (r.do === 'embed') {
    return (await loadSpeaker()).embed(to16k(toFloat(r.audio)));
  } else if (r.do === 'speak') {
    const signal = cancelled.get(r.id)?.signal;
    if (signal?.aborted) return;
    const voice = voices.get(r.key);
    if (!voice) throw new Error('This voice has not been learned');
    const model = await loadPocket();
    answer({ id: r.id, is: 'started' });
    for await (const sound of model.speak(voice, r.text, signal)) {
      if (signal?.aborted) return;
      answer({ id: r.id, is: 'audio', audio: toInt16(sound) });
    }
  }
  return;
}

process.on('message', (r: Request) => {
  if (r.do === 'cancel') return void cancelled.get(r.id)?.abort();
  if (r.do === 'speak') cancelled.set(r.id, new AbortController());
  chain = chain.then(async () => {
    if (r.do === 'forget') return void voices.delete(r.key);
    try {
      const value = await run(r);
      answer({ id: r.id, is: 'done', ...(value ? { value } : {}) });
    } catch (e) {
      answer({ id: r.id, is: 'failed', message: e instanceof Error ? e.message : String(e) });
    } finally {
      cancelled.delete(r.id);
    }
  });
});
process.on('disconnect', () => process.exit(0));
// Ctrl+C reaches every process in the terminal. The agent decides when this one ends.
process.on('SIGINT', () => {});
