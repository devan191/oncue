export interface TranscriptEvent {
  text: string;
  /** This text will not change any more. Otherwise the next event replaces it. */
  final: boolean;
  /** Everything sent before `finalize()` has now been transcribed. */
  flushed: boolean;
}

/** What helps to understand words that sound like others. */
export interface Expected {
  keyterms: string[];
  /** A few sentences about the conversation. */
  context?: string;
}

/** One per speaker, so words always belong to the right person and overlap is not a problem. */
export interface TranscriptionStream {
  /** Wants everything a microphone delivers, not only the parts with a voice in them. May change. */
  readonly continuous?: boolean;
  write(samples: Int16Array): void;
  speechStarted?(): void;
  expect?(about: Expected): void;
  /** The person stopped talking: return what you have now. */
  finalize(): void;
  /** The turn is over: settle on its words. Answered with a `final`, if any text was still open. */
  endTurn?(): void;
  close(): void;
}

export interface Transcriber {
  readonly name: string;
  /** `false` while it is loading or broken, so that another one can be used without trying this one first. */
  readonly available?: boolean;
  /** Gets ready before the first call. Only some need it. */
  warmUp?(): Promise<void>;
  close?(): void;
  open(
    options: Expected & {
      speakerId: string;
      onTranscript: (e: TranscriptEvent) => void;
      onError: (e: Error) => void;
    },
  ): TranscriptionStream;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** Something the model may ask for instead of answering. */
export interface Tool {
  name: string;
  description: string;
  /** JSON Schema. */
  parameters: Record<string, unknown>;
}
export interface ToolCall {
  name: string;
  /** JSON, as the model wrote it. It may be broken. */
  arguments: string;
}

export interface GenerateOptions {
  signal?: AbortSignal;
  maxTokens?: number;
  /** `fast` prefers the smaller model. */
  tier?: 'best' | 'fast';
  json?: boolean;
  /** How long to wait for a rate limit to clear. Live replies should not wait. */
  patienceMs?: number;
  tools?: Tool[];
  /** Called before the stream ends. */
  onToolCall?: (call: ToolCall) => void;
}

export interface LanguageModel {
  stream(messages: ChatMessage[], options?: GenerateOptions): AsyncIterable<string>;
  /** Share of today's request allowance that is left, 0 to 1. Optional work stops when it runs low. */
  headroom(): number;
}

export interface Voice {
  readonly name: string;
  /** 24 kHz mono. */
  synthesize(text: string, options: { voice: string; signal: AbortSignal }): AsyncIterable<Int16Array>;
}

export interface SearchResult {
  title: string;
  url: string;
  /** The passages that fit the question. */
  text: string;
}
export interface WebSearch {
  readonly name: string;
  search(query: string, signal?: AbortSignal): Promise<SearchResult[]>;
}

export interface Providers {
  transcriber: Transcriber;
  llm: LanguageModel;
  voice: Voice;
  /** Left out: the agent cannot look anything up. */
  search?: WebSearch;
}

export class ProviderError extends Error {
  constructor(
    readonly provider: string,
    message: string,
    readonly status?: number,
  ) {
    super(`${provider}: ${message}`);
  }
}

export async function collect(stream: AsyncIterable<string>): Promise<string> {
  let out = '';
  for await (const piece of stream) out += piece;
  return out;
}
