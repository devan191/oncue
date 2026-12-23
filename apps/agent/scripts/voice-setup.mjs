// Downloads the models that let Nova speak in somebody's own voice: pnpm voice:setup
// About 130 MB, once. Stopping and starting again carries on where it stopped.
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import unbzip2 from 'unbzip2-stream';
import { download } from './download.mjs';

const RELEASES = 'https://github.com/k2-fsa/sherpa-onnx/releases/download';
const VOICE = 'sherpa-onnx-pocket-tts-int8-2026-01-26';
const FILES = [
  {
    what: 'the speaker model',
    url: `${RELEASES}/speaker-recongition-models/3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx`,
    to: 'speaker.onnx',
    sha256: '98daf9bcf1c8abf3db374fec4c27a5eda7c58705bb3f180d057b085a72a88bb5',
  },
  {
    what: 'the voice model',
    url: `${RELEASES}/tts-models/${VOICE}.tar.bz2`,
    to: `${VOICE}.tar.bz2`,
    sha256: 'f4da7c7bd465f7b91e89191487fe90504396a51d6f0bcf94d0787633e2657293',
  },
];
const folder = process.env.VOICE_MODEL_PATH ?? fileURLToPath(new URL('../models/voice', import.meta.url));
const at = (name) => path.join(folder, name);
/** Reads a .tar.bz2 without help from the system: the tar that comes with Windows may not know bz2. */
async function unpack(archive, into) {
  let buffer = Buffer.alloc(0);
  let entry = null;
  const close = (stream) => new Promise((resolve, reject) => stream.end((e) => (e ? reject(e) : resolve())));
  for await (const chunk of new Readable().wrap(createReadStream(archive).pipe(unbzip2()))) {
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
    for (;;) {
      if (entry) {
        const n = Math.min(entry.left, buffer.length);
        const body = buffer.subarray(0, Math.min(n, entry.size));
        if (body.length && entry.out && !entry.out.write(body)) await new Promise((r) => entry.out.once('drain', r));
        entry.size -= body.length;
        entry.left -= n;
        buffer = buffer.subarray(n);
        if (entry.left > 0) break;
        if (entry.out) await close(entry.out);
        entry = null;
      }
      if (buffer.length < 512) break;
      const head = buffer.subarray(0, 512);
      buffer = buffer.subarray(512);
      const name = path.posix.basename(head.toString('utf8', 0, 100).split('\0')[0]);
      if (!name) continue;
      const size = Number.parseInt(head.toString('latin1', 124, 136), 8) || 0;
      const file = String.fromCharCode(head[156]) === '0' && /\.(onnx|json|md)$|^LICENSE/i.test(name);
      entry = {
        size,
        left: Math.ceil(size / 512) * 512,
        out: file ? createWriteStream(path.join(into, name)) : null,
      };
    }
  }
}

try {
  console.log('\nSetting up voices for Nova.\n');
  mkdirSync(folder, { recursive: true });
  const [speaker, voice] = FILES;
  await download(speaker, folder);
  if (existsSync(at(VOICE))) console.log('  Have the voice model already');
  else {
    await download(voice, folder);
    console.log('  Unpacking. This takes a minute…');
    // Moved into place only when complete, so stopping halfway leaves nothing broken behind.
    const fresh = at(`${VOICE}.new`);
    rmSync(fresh, { recursive: true, force: true });
    mkdirSync(fresh);
    await unpack(at(voice.to), fresh);
    renameSync(fresh, at(VOICE));
    rmSync(at(voice.to));
  }
  console.log(
    '\nDone. Restart the app (Ctrl+C, then: npx pnpm dev), and open Settings, Your voice.\n\n' +
      'Voice model: Pocket TTS by Kyutai, CC BY 4.0, exported by the sherpa-onnx project.\n' +
      'Speaker model: CAM++ by 3D-Speaker, Apache 2.0.\n',
  );
} catch (e) {
  console.error(`\nThat did not work: ${e.cause?.code ?? e.message}\nRun it again to carry on from here.\n`);
  process.exit(1);
}
