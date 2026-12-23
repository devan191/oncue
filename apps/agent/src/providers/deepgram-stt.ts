import WebSocket from 'ws';
import { INPUT_RATE, msToSamples } from '../audio/pcm.ts';
import { ProviderError, type Transcriber, type TranscriptEvent, type TranscriptionStream } from './types.ts';

interface Options {
  apiKey: string;
  model: string;
  language: string;
  url?: string;
  keepAliveMs?: number;
  maxRetries?: number;
}

/** Audio kept while the socket is down. Beyond this, old audio is dropped, not new. */
const MAX_BACKLOG = msToSamples(15_000, INPUT_RATE);

export class DeepgramTranscriber implements Transcriber {
  readonly name = 'deepgram';
  constructor(private readonly options: Options) {}
  open(o: Parameters<Transcriber['open']>[0]): TranscriptionStream {
    return new DeepgramStream(this.options, o);
  }
}

class DeepgramStream implements TranscriptionStream {
  private socket: WebSocket | null = null;
  private backlog: Array<Int16Array | 'finalize'> = [];
  private backlogSamples = 0;
  private keepAlive: NodeJS.Timeout | null = null;
  private retry: NodeJS.Timeout | null = null;
  private failures = 0;
  private closed = false;

  constructor(
    private readonly config: Options,
    private readonly handlers: Parameters<Transcriber['open']>[0],
  ) {
    this.connect();
  }

  write(samples: Int16Array): void {
    if (this.closed) return;
    if (this.ready()) {
      this.sendAudio(samples);
      return;
    }
    this.backlog.push(samples);
    this.backlogSamples += samples.length;
    while (this.backlogSamples > MAX_BACKLOG) {
      const dropped = this.backlog.shift();
      if (dropped instanceof Int16Array) this.backlogSamples -= dropped.length;
    }
  }

  finalize(): void {
    if (this.closed) return;
    if (this.ready()) this.sendJson({ type: 'Finalize' });
    else this.backlog.push('finalize');
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.keepAlive) clearInterval(this.keepAlive);
    if (this.retry) clearTimeout(this.retry);
    if (this.ready()) this.sendJson({ type: 'CloseStream' });
    this.socket?.close();
  }

  private ready(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  private connect(): void {
    const { config } = this;
    const url = new URL(config.url ?? 'wss://api.deepgram.com/v1/listen');
    const query: Record<string, string> = {
      model: config.model,
      language: config.language,
      encoding: 'linear16',
      sample_rate: String(INPUT_RATE),
      channels: '1',
      interim_results: 'true',
      smart_format: 'true',
      // Our own VAD decides when speech ends and sends Finalize, so leave endpointing to it.
      endpointing: 'false',
    };
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    // Names are what addressing depends on, and what transcribers most often get wrong.
    for (const term of this.handlers.keyterms.slice(0, 50))
      url.searchParams.append('keyterm', term.replace(/[,;\s]+/g, ' ').trim());

    const socket = new WebSocket(url, {
      headers: { authorization: `Token ${config.apiKey}` },
      handshakeTimeout: 8000,
    });
    this.socket = socket;
    let rejected: number | undefined;

    socket.on('open', () => {
      this.failures = 0;
      const queued = this.backlog;
      this.backlog = [];
      this.backlogSamples = 0;
      for (const item of queued) {
        if (item === 'finalize') this.sendJson({ type: 'Finalize' });
        else this.sendAudio(item);
      }
      // Deepgram hangs up after about ten quiet seconds. Silence is never sent, so say we are here.
      this.keepAlive = setInterval(() => this.sendJson({ type: 'KeepAlive' }), config.keepAliveMs ?? 4000);
    });
    socket.on('message', (data, isBinary) => {
      if (!isBinary) this.onMessage(data.toString());
    });
    socket.on('unexpected-response', (_req, res) => {
      rejected = res.statusCode;
      res.resume();
      socket.terminate();
    });
    // An `error` is always followed by `close`, which does the work.
    socket.on('error', () => {});
    socket.on('close', () => {
      if (this.keepAlive) clearInterval(this.keepAlive);
      this.keepAlive = null;
      if (this.closed) return;
      if (rejected === 401 || rejected === 403) {
        this.closed = true;
        this.handlers.onError(new ProviderError('deepgram', 'the API key was rejected', rejected));
        return;
      }
      this.failures++;
      if (this.failures > (config.maxRetries ?? 8)) {
        this.closed = true;
        this.handlers.onError(new ProviderError('deepgram', 'could not reconnect', rejected));
        return;
      }
      const delay = Math.min(8000, 200 * 2 ** (this.failures - 1)) * (0.75 + Math.random() * 0.5);
      this.retry = setTimeout(() => this.connect(), delay);
    });
  }

  private onMessage(raw: string): void {
    let m: {
      type?: string;
      is_final?: boolean;
      from_finalize?: boolean;
      channel?: { alternatives?: Array<{ transcript?: string }> };
    };
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    if (m.type !== 'Results') return;
    const event: TranscriptEvent = {
      text: m.channel?.alternatives?.[0]?.transcript ?? '',
      final: Boolean(m.is_final),
      flushed: Boolean(m.from_finalize),
    };
    if (event.text || event.flushed) this.handlers.onTranscript(event);
  }

  private sendAudio(samples: Int16Array): void {
    this.socket?.send(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength));
  }
  private sendJson(message: object): void {
    if (this.ready()) this.socket?.send(JSON.stringify(message));
  }
}
