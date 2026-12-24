import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { AssemblyAiTranscriber } from '../src/providers/assemblyai-stt.ts';
import { BackedUpTranscriber } from '../src/providers/backup-stt.ts';
import { DeepgramTranscriber } from '../src/providers/deepgram-stt.ts';
import { DeepgramVoice } from '../src/providers/deepgram-tts.ts';
import { OpenAiCompatibleModel, retryAfterMs } from '../src/providers/openai-llm.ts';
import { TavilySearch } from '../src/providers/tavily-search.ts';
import {
  collect,
  ProviderError,
  type ToolCall,
  type Transcriber,
  type TranscriptEvent,
} from '../src/providers/types.ts';
import { WhisperTranscriber } from '../src/providers/whisper-stt.ts';
import { FishVoices, pack } from '../src/voice/fish.ts';
import { humming, silence, sleep, until } from './helpers.ts';

/** Stand-ins for the real services that speak the same protocols, as documented by each provider. */
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
});

const readBody = async (req: IncomingMessage) => {
  const parts: Buffer[] = [];
  for await (const p of req) parts.push(p as Buffer);
  return Buffer.concat(parts).toString('latin1');
};
async function http(handler: (req: IncomingMessage, res: ServerResponse, body: string) => unknown) {
  const server: Server = createServer(async (req, res) => handler(req, res, await readBody(req)));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanup.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('Deepgram transcription', () => {
  async function fakeDeepgram(status?: number) {
    const server = createServer();
    const wss = new WebSocketServer({ noServer: true });
    const state = { urls: [] as URL[], auth: '', audioBytes: 0, control: [] as string[], drop: () => {} };
    server.on('upgrade', (req, socket, head) => {
      if (status) return void socket.end(`HTTP/1.1 ${status} No\r\ncontent-length: 0\r\n\r\n`);
      wss.handleUpgrade(req, socket, head, (ws) => {
        state.urls.push(new URL(req.url ?? '/', 'ws://x'));
        state.auth = req.headers.authorization ?? '';
        state.drop = () => ws.terminate();
        const results = (transcript: string, is_final: boolean, from_finalize = false) =>
          ws.send(
            JSON.stringify({
              type: 'Results',
              is_final,
              speech_final: is_final,
              from_finalize,
              channel: { alternatives: [{ transcript }] },
            }),
          );
        ws.on('message', (data, binary) => {
          if (binary) {
            state.audioBytes += (data as Buffer).length;
            results('nova when', false);
            return;
          }
          const { type } = JSON.parse(data.toString());
          state.control.push(type);
          if (type === 'Finalize') results('Nova, when is the demo?', true, true);
        });
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    cleanup.push(() => {
      for (const c of wss.clients) c.terminate();
      server.close();
    });
    return { state, url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/v1/listen` };
  }
  function open(url: string, extra = {}) {
    const events: TranscriptEvent[] = [];
    const errors: Error[] = [];
    const stream = new DeepgramTranscriber({ apiKey: 'k', model: 'nova-3', language: 'multi', url, ...extra }).open({
      speakerId: 's',
      keyterms: ['Nova', 'Priya'],
      onTranscript: (e) => events.push(e),
      onError: (e) => errors.push(e),
    });
    cleanup.push(() => stream.close());
    return { stream, events, errors };
  }

  it('sends audio, asks for a result at the end of speech and reports it', async () => {
    const { url, state } = await fakeDeepgram();
    const { stream, events } = open(url);
    stream.write(silence(100));
    stream.finalize();
    await until(() => events.some((e) => e.flushed), 'the final');
    expect(events.at(-1)).toEqual({ text: 'Nova, when is the demo?', final: true, flushed: true });
    expect(state.audioBytes).toBe(3200);
    expect(state.auth).toBe('Token k');
    expect(state.urls[0]?.searchParams.getAll('keyterm')).toEqual(['Nova', 'Priya']);
    expect(state.urls[0]?.searchParams.get('sample_rate')).toBe('16000');
  });
  it('keeps a silent connection alive', async () => {
    const { url, state } = await fakeDeepgram();
    open(url, { keepAliveMs: 30 });
    await until(() => state.control.filter((c) => c === 'KeepAlive').length >= 2, 'keep-alives');
  });
  it('reconnects after a drop without losing what was said meanwhile', async () => {
    const { url, state } = await fakeDeepgram();
    const { stream, events, errors } = open(url);
    await until(() => state.urls.length === 1, 'the first connection');
    state.drop();
    await sleep(30);
    stream.write(silence(200));
    stream.finalize();
    await until(() => events.some((e) => e.flushed), 'the final after reconnecting');
    expect(state.urls).toHaveLength(2);
    expect(state.audioBytes).toBe(6400);
    expect(errors).toEqual([]);
  });
  it('does not retry a rejected key', async () => {
    const { url } = await fakeDeepgram(401);
    const { errors } = open(url);
    await until(() => errors.length > 0, 'the error');
    expect(errors[0]).toMatchObject({ status: 401 });
  });
});

/** Behaves as https://www.assemblyai.com/docs/streaming describes: every message has the whole turn again. */
async function fakeAssemblyAi(refuse?: { status?: number; error?: string }) {
  const server = createServer();
  const wss = new WebSocketServer({ noServer: true });
  const state = {
    urls: [] as URL[],
    auth: '',
    chunks: [] as number[],
    control: [] as Array<{ type: string; [k: string]: unknown }>,
    turn: (_text: string, _end?: boolean) => {},
    drop: () => {},
    /** What a forced end of the turn answers with. */
    best: '',
  };
  server.on('upgrade', (req, socket, head) => {
    if (refuse?.status) return void socket.end(`HTTP/1.1 ${refuse.status} No\r\ncontent-length: 0\r\n\r\n`);
    wss.handleUpgrade(req, socket, head, (ws) => {
      state.urls.push(new URL(req.url ?? '/', 'ws://x'));
      state.auth = req.headers.authorization ?? '';
      if (refuse?.error) {
        ws.send(JSON.stringify({ type: 'Error', error: refuse.error }));
        ws.close(1008, 'See Error message for details');
        return;
      }
      ws.send(JSON.stringify({ type: 'Begin', id: 'x' }));
      state.turn = (transcript, end_of_turn = false) =>
        ws.send(JSON.stringify({ type: 'Turn', transcript, end_of_turn }));
      state.drop = () => ws.terminate();
      ws.on('message', (data, binary) => {
        if (binary) return void state.chunks.push((data as Buffer).length / 32);
        const m = JSON.parse(data.toString());
        state.control.push(m);
        if (m.type === 'ForceEndpoint') state.turn(state.best, true);
      });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanup.push(() => {
    for (const c of wss.clients) c.terminate();
    server.close();
  });
  return { state, url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/v3/ws` };
}

describe('AssemblyAI transcription', () => {
  function open(url: string, extra = {}) {
    const events: TranscriptEvent[] = [];
    const errors: Error[] = [];
    const stream = new AssemblyAiTranscriber({ apiKey: 'k', model: 'm', url, ...extra }).open({
      speakerId: 's',
      keyterms: ['Nova', 'x'.repeat(51)],
      context: 'A work video call.',
      onTranscript: (e) => events.push(e),
      onError: (e) => errors.push(e),
    });
    cleanup.push(() => stream.close());
    return { stream, events, errors };
  }
  /** A microphone delivers 20 ms at a time, whether anybody talks or not. */
  const feed = (stream: { write(s: Int16Array): void }, ms: number) => {
    for (let i = 0; i < ms / 20; i++) stream.write(silence(20));
  };

  it('connects with the first sound and says what to expect', async () => {
    const { url, state } = await fakeAssemblyAi();
    const { stream } = open(url);
    await sleep(40);
    expect(state.urls).toHaveLength(0);
    feed(stream, 200);
    await until(() => state.chunks.length > 0, 'the audio');
    const q = state.urls[0]?.searchParams;
    expect(state.auth).toBe('k');
    expect(q?.get('speech_model')).toBe('m');
    expect(JSON.parse(q?.get('keyterms_prompt') ?? '')).toEqual(['Nova']);
    expect(q?.get('prompt')).toBe('A work video call.');
    expect(q?.has('language_codes')).toBe(false);
    stream.expect?.({ keyterms: ['Priya'] });
    await until(() => state.control.length > 0, 'the update');
    expect(state.control[0]).toEqual({ type: 'UpdateConfiguration', keyterms_prompt: ['Priya'] });
  });
  it('sends everything said while connecting, in pieces the service accepts', async () => {
    const { url, state } = await fakeAssemblyAi();
    const { stream } = open(url);
    feed(stream, 2500);
    await until(() => state.chunks.reduce((a, b) => a + b, 0) >= 2500, 'all of it');
    expect(Math.max(...state.chunks)).toBeLessThanOrEqual(1000);
    expect(Math.min(...state.chunks)).toBeGreaterThanOrEqual(20);
  });
  it('answers a pause with what is known, without ending the sentence', async () => {
    const { url, state } = await fakeAssemblyAi();
    const { stream, events } = open(url);
    feed(stream, 100);
    await until(() => state.chunks.length > 0, 'the connection');
    stream.speechStarted?.();
    state.turn('I met carry');
    await until(() => events.length === 1, 'the first guess');
    await sleep(80);
    stream.finalize();
    state.turn('I met Carrie yesterday.');
    await until(() => events.length === 2, 'the correction');
    expect(events).toEqual([
      { text: 'I met carry', final: false, flushed: false },
      { text: 'I met Carrie yesterday.', final: false, flushed: true },
    ]);
    expect(state.control).toEqual([]);
  });
  it('does not wait again if the answer to the pause is already here', async () => {
    const { url, state } = await fakeAssemblyAi();
    const { stream, events } = open(url);
    feed(stream, 100);
    await until(() => state.chunks.length > 0, 'the connection');
    stream.speechStarted?.();
    state.turn('Hello there.');
    await until(() => events.length === 1, 'the answer');
    stream.finalize();
    expect(events.at(-1)).toEqual({ text: 'Hello there.', final: false, flushed: true });
  });
  it('hangs up properly when nobody talks, and comes back with the next word', async () => {
    const { url, state } = await fakeAssemblyAi();
    const { stream } = open(url, { idleMs: 60 });
    feed(stream, 100);
    await until(() => state.chunks.length > 0, 'the connection');
    await sleep(80);
    feed(stream, 100);
    await until(() => state.control.some((c) => c.type === 'Terminate'), 'the goodbye');
    feed(stream, 3000);
    await sleep(40);
    expect(state.urls).toHaveLength(1);
    state.chunks.length = 0;
    stream.speechStarted?.();
    feed(stream, 40);
    await until(() => state.urls.length === 2 && state.chunks.length > 0, 'the new connection');
    // The moment before the word was noticed, but not the silence before that.
    expect(state.chunks.reduce((a, b) => a + b, 0)).toBeGreaterThan(400);
    expect(state.chunks.reduce((a, b) => a + b, 0)).toBeLessThan(800);
  });
  it('keeps what it heard when the connection drops, and connects again', async () => {
    const { url, state } = await fakeAssemblyAi();
    const { stream, events, errors } = open(url);
    feed(stream, 100);
    await until(() => state.chunks.length > 0, 'the connection');
    state.turn('The budget is');
    await until(() => events.length === 1, 'the text');
    state.drop();
    await until(() => events.length === 2, 'it to be kept');
    expect(events[1]).toMatchObject({ text: 'The budget is', final: true });
    await sleep(270);
    feed(stream, 100);
    await until(() => state.urls.length === 2, 'the second connection');
    expect(errors).toEqual([]);
  });
  it.each([
    [{ status: 401 }, 401],
    [{ error: 'Unauthorized Connection: Too many concurrent sessions' }, 429],
    [{ error: 'Not authorized' }, 401],
    [{ error: 'Insufficient account balance' }, 402],
    [{ error: 'Invalid speech_model' }, undefined],
  ])('gives up at once when asking again cannot help: %j', async (refuse, status) => {
    const { url, state } = await fakeAssemblyAi(refuse);
    const { stream, errors } = open(url);
    feed(stream, 100);
    await until(() => errors.length > 0, 'the error');
    expect((errors[0] as { status?: number }).status).toBe(status);
    await sleep(40);
    feed(stream, 100);
    expect(state.urls.length).toBeLessThanOrEqual(1);
  });
});

describe('a transcriber in reserve', () => {
  function fakes() {
    const made: Array<{ which: string; heard: number; open: Parameters<Transcriber['open']>[0]; closed: boolean }> = [];
    const make = (which: string, continuous: boolean): Transcriber => ({
      name: which,
      open(o) {
        const me = { which, heard: 0, open: o, closed: false };
        made.push(me);
        return {
          continuous,
          write: (s) => {
            me.heard += s.length / 16;
          },
          finalize() {},
          close() {
            me.closed = true;
          },
        };
      },
    });
    const switched: Error[] = [];
    const t = new BackedUpTranscriber(make('first', true), make('second', false), (e) => switched.push(e));
    const open = () => t.open({ speakerId: 's', keyterms: [], onTranscript() {}, onError() {} });
    return { made, switched, open };
  }

  it('plays the sentence to the second one when the first fails in the middle of it', () => {
    const { made, switched, open } = fakes();
    const stream = open();
    expect(stream.continuous).toBe(true);
    for (let i = 0; i < 200; i++) stream.write(silence(20));
    stream.speechStarted?.();
    for (let i = 0; i < 50; i++) stream.write(silence(20));
    made[0]?.open.onError(new ProviderError('first', 'too many', 429));
    expect(switched).toHaveLength(1);
    expect(stream.continuous).toBe(false);
    // The sentence and half a second before it, not the silence of the last minutes.
    expect(made[1]).toMatchObject({ which: 'second', heard: 1500 });
    stream.write(silence(20));
    expect(made[1]?.heard).toBe(1520);
    // Others do not even try for now.
    open();
    expect(made[2]?.which).toBe('second');
  });
});

describe('Fish Audio voice copies', () => {
  const words = 'My name is Dhruv.';
  const said = async (voices: FishVoices, text = 'Hello', signal = new AbortController().signal) => {
    let n = 0;
    for await (const c of voices.speak('k', text, { signal })) n += c.length;
    return n;
  };

  it('packs a request the way MessagePack describes it', () => {
    // Checked by hand against https://github.com/msgpack/msgpack/blob/master/spec.md
    expect(pack({ a: [1, 'é', Buffer.from([255])] }).toString('hex')).toBe(
      ['df00000001', 'db0000000161', 'dd00000003', 'ce00000001', 'db00000002c3a9', 'c600000001ff'].join(''),
    );
  });
  it('sends the recording with its words, and plays what comes back', async () => {
    let seen: { headers: IncomingMessage['headers']; body: Buffer } | undefined;
    const url = await http((req, res, body) => {
      seen = { headers: req.headers, body: Buffer.from(body, 'latin1') };
      res.write(Buffer.alloc(481));
      res.end(Buffer.alloc(479));
    });
    const voices = new FishVoices({ apiKey: 'secret', model: 's3-pro-free', url });
    const recording = humming(150, 2);
    await voices.listen('k', recording, words);
    expect(await said(voices)).toBe(480);
    expect(seen?.headers).toMatchObject({
      authorization: 'Bearer secret',
      model: 's3-pro-free',
      'content-type': 'application/msgpack',
    });
    expect(seen?.body.includes(words)).toBe(true);
    expect(seen?.body.includes('RIFF')).toBe(true);
    expect(seen?.body.length).toBeGreaterThan(recording.length * 2);
  });
  it('knows nothing any more once a voice is forgotten, and refuses one without its words', async () => {
    let asked = 0;
    const url = await http((_req, res) => {
      asked++;
      res.end(Buffer.alloc(960));
    });
    const voices = new FishVoices({ apiKey: 'k', model: 'm', url });
    await expect(voices.listen('k', humming(150, 2))).rejects.toThrow('words');
    await expect(said(voices)).rejects.toThrow('not known');
    await voices.listen('k', humming(150, 2), words);
    voices.forget('k');
    await expect(said(voices)).rejects.toThrow('not known');
    expect(asked).toBe(0);
  });
  it('tries once more when the service is busy, and then says what is wrong', async () => {
    let asked = 0;
    const url = await http((_req, res) => {
      asked++;
      res.writeHead(429).end('slow down');
    });
    const voices = new FishVoices({ apiKey: 'k', model: 'm', url });
    await voices.listen('k', humming(150, 2), words);
    await expect(said(voices)).rejects.toMatchObject({ status: 429, message: expect.stringContaining('slow down') });
    expect(asked).toBe(2);
  });
  it('stops the download when somebody interrupts', async () => {
    let closed = false;
    const url = await http((_req, res) => {
      const t = setInterval(() => res.write(Buffer.alloc(480)), 10);
      res.on('close', () => {
        closed = true;
        clearInterval(t);
      });
    });
    const voices = new FishVoices({ apiKey: 'k', model: 'm', url });
    await voices.listen('k', humming(150, 2), words);
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 60);
    await expect(said(voices, 'Hello', abort.signal)).rejects.toThrow();
    await until(() => closed, 'the connection to close');
  });
});

describe('Deepgram voice', () => {
  it('streams audio, and stops the download when cancelled', async () => {
    let closed = false;
    const url = await http((req, res) => {
      expect(new URL(req.url ?? '', 'http://x').searchParams.get('container')).toBe('none');
      const t = setInterval(() => res.write(Buffer.alloc(481)), 10);
      res.on('close', () => {
        closed = true;
        clearInterval(t);
      });
    });
    const abort = new AbortController();
    let samples = 0;
    await expect(async () => {
      for await (const c of new DeepgramVoice({ apiKey: 'k', url }).synthesize('Hello', {
        voice: 'v',
        signal: abort.signal,
      })) {
        samples += c.length;
        if (samples > 700) abort.abort();
      }
    }).rejects.toThrow();
    expect(samples).toBeGreaterThan(700);
    await until(() => closed, 'the connection to close');
  });
  it('retries once when the service is briefly busy', async () => {
    let n = 0;
    const url = await http((_req, res) => {
      if (++n === 1) return void res.writeHead(503).end();
      res.end(Buffer.alloc(960));
    });
    let samples = 0;
    for await (const c of new DeepgramVoice({ apiKey: 'k', url }).synthesize('Hi', {
      voice: 'v',
      signal: new AbortController().signal,
    }))
      samples += c.length;
    expect(samples).toBe(480);
  });
});

describe('web search', () => {
  const service = (handler: Parameters<typeof http>[0]) => http(handler);
  it('sends the query with the key, and keeps only usable results', async () => {
    let seen: Record<string, unknown> = {};
    const baseUrl = await service((req, res, body) => {
      seen = { url: req.url, auth: req.headers.authorization, ...JSON.parse(body) };
      res.end(
        JSON.stringify({
          results: [
            { title: 'Final score', url: 'https://example.com/a', content: 'India won by 6 wickets.' },
            { title: '', url: 'https://example.org/b', content: 'More.' },
            { title: 'Bad', url: 'javascript:alert(1)', content: 'x' },
            { title: 'Empty', url: 'https://example.com/c', content: null },
          ],
        }),
      );
    });
    const results = await new TavilySearch({ apiKey: 'k', baseUrl }).search('who won');
    expect(seen).toMatchObject({ url: '/search', auth: 'Bearer k', query: 'who won' });
    expect(results).toEqual([
      { title: 'Final score', url: 'https://example.com/a', text: 'India won by 6 wickets.' },
      { title: 'example.org', url: 'https://example.org/b', text: 'More.' },
    ]);
  });
  it('reports a used-up allowance, nonsense and silence as problems', async () => {
    const used = await service((_q, res) => res.writeHead(432).end('limit'));
    await expect(new TavilySearch({ apiKey: 'k', baseUrl: used }).search('x')).rejects.toMatchObject({ status: 432 });
    const odd = await service((_q, res) => res.end('{}'));
    await expect(new TavilySearch({ apiKey: 'k', baseUrl: odd }).search('x')).rejects.toThrow('unexpected');
    const mute = await service(() => {});
    await expect(new TavilySearch({ apiKey: 'k', baseUrl: mute, timeoutMs: 50 }).search('x')).rejects.toThrow();
  });
});

describe('language model', () => {
  const token = (content: string) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;
  type Reply = (res: ServerResponse) => unknown;
  async function model(replies: Record<string, Reply>, extra = {}) {
    const asked: string[] = [];
    const bodies: Array<Record<string, unknown>> = [];
    const baseUrl = await http((_req, res, body) => {
      bodies.push(JSON.parse(body));
      const { model: name } = JSON.parse(body);
      asked.push(name);
      return (replies[name] as Reply)(res);
    });
    const llm = new OpenAiCompatibleModel({
      baseUrl,
      apiKey: 'k',
      models: ['big', 'small'],
      fastModels: ['small'],
      ...extra,
    });
    return { llm, asked, bodies };
  }
  const say =
    (text: string): Reply =>
    (res) =>
      res.end(`${token(text)}data: [DONE]\n\n`);
  const ask = [{ role: 'user' as const, content: 'hi' }];

  it('reassembles tokens split across packets', async () => {
    const { llm } = await model({
      big: async (res) => {
        const all = Buffer.from(`: comment\n\n${token('नमस्ते ')}${token('Priya')}data: [DONE]\n\n`);
        for (let i = 0; i < all.length; i += 7) {
          res.write(all.subarray(i, i + 7));
          await sleep(1);
        }
        res.end();
      },
    });
    expect(await collect(llm.stream(ask))).toBe('नमस्ते Priya');
  });
  it('moves to the next model when rate-limited, and remembers', async () => {
    const { llm, asked } = await model({
      big: (res) => res.writeHead(429, { 'retry-after': '30' }).end('slow down'),
      small: say('from small'),
    });
    expect(await collect(llm.stream(ask))).toBe('from small');
    expect(await collect(llm.stream(ask))).toBe('from small');
    expect(asked).toEqual(['big', 'small', 'small']);
  });
  it('passes on what a model wants to look up, whole or in pieces, and does not ask the next model', async () => {
    const part = (fn: object) =>
      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: fn }] } }] })}\n\n`;
    for (const pieces of [
      [{ name: 'web_search', arguments: '{"query":"x"}' }],
      [{ name: 'web_search', arguments: '' }, { arguments: '{"que' }, { arguments: 'ry":"x"}' }],
    ]) {
      const { llm, asked, bodies } = await model({
        big: (res) => res.end(`${pieces.map(part).join('')}data: [DONE]\n\n`),
      });
      const calls: ToolCall[] = [];
      const tool = { name: 'web_search', description: 'd', parameters: { type: 'object' } };
      expect(await collect(llm.stream(ask, { tools: [tool], onToolCall: (c) => calls.push(c) }))).toBe('');
      expect(calls).toEqual([{ name: 'web_search', arguments: '{"query":"x"}' }]);
      expect(bodies[0]?.tools).toEqual([{ type: 'function', function: tool }]);
      expect(asked).toEqual(['big']);
    }
  });
  it('mentions no tools when there are none', async () => {
    const { llm, bodies } = await model({ big: say('hi') });
    await collect(llm.stream(ask));
    expect(bodies[0]).not.toHaveProperty('tools');
  });
  it('moves on when a model is too slow to start', async () => {
    const { llm } = await model({ big: () => {}, small: say('quick') }, { firstTokenTimeoutMs: 80 });
    expect(await collect(llm.stream(ask))).toBe('quick');
  });
  it('never splices two models into one sentence', async () => {
    const { llm, asked } = await model({
      big: (res) => {
        res.write(token('The answer is'));
        setTimeout(() => res.destroy(), 20);
      },
      small: say('something else'),
    });
    await expect(collect(llm.stream(ask))).rejects.toThrow();
    expect(asked).toEqual(['big']);
  });
  it('waits for a limit to clear only when allowed to', async () => {
    let n = 0;
    const replies = {
      small: ((res) => (++n === 1 ? res.writeHead(429, { 'retry-after': '0.3' }).end() : say('ok')(res))) as Reply,
    };
    const { llm } = await model(replies);
    await expect(collect(llm.stream(ask, { tier: 'fast' }))).rejects.toMatchObject({ status: 429 });
    expect(await collect(llm.stream(ask, { tier: 'fast', patienceMs: 2000 }))).toBe('ok');
  });
  it('reports how much of the daily allowance is left', async () => {
    const { llm } = await model({
      big: (res) => {
        res.setHeader('x-ratelimit-limit-requests', '100');
        res.setHeader('x-ratelimit-remaining-requests', '20');
        say('x')(res);
      },
    });
    expect(llm.headroom()).toBe(1);
    await collect(llm.stream(ask));
    expect(llm.headroom()).toBeCloseTo(0.2);
  });
  it('stops at once on a bad key', async () => {
    const { llm, asked } = await model({ big: (res) => res.writeHead(401).end('no') });
    await expect(collect(llm.stream(ask))).rejects.toMatchObject({ status: 401 });
    expect(asked).toEqual(['big']);
  });
  it('reads retry-after', () => {
    expect(retryAfterMs('2.5')).toBe(2500);
    expect(retryAfterMs(null)).toBe(10_000);
  });
});

describe('Whisper transcription', () => {
  it('uploads one utterance at a time and skips tiny clips', async () => {
    let uploads = 0;
    const baseUrl = await http((req, res, body) => {
      uploads++;
      expect(req.url).toBe('/audio/transcriptions');
      expect(body).toContain('Names: Nova.');
      res.end(JSON.stringify({ text: ' Nova, hello. ' }));
    });
    const events: TranscriptEvent[] = [];
    const s = new WhisperTranscriber({ baseUrl, apiKey: 'k', model: 'w' }).open({
      speakerId: 's',
      keyterms: ['Nova'],
      onTranscript: (e) => events.push(e),
      onError: () => {},
    });
    s.write(silence(100));
    s.finalize();
    expect(events).toEqual([{ text: '', final: true, flushed: true }]);
    s.write(silence(800));
    s.finalize();
    await until(() => events.length === 2, 'the transcript');
    expect(events[1]?.text).toBe('Nova, hello.');
    expect(uploads).toBe(1);
  });
});
