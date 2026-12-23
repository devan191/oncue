import WebSocket from 'ws';
import { concat, INPUT_RATE, msToSamples } from '../audio/pcm.ts';
import { type Expected, ProviderError, type Transcriber, type TranscriptionStream } from './types.ts';

interface Options {
  apiKey: string;
  model: string;
  /** One language code, if everybody speaks only that. Empty follows people who mix languages. */
  language?: string;
  url?: string;
  idleMs?: number;
  maxRetries?: number;
}

/**
 * The servers in the EU. Audio sent there is not used to train their models, which a free account cannot
 * switch off elsewhere: https://assemblyai.com/docs/data-retention-and-model-training
 */
const EU = 'wss://streaming.eu.assemblyai.com/v3/ws';
const CHUNK = msToSamples(60, INPUT_RATE);
/** Kept from before a word was noticed, for when the connection has to be opened first. */
const LEAD = msToSamples(600, INPUT_RATE);
const MAX_BACKLOG = msToSamples(15_000, INPUT_RATE);
/** An open connection costs money even in silence, and only five a minute may be opened on a free account. */
const IDLE_MS = 120_000;
/** Speech is called over 200 ms after the last sound. The answer to that pause may already be here by then. */
const JUST_NOW_MS = 60;

export class AssemblyAiTranscriber implements Transcriber {
  readonly name = 'assemblyai';
  constructor(private readonly options: Options) {}
  open(o: Parameters<Transcriber['open']>[0]): TranscriptionStream {
    return new AssemblyAiStream(this.options, o);
  }
}

/** The most it takes. One more, or a longer one, is an error. */
const usable = (terms: string[]) => terms.filter((t) => t.length <= 50).slice(0, 100);

/** Problems that call for another transcriber, or for the owner of the key. */
function whyNot(reason: string, rejected?: number): ProviderError | null {
  if (/too many concurrent|rate limit/i.test(reason)) {
    return new ProviderError('assemblyai', 'too many people started talking at once', 429);
  }
  if (rejected === 401 || rejected === 403 || /api key|not authorized|invalid token/i.test(reason)) {
    return new ProviderError('assemblyai', 'the API key was rejected', 401);
  }
  if (/balance|credit|payment|upgrade/i.test(reason)) {
    return new ProviderError('assemblyai', 'the credit is used up', 402);
  }
  return null;
}

interface Message {
  type?: string;
  transcript?: string;
  end_of_turn?: boolean;
  error?: string;
}

/**
 * Listens to everything, silence included, and hears the whole turn again whenever it learns more. So a
 * word that made no sense at first is put right once the rest of the sentence is known.
 */
class AssemblyAiStream implements TranscriptionStream {
  readonly continuous = true;
  private socket: WebSocket | null = null;
  private waiting: Int16Array[] = [];
  private waitingSamples = 0;
  private awake = true;
  private open = '';
  private finalizing = false;
  private lastMessageAt = Number.NEGATIVE_INFINITY;
  private lastSpeechAt = performance.now();
  private reason = '';
  private failures = 0;
  private retryAt = 0;
  private closed = false;
  private about: Expected;

  constructor(
    private readonly config: Options,
    private readonly handlers: Parameters<Transcriber['open']>[0],
  ) {
    this.about = handlers;
  }

  write(samples: Int16Array): void {
    if (this.closed) return;
    this.waiting.push(samples);
    this.waitingSamples += samples.length;
    const now = performance.now();
    if (this.socket && !this.finalizing && now - this.lastSpeechAt > (this.config.idleMs ?? IDLE_MS)) this.rest();
    // Connects with the first sound from a microphone, not when somebody joins muted.
    if (!this.socket && this.awake && now >= this.retryAt) this.connect();
    if (this.socket?.readyState === WebSocket.OPEN) {
      if (this.waitingSamples >= CHUNK) this.sendWaiting();
      return;
    }
    const keep = this.awake ? MAX_BACKLOG : LEAD;
    while (this.waitingSamples > keep) this.waitingSamples -= this.waiting.shift()?.length ?? 0;
  }

  speechStarted(): void {
    this.lastSpeechAt = performance.now();
    this.finalizing = false;
    this.awake = true;
  }

  /** Nothing is cut off here: the sentence may go on. The next answer covers what was said until now. */
  finalize(): void {
    if (this.closed) return;
    const now = performance.now();
    this.lastSpeechAt = now;
    this.finalizing = true;
    if (now - this.lastMessageAt < JUST_NOW_MS) this.report(this.open, false);
  }

  endTurn(): void {
    if (this.open) this.send({ type: 'ForceEndpoint' });
  }

  expect(about: Expected): void {
    this.about = about;
    this.send({
      type: 'UpdateConfiguration',
      keyterms_prompt: usable(about.keyterms),
      ...(about.context ? { prompt: about.context.slice(0, 1700) } : {}),
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.hangUp();
  }

  // ---------------------------------------------------------------- socket

  private connect(): void {
    const { config, about } = this;
    const url = new URL(config.url ?? EU);
    url.searchParams.set('speech_model', config.model);
    url.searchParams.set('sample_rate', String(INPUT_RATE));
    url.searchParams.set('encoding', 'pcm_s16le');
    if (config.language) url.searchParams.set('language_codes', JSON.stringify([config.language]));
    const terms = usable(about.keyterms);
    if (terms.length > 0) url.searchParams.set('keyterms_prompt', JSON.stringify(terms));
    if (about.context) url.searchParams.set('prompt', about.context.slice(0, 1700));

    const socket = new WebSocket(url, { headers: { authorization: config.apiKey }, handshakeTimeout: 8000 });
    this.socket = socket;
    this.reason = '';
    let rejected: number | undefined;
    socket.on('open', () => this.sendWaiting());
    socket.on('message', (data, binary) => {
      if (!binary && this.socket === socket) this.onMessage(data.toString());
    });
    socket.on('unexpected-response', (_req, res) => {
      rejected = res.statusCode;
      res.resume();
      socket.terminate();
    });
    // An `error` is always followed by `close`, which does the work.
    socket.on('error', () => {});
    socket.on('close', (code, why) => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.onClosed(code, this.reason || why.toString(), rejected);
    });
  }

  private onClosed(code: number, reason: string, rejected?: number): void {
    if (this.closed) return;
    // What was already heard counts, even if the end of it is lost.
    if (this.open || this.finalizing) this.report(this.open, true);
    const problem =
      whyNot(reason, rejected) ??
      // Anything else it says about our request will not change by asking again.
      (code === 1008 || code === 3006 || (rejected && rejected < 500)
        ? new ProviderError('assemblyai', reason || `closed with ${rejected ?? code}`, rejected)
        : null) ??
      (this.failures >= (this.config.maxRetries ?? 4)
        ? new ProviderError('assemblyai', 'could not reconnect', rejected)
        : null);
    if (problem) {
      this.closed = true;
      this.handlers.onError(problem);
      return;
    }
    this.failures++;
    this.retryAt = performance.now() + 250 * 2 ** (this.failures - 1);
  }

  private onMessage(raw: string): void {
    let m: Message;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    if (m.type === 'Begin') this.failures = 0;
    // Says why, just before it closes the connection.
    if (m.type === 'Error' || m.error) this.reason = m.error ?? raw.slice(0, 200);
    if (m.type !== 'Turn') return;
    this.lastMessageAt = performance.now();
    this.report(m.transcript?.trim() ?? '', Boolean(m.end_of_turn));
  }

  private report(text: string, final: boolean): void {
    this.open = final ? '' : text;
    const flushed = this.finalizing;
    this.finalizing = false;
    this.handlers.onTranscript({ text, final, flushed });
  }

  private sendWaiting(): void {
    if (this.waitingSamples === 0) return;
    const all = concat(this.waiting);
    this.waiting = [];
    this.waitingSamples = 0;
    // At most a second at a time is allowed, and nothing shorter than 20 ms.
    for (let i = 0; i < all.length; i += INPUT_RATE / 2) {
      const part = all.subarray(i, i + INPUT_RATE / 2);
      if (part.length < msToSamples(20, INPUT_RATE)) {
        this.waiting.push(part);
        this.waitingSamples = part.length;
      } else this.socket?.send(Buffer.from(part.buffer, part.byteOffset, part.byteLength));
    }
  }

  private send(message: object): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  /** Nobody has spoken for a while. The next word opens a new connection. */
  private rest(): void {
    this.awake = false;
    this.hangUp();
  }
  private hangUp(): void {
    const { socket } = this;
    this.socket = null;
    this.open = '';
    if (!socket) return;
    // Without this the session would stay open, and be paid for, for hours.
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'Terminate' }));
    if (socket.readyState === WebSocket.CONNECTING) socket.terminate();
    else socket.close();
  }
}
