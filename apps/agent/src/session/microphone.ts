import { INPUT_RATE, msToSamples, PreRoll } from '../audio/pcm.ts';
import { type SpeechScorer, type VadEvent, VoiceActivityDetector } from '../audio/vad.ts';
import type { Expected, Transcriber, TranscriptEvent, TranscriptionStream } from '../providers/types.ts';

const PRE_ROLL_MS = 320;
/** Audio normally arrives every 20 ms. This much nothing means the mic was muted or the link dropped. */
const STALL_MS = 400;
const FLUSH_TIMEOUT_MS = 900;

export interface MicrophoneHandlers {
  onSpeechStart(at: number): void;
  onSpeechEnd(at: number, lastVoiceAt: number): void;
  /**
   * `text` is everything heard since the last `commit`, and replaces what came before. A `final` follows
   * every speech end; more can follow it, when the transcriber thinks better of a word.
   */
  onTranscript(text: string, final: boolean, at: number): void;
  onError(e: Error): void;
}

/** How long the last word on a finished turn may take. It is only for the record; nobody waits for it. */
const REVISION_TIMEOUT_MS = 1500;

/**
 * One person's audio: voice detection and transcription. Transcribers that charge for audio get only the
 * parts with a voice in them, so five quiet people cost about as much as one talking.
 */
export class Microphone {
  private readonly vad: VoiceActivityDetector;
  private readonly preRoll = new PreRoll(msToSamples(PRE_ROLL_MS, INPUT_RATE));
  private readonly stt: TranscriptionStream;
  private chain: Promise<void> = Promise.resolve();
  private lastAudioAt: number;
  /** What will not change any more, in the open turn. */
  private settled: string[] = [];
  private open = '';
  /** Somebody spoke since the last commit. Without that, words come from a television. */
  private heard = false;
  private revising: { settled: string; open: string; done: (text: string) => void } | null = null;
  private flushingSince: number | null = null;
  private closed = false;
  /** Seconds of audio sent for transcription, for cost tracking. */
  transcribedSeconds = 0;

  constructor(
    scorer: SpeechScorer,
    transcriber: Transcriber,
    speakerId: string,
    about: Expected,
    private readonly handlers: MicrophoneHandlers,
    private readonly now: () => number,
  ) {
    this.vad = new VoiceActivityDetector(scorer);
    this.lastAudioAt = now();
    this.stt = transcriber.open({
      speakerId,
      ...about,
      onTranscript: (e) => this.onTranscript(e),
      onError: (e) => handlers.onError(e),
    });
  }

  /** Detection is asynchronous, so chunks are queued to keep them in order. */
  push(samples: Int16Array): void {
    if (this.closed) return;
    const at = this.now();
    this.lastAudioAt = at;
    this.chain = this.chain.then(() => this.process(samples, at)).catch((e) => this.handlers.onError(e as Error));
  }

  private async process(samples: Int16Array, at: number): Promise<void> {
    if (this.closed) return;
    const wasSpeaking = this.vad.speaking;
    // Asked every time: a backup transcriber may have taken over.
    const all = this.stt.continuous ?? false;
    if (all) this.send(samples);
    else if (!wasSpeaking) this.preRoll.push(samples);
    const events = await this.vad.push(samples);
    if (this.closed) return;
    if (wasSpeaking && !all) this.send(samples);
    for (const e of events) this.apply(e, at);
  }

  private apply(e: VadEvent, at: number): void {
    if (e.type === 'start') {
      // New speech before the last flush came back: close that one off first.
      if (this.flushingSince !== null) this.settle(at);
      this.heard = true;
      this.stt.speechStarted?.();
      const before = this.preRoll.drain();
      if (before.length > 0) this.send(before);
      this.handlers.onSpeechStart(at);
    } else {
      this.flushingSince = at;
      this.handlers.onSpeechEnd(at, at - e.silenceMs);
      this.stt.finalize();
    }
  }

  private send(samples: Int16Array): void {
    this.transcribedSeconds += samples.length / INPUT_RATE;
    this.stt.write(samples);
  }

  /** The conversation is about something new, or somebody joined. */
  expect(about: Expected): void {
    this.stt.expect?.(about);
  }

  private get text(): string {
    return [...this.settled, this.open].filter(Boolean).join(' ');
  }

  private onTranscript(e: TranscriptEvent): void {
    if (this.closed) return;
    if (this.revising) {
      // Still about the turn that is over. Whatever was said since comes after its final.
      if (e.text) this.revising.open = e.text;
      if (e.final) this.finishRevision();
      return;
    }
    if (!this.heard) return;
    if (e.final) {
      if (e.text) this.settled.push(e.text);
      this.open = '';
    } else if (e.text) this.open = e.text;
    if (e.flushed && this.flushingSince !== null) this.settle(this.now());
    else this.handlers.onTranscript(this.text, !this.vad.speaking && this.flushingSince === null, this.now());
  }

  private settle(at: number): void {
    this.flushingSince = null;
    this.handlers.onTranscript(this.text, true, at);
  }

  /**
   * The turn is over; what follows belongs to the next one. Resolves with the best version of its words, which
   * a transcriber that listens to the whole turn again can improve once it knows that this was all.
   */
  commit(): Promise<string> {
    this.finishRevision();
    const settled = this.settled.join(' ');
    const { open } = this;
    this.settled = [];
    this.open = '';
    this.heard = this.vad.speaking;
    if (!open || !this.stt.endTurn || this.closed) return Promise.resolve([settled, open].filter(Boolean).join(' '));
    return new Promise((done) => {
      const revision = { settled, open, done };
      this.revising = revision;
      setTimeout(() => {
        if (this.revising === revision) this.finishRevision();
      }, REVISION_TIMEOUT_MS).unref();
      this.stt.endTurn?.();
    });
  }

  private finishRevision(): void {
    const r = this.revising;
    this.revising = null;
    r?.done([r.settled, r.open].filter(Boolean).join(' '));
  }

  /** Call regularly: handles microphones and transcribers that go silent without saying so. */
  tick(at: number): void {
    if (this.vad.speaking && at - this.lastAudioAt > STALL_MS) {
      const end = this.vad.end();
      if (end) this.apply({ type: 'end', silenceMs: at - this.lastAudioAt }, at);
    }
    if (this.flushingSince !== null && at - this.flushingSince > FLUSH_TIMEOUT_MS) this.settle(at);
  }

  close(): void {
    this.closed = true;
    this.finishRevision();
    this.stt.close();
  }
}
