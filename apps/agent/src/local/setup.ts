/**
 * Installs an open speech recognition model that runs on this computer's graphics card: pnpm hearing:setup
 * Stopping and starting again carries on where it stopped. Nothing is used in a call until the model has
 * understood a recording, fast enough, right here.
 */
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { inflateRawSync } from 'node:zlib';
import { words } from '@interject/engine';
import { type Download, download } from '../../scripts/download.mjs';
import { concat, INPUT_RATE, PcmDecoder } from '../audio/pcm.ts';
import { hearingFolder, hearingInstalled, noteFile } from './install.ts';
import { bestDevice, type Device, LocalServer, listDevices } from './server.ts';

const BUILD = 'b13000';
const RELEASE = `https://github.com/ggml-org/llama.cpp/releases/download/${BUILD}/llama-${BUILD}-bin`;
/** Vulkan comes with every graphics driver, and is a tenth of the download of NVIDIA's own libraries. */
const PROGRAMS: Record<string, { file: string; sha256: string }> = {
  'win32-x64': {
    file: 'win-vulkan-x64.zip',
    sha256: '4e78b39b8816fff9458b1ace49026b6a282512b73c6d813f4a2e7a95c0aba32b',
  },
  'linux-x64': {
    file: 'ubuntu-vulkan-x64.tar.gz',
    sha256: 'b10e56895982fbfcfb2c48863715b3d23a85a73235a52a8fead4925eda69915c',
  },
  'darwin-arm64': {
    file: 'macos-arm64.tar.gz',
    sha256: '45beee869ac4b17626406e58dfc8bc94935aabe34551b235fd1fbf3f67e6fca2',
  },
};

interface Model {
  name: string;
  size: string;
  /** Megabytes on disk, with the ears. */
  disk: number;
  /** Megabytes of graphics memory the card should have. */
  memory: number;
  from: string;
  model: { file: string; sha256: string };
  ears: { file: string; sha256: string };
}
const LARGE: Model = {
  name: 'Qwen3-ASR 1.7B',
  size: '2.5 GB',
  disk: 2550,
  memory: 5900,
  // The exact version, so that the checksums stay true.
  from: 'ggml-org/Qwen3-ASR-1.7B-GGUF/resolve/3b2c29585c2180452ccb14d3b6b58127f352400d',
  model: {
    file: 'Qwen3-ASR-1.7B-Q8_0.gguf',
    sha256: 'cd5f5ce9d7c9c03ff47d54d7f2726e63a39e61e3001640c5d08b6e4d3aed1e6d',
  },
  ears: {
    file: 'mmproj-Qwen3-ASR-1.7B-Q8_0.gguf',
    sha256: '24eaf9a96fa94fe36ed0c1de68d44cccdb3f2229ee614e5b1b5bab951bc37883',
  },
};
const SMALL: Model = {
  name: 'Qwen3-ASR 0.6B',
  size: '1 GB',
  disk: 1050,
  memory: 2900,
  from: 'ggml-org/Qwen3-ASR-0.6B-GGUF/resolve/928ab958557df9aa2ef1c93e0e83c7ad0933fae2',
  model: {
    file: 'Qwen3-ASR-0.6B-Q8_0.gguf',
    sha256: 'bca259818b50ca7c4c05e9bdb35a5dc04fa039653a6d6f3f0f331f96f6aa1971',
  },
  ears: {
    file: 'mmproj-Qwen3-ASR-0.6B-Q8_0.gguf',
    sha256: '41a342b5e4c514e968cb756de6cd1b7be39eff43c44c57a2ef5fc6522e36603d',
  },
};

/** Which model the card has room for, next to the browser that shows the call. */
export function pickModel(device: Device | null, small = false): Model | null {
  if (!device) return null;
  if (device.megabytes >= LARGE.memory && !small) return LARGE;
  return device.megabytes >= SMALL.memory ? SMALL : null;
}

/** The files of a .zip that `wanted` names, without their folders. The tar on Windows may be one that cannot do this. */
export function unzip(archive: Buffer, wanted: (name: string) => boolean): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  const end = archive.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (end < 0) throw new Error('not a zip file');
  let at = archive.readUInt32LE(end + 16);
  for (let n = archive.readUInt16LE(end + 10); n > 0; n--) {
    const method = archive.readUInt16LE(at + 10);
    const packed = archive.readUInt32LE(at + 20);
    const nameLength = archive.readUInt16LE(at + 28);
    const skip = archive.readUInt16LE(at + 30) + archive.readUInt16LE(at + 32);
    const local = archive.readUInt32LE(at + 42);
    const name = path.posix.basename(archive.toString('utf8', at + 46, at + 46 + nameLength));
    at += 46 + nameLength + skip;
    if (!name || !wanted(name)) continue;
    const start = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28);
    const body = archive.subarray(start, start + packed);
    if (method !== 0 && method !== 8) throw new Error(`cannot unpack ${name}`);
    files.set(name, method === 8 ? inflateRawSync(body) : Buffer.from(body));
  }
  return files;
}

async function installProgram(folder: string): Promise<string> {
  const { file, sha256 } = PROGRAMS[`${process.platform}-${process.arch}`] ?? {};
  if (!file || !sha256) {
    throw new Error('there is no ready-made program for this kind of computer. AssemblyAI is the best choice here');
  }
  const home = `llama-${BUILD}`;
  const program = path.join(home, process.platform === 'win32' ? 'llama-server.exe' : 'llama-server');
  if (existsSync(path.join(folder, program))) {
    console.log('  Have the program already');
    return program;
  }
  await download({ what: 'the program', url: `${RELEASE}-${file}`, to: file, sha256 }, folder);
  const archive = path.join(folder, file);
  // Moved into place only when complete, so stopping halfway leaves nothing broken behind.
  const fresh = path.join(folder, `${home}.new`);
  rmSync(fresh, { recursive: true, force: true });
  mkdirSync(fresh);
  if (file.endsWith('.zip')) {
    const needed = (name: string) => /\.dll$|^llama-server\.exe$|^LICENSE/i.test(name);
    for (const [name, body] of unzip(readFileSync(archive), needed)) writeFileSync(path.join(fresh, name), body);
  } else {
    await promisify(execFile)('tar', ['-xzf', archive, '-C', fresh, '--strip-components=1']);
    chmodSync(path.join(fresh, path.basename(program)), 0o755);
  }
  rmSync(path.join(folder, home), { recursive: true, force: true });
  renameSync(fresh, path.join(folder, home));
  rmSync(archive);
  return program;
}

const recording = (name: string) => {
  const file = readFileSync(fileURLToPath(new URL(`../../test/fixtures/${name}.wav`, import.meta.url)));
  return new PcmDecoder().decode(file.subarray(44));
};

/** Longer than this for ten seconds of speech, and words would lag behind the conversation. */
const QUICK_MS = 1200;

export async function check(server: LocalServer): Promise<{ text: string; ms: number }> {
  await server.start();
  const question = recording('ask-nova');
  const signal = AbortSignal.timeout(120_000);
  const text = await server.ask(question, 'A work video call with an AI assistant named Nova.', signal);
  const said = concat([question, recording('small-talk'), recording('interrupt'), recording('small-talk')]);
  const ten = concat([said, said, said]).slice(0, 10 * INPUT_RATE);
  const times: number[] = [];
  for (let i = 0; i < 3; i++) {
    const started = performance.now();
    await server.ask(ten, '', signal);
    times.push(performance.now() - started);
  }
  return { text, ms: times.sort((a, b) => a - b)[1] as number };
}

async function main() {
  const folder = hearingFolder();
  const mirror = (process.env.HF_ENDPOINT ?? 'https://huggingface.co').replace(/\/$/, '');
  mkdirSync(folder, { recursive: true });
  console.log('\nSetting up speech recognition on this computer.\n');

  const program = await installProgram(folder);
  const devices = await listDevices(path.join(folder, program));
  const device = bestDevice(devices);
  if (device) console.log(`  Graphics card: ${device.name}, ${(device.megabytes / 1024).toFixed(0)} GB`);
  const model = pickModel(device, process.argv.includes('--small'));
  if (!model) {
    throw new Error(
      device
        ? 'this graphics card has too little memory for it. AssemblyAI is the best choice here'
        : 'no graphics card was found. If there is one, update its driver and try again',
    );
  }
  const file = (part: 'model' | 'ears', what: string): Download => ({
    what,
    url: `${mirror}/${model.from}/${model[part].file}`,
    to: model[part].file,
    sha256: model[part].sha256,
  });
  const files = [file('ears', 'the model, part 1 of 2'), file('model', 'the model, part 2 of 2')];
  if (!files.every((f) => existsSync(path.join(folder, f.to)))) {
    const { bavail, bsize } = statfsSync(folder);
    const free = (bavail * bsize) / 1e6;
    if (free < model.disk + 500) throw new Error(`it needs ${model.size} and only ${free.toFixed(0)} MB are free`);
    console.log(`  Model: ${model.name}, ${model.size}`);
  }
  for (const f of files) await download(f, folder);

  console.log('  Testing it. The first start can take a minute…');
  rmSync(noteFile(folder), { force: true });
  const note = { name: model.name, program, model: model.model.file, ears: model.ears.file };
  const server = new LocalServer({
    name: model.name,
    program: path.join(folder, program),
    model: path.join(folder, note.model),
    ears: path.join(folder, note.ears),
  });
  let result: Awaited<ReturnType<typeof check>>;
  try {
    result = await check(server);
  } finally {
    server.close();
  }
  console.log(`\n  The recording says:  Nova, when is the demo?\n  It understood:       ${result.text}`);
  console.log(`  Ten seconds of speech take it ${(result.ms / 1000).toFixed(2)} seconds.`);
  const understood = new Set(words(result.text));
  if (!['when', 'demo'].every((w) => understood.has(w))) {
    throw new Error(
      'it did not understand the recording, so it will not be used. Updating the graphics driver may help',
    );
  }
  if (result.ms > QUICK_MS) {
    const hint = model === LARGE ? ' Try the smaller one: npx pnpm hearing:setup --small' : '';
    throw new Error(`that is too slow for a conversation, so it will not be used.${hint}`);
  }
  writeFileSync(noteFile(folder), JSON.stringify(note, null, 2));
  if (!hearingInstalled(folder)) throw new Error('the files are not where they should be');
  console.log(
    '\nDone. Nova uses it from the next start of the app (Ctrl+C, then: npx pnpm dev).\n' +
      'To compare it on your own voice: npx pnpm hearing\n\n' +
      'Model: Qwen3-ASR by Alibaba, Apache 2.0, converted by the llama.cpp project.\n' +
      'Program: llama.cpp, MIT.\n',
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main();
  } catch (e) {
    const { cause, message } = e as Error & { cause?: { code?: string } };
    console.error(`\nThat did not work: ${cause?.code ?? message}\nRunning it again carries on from here.\n`);
    process.exit(1);
  }
}
