import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { download } from '../scripts/download.mjs';
import type { Env } from '../src/env.ts';
import { hearingInstalled } from '../src/local/install.ts';
import { bestDevice, LocalServer, readDevices, unstick, whyItStopped } from '../src/local/server.ts';
import { pickModel, unzip } from '../src/local/setup.ts';
import { BackedUpTranscriber } from '../src/providers/backup-stt.ts';
import { describe as about, type Listener, LocalTranscriber, quietest } from '../src/providers/local-stt.ts';
import { transcribers } from '../src/providers/stt.ts';
import type { ProviderError, Transcriber, TranscriptEvent } from '../src/providers/types.ts';
import { noise, silence, sleep, until } from './helpers.ts';

const ZIP =
  'UEsDBBQAAAAIAIddl13XGR2yDQAAAKAAAAAJAAAAYmluL2EuZGxsy8lMKkosqlTIGaQ0AFBLAwQUAAAACACHXZddHyiqZwQAAAACAAAAEwAAAGJpbi9sbGFtYS1iZW5jaC5leGXLywcAUEsDBBQAAAAAAAAAIQCEd+2SBwAAAAcAAAAQAAAAbGxhbWEtc2VydmVyLmV4ZXByb2dyYW1QSwECFAMUAAAACACHXZdd1xkdsg0AAACgAAAACQAAAAAAAAAAAAAAgAEAAAAAYmluL2EuZGxsUEsBAhQDFAAAAAgAh12XXR8oqmcEAAAAAgAAABMAAAAAAAAAAAAAAIABNAAAAGJpbi9sbGFtYS1iZW5jaC5leGVQSwECFAMUAAAAAAAAACEAhHftkgcAAAAHAAAAEAAAAAAAAAAAAAAAgAFpAAAAbGxhbWEtc2VydmVyLmV4ZVBLBQYAAAAAAwADALYAAACeAAAAAAA=';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
});
const temporary = () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'hearing-'));
  cleanup.push(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
};

describe('a model that hears the whole turn again', () => {
  /** Answers only when told to, with whatever it is told. */
  function setup(patienceMs = 3000) {
    const asked: Array<{ ms: number; about: string; signal: AbortSignal; say: (text: string) => Promise<void> }> = [];
    const listener: Listener & { ready: boolean } = {
      ready: true,
      start: async () => {},
      close() {},
      ask: (audio, names, signal) =>
        new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason));
          asked.push({
            ms: audio.length / 16,
            about: names,
            signal,
            say: async (text) => {
              resolve(text);
              await sleep(0);
            },
          });
        }),
    };
    const events: TranscriptEvent[] = [];
    const errors: ProviderError[] = [];
    const transcriber = new LocalTranscriber(listener, patienceMs);
    const open = () =>
      transcriber.open({
        speakerId: 's',
        keyterms: ['Nova'],
        context: 'A call.',
        onTranscript: (e) => events.push(e),
        onError: (e) => errors.push(e as ProviderError),
      });
    return { asked, listener, events, errors, open };
  }

  it('listens while somebody talks, and again to all of it at every pause', async () => {
    const { asked, events, open } = setup();
    const s = open();
    s.speechStarted?.();
    s.write(silence(400));
    expect(asked).toHaveLength(0);
    s.write(silence(200));
    expect(asked[0]).toMatchObject({ ms: 600, about: 'A call. Names and terms: Nova.' });
    await asked[0]?.say('No, but');
    s.write(silence(600));
    // The person stops while it is still listening: that answer would miss the end.
    s.write(silence(100));
    s.finalize();
    expect(asked[1]?.signal.aborted).toBe(true);
    expect(asked[2]?.ms).toBe(1300);
    await asked[2]?.say('Nova, when is');
    s.speechStarted?.();
    s.write(silence(400));
    s.finalize();
    expect(asked[3]?.ms).toBe(1700);
    await asked[3]?.say('Nova, when is the demo?');
    s.endTurn?.();
    expect(events).toEqual([
      { text: 'No, but', final: false, flushed: false },
      { text: 'Nova, when is', final: false, flushed: true },
      { text: 'Nova, when is the demo?', final: false, flushed: true },
      { text: 'Nova, when is the demo?', final: true, flushed: false },
    ]);
    s.speechStarted?.();
    s.write(silence(600));
    expect(asked[4]?.ms).toBe(600);
  });

  it('gives a turn its own words when the next one has already begun', async () => {
    const { asked, events, open } = setup();
    const s = open();
    s.speechStarted?.();
    s.write(silence(1000));
    s.finalize();
    // Nobody waited for the answer.
    s.speechStarted?.();
    s.write(silence(600));
    s.endTurn?.();
    s.write(silence(300));
    expect(asked.at(-1)?.ms).toBe(1000);
    await asked.at(-1)?.say('First.');
    expect(events).toEqual([{ text: 'First.', final: true, flushed: false }]);
    expect(asked.at(-1)?.ms).toBe(900);
  });

  it('does not carry noise along into the next turn', async () => {
    const { asked, events, open } = setup();
    const s = open();
    s.speechStarted?.();
    s.write(silence(400));
    s.finalize();
    await asked[0]?.say('');
    expect(events).toEqual([{ text: '', final: true, flushed: true }]);
    s.speechStarted?.();
    s.write(silence(100));
    s.finalize();
    expect(events).toHaveLength(2);
    expect(asked).toHaveLength(1);
    s.speechStarted?.();
    s.write(silence(600));
    expect(asked[1]?.ms).toBe(600);
  });

  it('cuts somebody who never pauses at a quiet moment', async () => {
    const { asked, events, open } = setup();
    const s = open();
    s.speechStarted?.();
    s.write(noise(26_000, 0.5));
    await asked[0]?.say('a');
    s.write(silence(400));
    s.write(noise(1700, 0.5));
    expect(asked.at(-1)?.ms).toBeGreaterThan(26_000);
    expect(asked.at(-1)?.ms).toBeLessThan(26_400);
    await asked.at(-1)?.say('The first half');
    expect(events.at(-1)).toEqual({ text: 'The first half', final: true, flushed: false });
    expect(asked.at(-1)?.ms).toBeLessThan(2100);
    expect(quietest(noise(500))).toBeLessThanOrEqual(8000);
  });

  it('leaves the call to another transcriber while loading, and when it is too slow', async () => {
    const { asked, listener, errors, open } = setup(30);
    listener.ready = false;
    const opened: string[] = [];
    const second: Transcriber = {
      name: 'second',
      open: () => {
        opened.push('second');
        return { write() {}, finalize() {}, close() {} };
      },
    };
    const t = new BackedUpTranscriber(new LocalTranscriber(listener, 30), second, (e) => errors.push(e));
    const s = t.open({ speakerId: 's', keyterms: [], onTranscript() {}, onError() {} });
    s.speechStarted?.();
    s.finalize();
    expect(opened).toHaveLength(1);
    expect(errors).toHaveLength(0);
    listener.ready = true;
    s.speechStarted?.();
    s.write(silence(400));
    s.finalize();
    expect(asked).toHaveLength(1);
    await until(() => opened.length === 2, 'the other one to take over');
    expect(errors[0]?.message).toContain('too slow');
    // Used alone, it says so.
    listener.ready = false;
    open();
    await sleep(0);
    expect(errors[1]?.status).toBe(503);
  });

  it('says what the call is about before the names', () => {
    expect(about({ keyterms: ['Nova', 'Zerodha'], context: 'A call.' })).toBe(
      'A call. Names and terms: Nova, Zerodha.',
    );
    expect(about({ keyterms: [] })).toBe('');
  });
});

describe('the program that runs it', () => {
  it('finds the real graphics card of a laptop', () => {
    const devices = readDevices(
      'Available devices:\n  Vulkan0: Intel(R) UHD Graphics (16200 MiB, 15000 MiB free)\n' +
        '  Vulkan1: NVIDIA GeForce RTX 3070 Ti Laptop GPU (8018 MiB, 7400 MiB free)\r\n',
    );
    expect(devices).toHaveLength(2);
    expect(bestDevice(devices)).toEqual({
      id: 'Vulkan1',
      name: 'NVIDIA GeForce RTX 3070 Ti Laptop GPU',
      megabytes: 8018,
    });
    expect(bestDevice(readDevices('Available devices:\n  (none)\n'))).toBeNull();
    expect(pickModel(bestDevice(devices))?.name).toBe('Qwen3-ASR 1.7B');
    expect(pickModel(bestDevice(devices), true)?.name).toBe('Qwen3-ASR 0.6B');
    expect(pickModel({ id: 'a', name: 'NVIDIA GTX 1650', megabytes: 4000 })?.name).toBe('Qwen3-ASR 0.6B');
    expect(pickModel(null)).toBeNull();
  });

  it('explains why it stopped', () => {
    expect(whyItStopped(0xc0000135, '')).toContain('Visual C++');
    expect(whyItStopped(1, 'ggml_vulkan: vk::Device::allocateMemory: ErrorOutOfDeviceMemory')).toContain('Close games');
    expect(whyItStopped(3, 'one\nthe reason\n')).toBe('it stopped with code 3: the reason');
  });

  it('gets a stuck model out of its loop', () => {
    expect(unstick(`${'Okay. '.repeat(20)}So`)).toBe('Okay. So');
    expect(unstick('No, no, no, that is very very good.')).toBe('No, no, no, that is very very good.');
    expect(unstick('and then we and then we '.repeat(6).trim())).toBe('and then we');
    for (const fine of ['Call 1000000 or 9999999999', '1 1 1 1 1 1 1 1 1 1', 'Hahahahahahahahahahaha']) {
      expect(unstick(fine)).toBe(fine);
    }
  });

  // The stand-in is a script, which Windows cannot start like a program.
  it.skipIf(process.platform === 'win32')(
    'starts, answers only the agent, comes back after a crash and ends with it',
    async () => {
      const folder = temporary();
      const program = path.join(folder, 'llama-server');
      writeFileSync(
        program,
        `#!${process.execPath}
const http = require('node:http');
if (process.argv.includes('--list-devices')) return console.log('Available devices:\\n  Vulkan0: NVIDIA Test (8000 MiB, 7000 MiB free)');
const arg = (n) => process.argv[process.argv.indexOf(n) + 1];
http.createServer((req, res) => {
  if (req.url === '/health') return res.end('{}');
  if (req.headers.authorization !== 'Bearer ' + process.env.LLAMA_API_KEY) { res.statusCode = 401; return res.end('no'); }
  let body = '';
  req.on('data', (d) => (body += d)).on('end', () => {
    const { messages } = JSON.parse(body);
    if (messages[0].content === 'crash') process.exit(9);
    const bytes = Buffer.from(messages[1].content[0].input_audio.data, 'base64').length;
    const content = [arg('--device'), messages[0].content, bytes, messages[2]?.content].join('|');
    res.end(JSON.stringify({ choices: [{ message: { content: content + ' ' } }] }));
  });
}).listen(Number(arg('--port')), '127.0.0.1');
require('node:fs').writeFileSync(${JSON.stringify(path.join(folder, 'pid'))}, String(process.pid));
`,
      );
      chmodSync(program, 0o755);
      const problems: Error[] = [];
      let back = 0;
      const server = new LocalServer(
        { name: 'Test', program, model: 'm', ears: 'e' },
        { onProblem: (e) => problems.push(e), onReady: () => back++, language: 'English' },
      );
      cleanup.push(() => server.close());
      expect(server.ready).toBe(false);
      await server.start();
      expect(server.ready).toBe(true);
      const signal = AbortSignal.timeout(5000);
      expect(await server.ask(silence(1000), 'Names', signal)).toBe('Vulkan0|Names|32044|language English<asr_text>');
      const { url } = server as unknown as { url: string };
      expect((await fetch(`${url}/v1/chat/completions`, { method: 'POST' })).status).toBe(401);

      await expect(server.ask(silence(100), 'crash', signal)).rejects.toMatchObject({ status: 503 });
      await until(() => problems.length === 1, 'the crash to be noticed');
      expect(server.ready).toBe(false);
      expect(problems[0]?.message).toContain('code 9');
      await until(() => back === 1, 'it to come back');
      expect(await server.ask(silence(100), '', signal)).toContain('Vulkan0');

      const pid = Number(readFileSync(path.join(folder, 'pid'), 'utf8'));
      server.close();
      await until(() => {
        try {
          process.kill(pid, 0);
          return false;
        } catch {
          return true;
        }
      }, 'the program to end');
      expect(problems).toHaveLength(1);
    },
    20_000,
  );
});

describe('setting it up', () => {
  it('is used first once it is installed, with the services in reserve', () => {
    const folder = temporary();
    const env = { STT_PROVIDER: 'auto', DEEPGRAM_API_KEY: 'd', ASSEMBLYAI_API_KEY: 'a' } as Env;
    const labels = (e: Env) => transcribers(e, {}, folder).map((t) => t.label);
    expect(labels(env)).toEqual(['AssemblyAI', 'Deepgram']);
    expect(() => labels({ ...env, STT_PROVIDER: 'local' })).toThrow('hearing:setup');
    const note = { name: 'Qwen', program: 'p', model: 'm', ears: 'e' };
    writeFileSync(path.join(folder, 'ready.json'), JSON.stringify(note));
    expect(hearingInstalled(folder)).toBeNull();
    for (const f of ['p', 'm', 'e']) writeFileSync(path.join(folder, f), '');
    expect(labels(env)).toEqual(['Qwen', 'AssemblyAI', 'Deepgram']);
    expect(labels({ ...env, STT_PROVIDER: 'local', ASSEMBLYAI_API_KEY: '' })).toEqual(['Qwen', 'Deepgram']);
    expect(labels({ ...env, STT_PROVIDER: 'assemblyai' })).toEqual(['AssemblyAI', 'Deepgram']);
    expect(labels({ ...env, STT_PROVIDER: 'deepgram' })).toEqual(['Deepgram']);
  });

  it('unpacks only what it needs', () => {
    const files = unzip(Buffer.from(ZIP, 'base64'), (n) => /\.dll$|server\.exe$/.test(n));
    expect([...files.keys()]).toEqual(['a.dll', 'llama-server.exe']);
    expect(files.get('a.dll')?.toString()).toBe('library '.repeat(20));
    expect(files.get('llama-server.exe')?.toString()).toBe('program');
  });

  it('continues a download after every lost connection, and refuses the wrong file', async () => {
    const folder = temporary();
    const body = Buffer.from('0123456789'.repeat(100));
    const ranges: Array<string | undefined> = [];
    const server = createServer((req, res) => {
      ranges.push(req.headers.range);
      const from = Number(/\d+/.exec(req.headers.range ?? '')?.[0] ?? 0);
      res.writeHead(from ? 206 : 200, { 'content-length': body.length - from });
      // Never more than 300 bytes at a time.
      if (body.length - from <= 300) return void res.end(body.subarray(from));
      res.write(body.subarray(from, from + 300), () => setTimeout(() => res.destroy(), 20));
    }).listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    cleanup.push(() => server.close());
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const sha256 = createHash('sha256').update(body).digest('hex');
    // Fewer attempts than it takes: those that get further do not count.
    const options = { attempts: 2, pauseMs: 1 };
    await download({ what: 'it', url, to: 'file', sha256 }, folder, options);
    expect(readFileSync(path.join(folder, 'file'))).toEqual(body);
    expect(ranges).toEqual([undefined, 'bytes=300-', 'bytes=600-', 'bytes=900-']);

    await expect(download({ what: 'it', url, to: 'other', sha256: 'x' }, folder, options)).rejects.toThrow(
      'not the one that was expected',
    );
    expect(existsSync(path.join(folder, 'other'))).toBe(false);
  });
});
