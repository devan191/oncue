import { OUTPUT_RATE, samplesToMs } from '../audio/pcm.ts';
import type { AudioSink, MeetingTransport, RemoteSpeaker, TransportHandlers } from './types.ts';

const QUEUE_MS = 120;

/** A call that only exists in this process. It plays audio in real time, like a real one. */
export class MemoryTransport implements MeetingTransport {
  handlers: TransportHandlers | null = null;
  readonly sent: Uint8Array[] = [];
  readonly privately: Array<{ to: string[]; data: Uint8Array }> = [];
  /** Samples a listener has actually heard. */
  heard: Int16Array[] = [];
  readonly closely: string[] = [];
  closed = false;
  private pending: Array<{ frame: Int16Array; playsUntil: number }> = [];
  private busyUntil = 0;

  readonly sink: AudioSink = {
    write: async (frame) => {
      this.settle();
      const now = performance.now();
      this.busyUntil = Math.max(this.busyUntil, now) + samplesToMs(frame.length, OUTPUT_RATE);
      this.pending.push({ frame, playsUntil: this.busyUntil });
      const wait = this.busyUntil - now - QUEUE_MS;
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    },
    clear: () => {
      this.settle();
      const unplayed = this.pending.reduce((n, p) => n + p.frame.length, 0);
      this.pending = [];
      this.busyUntil = 0;
      return unplayed;
    },
    drained: async () => {
      const wait = this.busyUntil - performance.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.settle();
    },
  };

  private settle(): void {
    const now = performance.now();
    while (this.pending[0] && this.pending[0].playsUntil <= now) {
      this.heard.push((this.pending.shift() as { frame: Int16Array }).frame);
    }
  }

  async connect(handlers: TransportHandlers): Promise<void> {
    this.handlers = handlers;
  }
  listenClosely(id: string): void {
    this.closely.push(id);
  }
  sendData(data: Uint8Array, _reliable: boolean, to?: string[]): void {
    if (to) {
      this.privately.push({ to, data });
      return;
    }
    this.sent.push(data);
  }
  async close(): Promise<void> {
    this.closed = true;
  }

  join(id: string, name: string, isAgent = false): void {
    this.handlers?.onJoin({ id, name, isAgent } satisfies RemoteSpeaker);
  }
  leave(id: string): void {
    this.handlers?.onLeave(id);
  }
}
