import { type ChatMessage, type GenerateOptions, type LanguageModel, ProviderError, type ToolCall } from './types.ts';

interface Options {
  baseUrl: string;
  apiKey: string;
  /** Best first. Each one is tried in turn when the previous is rate-limited, slow or down. */
  models: string[];
  fastModels: string[];
  firstTokenTimeoutMs?: number;
  onFallback?: (model: string, reason: string) => void;
}

interface Delta {
  content?: string | null;
  tool_calls?: Array<{ index?: number; function?: { name?: string; arguments?: string } }>;
}

interface ModelHealth {
  blockedUntil: number;
  remaining: number;
  limit: number;
}

/**
 * Any OpenAI-compatible chat API (Groq by default), with a fallback chain. Free tiers limit each
 * model separately, so moving to the next model is usually faster than waiting.
 */
export class OpenAiCompatibleModel implements LanguageModel {
  private readonly health = new Map<string, ModelHealth>();
  constructor(private readonly options: Options) {}

  headroom(): number {
    const known = this.options.models.map((m) => this.health.get(m)).filter((h) => h && h.limit > 0) as ModelHealth[];
    if (known.length === 0) return 1;
    const now = Date.now();
    return Math.max(...known.map((h) => (h.blockedUntil > now + 60_000 ? 0 : h.remaining / h.limit)));
  }

  async *stream(messages: ChatMessage[], o: GenerateOptions = {}): AsyncIterable<string> {
    const deadline = Date.now() + (o.patienceMs ?? 0);
    const order = o.tier === 'fast' ? this.options.fastModels : this.options.models;
    let last: Error = new ProviderError('llm', 'no models configured');

    for (;;) {
      for (const model of order) {
        if (this.blockedFor(model) > 0) continue;
        let started = false;
        const calls: ToolCall[] = [];
        try {
          for await (const piece of this.attempt(model, messages, o, calls)) {
            started = true;
            yield piece;
          }
          for (const c of calls) o.onToolCall?.(c);
          if (started || calls.length > 0) return;
          last = new ProviderError('llm', `${model} returned nothing`);
        } catch (e) {
          if (o.signal?.aborted) throw e;
          last = e as Error;
          // Half a sentence from one model cannot be finished by another.
          if (started) throw e;
          if (e instanceof ProviderError && (e.status === 401 || e.status === 403)) throw e;
        }
        this.options.onFallback?.(model, last.message);
      }
      const wait = Math.max(250, Math.min(...order.map((m) => this.blockedFor(m))));
      if (Date.now() + wait > deadline) throw last;
      await sleep(wait, o.signal);
    }
  }

  private async *attempt(
    model: string,
    messages: ChatMessage[],
    o: GenerateOptions,
    calls: ToolCall[],
  ): AsyncIterable<string> {
    const watchdog = new AbortController();
    const timer = setTimeout(
      () => watchdog.abort(new ProviderError('llm', `${model} was too slow to start`)),
      (this.options.firstTokenTimeoutMs ?? 3500) + (o.patienceMs ? 20_000 : 0),
    );
    try {
      const res = await fetch(`${this.options.baseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.options.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model,
          messages,
          stream: true,
          temperature: o.json ? 0.2 : 0.6,
          max_completion_tokens: o.maxTokens ?? 400,
          ...(o.json ? { response_format: { type: 'json_object' } } : {}),
          ...(o.tools ? { tools: o.tools.map((t) => ({ type: 'function', function: t })) } : {}),
          ...this.tuning(model),
        }),
        signal: o.signal ? AbortSignal.any([o.signal, watchdog.signal]) : watchdog.signal,
      });
      this.noteLimits(model, res);
      if (!res.ok || !res.body) {
        throw new ProviderError('llm', `${model}: ${(await res.text()).slice(0, 200)}`, res.status);
      }
      for await (const data of sse(res.body)) {
        const delta = (data as { choices?: Array<{ delta?: Delta }> }).choices?.[0]?.delta;
        for (const part of delta?.tool_calls ?? []) {
          clearTimeout(timer);
          // Some services send the arguments in pieces, others all at once.
          const at = part.index ?? 0;
          calls[at] ??= { name: '', arguments: '' };
          calls[at].name += part.function?.name ?? '';
          calls[at].arguments += part.function?.arguments ?? '';
        }
        const piece = delta?.content;
        if (!piece) continue;
        clearTimeout(timer);
        yield piece;
      }
    } finally {
      clearTimeout(timer);
    }
  }

  /** Reasoning models think out loud by default, which is dead air on a call. */
  private tuning(model: string): Record<string, unknown> {
    if (!this.options.baseUrl.includes('groq.com')) return {};
    if (model.includes('gpt-oss')) return { reasoning_effort: 'low', include_reasoning: false };
    if (model.includes('qwen3')) return { reasoning_effort: 'none', reasoning_format: 'hidden' };
    return {};
  }

  private blockedFor(model: string): number {
    return Math.max(0, (this.health.get(model)?.blockedUntil ?? 0) - Date.now());
  }

  private noteLimits(model: string, res: Response): void {
    const h = this.health.get(model) ?? { blockedUntil: 0, remaining: 0, limit: 0 };
    const limit = Number(res.headers.get('x-ratelimit-limit-requests'));
    const remaining = res.headers.get('x-ratelimit-remaining-requests');
    if (limit > 0 && remaining !== null) {
      h.limit = limit;
      h.remaining = Number(remaining);
    }
    if (res.status === 429) h.blockedUntil = Date.now() + retryAfterMs(res.headers.get('retry-after'));
    else if (res.status >= 500) h.blockedUntil = Date.now() + 5000;
    this.health.set(model, h);
  }
}

export function retryAfterMs(header: string | null): number {
  const seconds = Number(header);
  return header && Number.isFinite(seconds) ? Math.max(0, seconds) * 1000 : 10_000;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Minimal server-sent events reader: yields the parsed JSON of each `data:` line. */
export async function* sse(body: AsyncIterable<Uint8Array>): AsyncIterable<unknown> {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const bytes of body) {
    buffer += decoder.decode(bytes, { stream: true });
    for (let nl = buffer.indexOf('\n'); nl >= 0; nl = buffer.indexOf('\n')) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') return;
      try {
        yield JSON.parse(data);
      } catch {
        // A malformed event is not worth losing the reply over.
      }
    }
  }
}
