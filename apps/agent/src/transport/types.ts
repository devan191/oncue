export interface RemoteSpeaker {
  id: string;
  name: string;
  isAgent: boolean;
}

/** Where the agent's voice goes. */
export interface AudioSink {
  /** Resolves when the sink wants more, so writing in a loop keeps real time. */
  write(frame: Int16Array): Promise<void>;
  /** Drops audio that has not been played yet and returns how many samples that was. */
  clear(): number;
  /** Resolves when everything written has been played. */
  drained(): Promise<void>;
}

export interface TransportHandlers {
  onJoin(speaker: RemoteSpeaker): void;
  onLeave(id: string): void;
  /** 16 kHz mono. */
  onAudio(id: string, samples: Int16Array): void;
  /** 24 kHz mono, only for people given to `listenClosely`. */
  onVoice?(id: string, samples: Int16Array): void;
  onData(senderId: string, data: Uint8Array): void;
  onDisconnected(reason: string): void;
}

/** The only thing the session knows about the call. LiveKit in production, memory in tests. */
export interface MeetingTransport {
  connect(handlers: TransportHandlers): Promise<void>;
  readonly sink: AudioSink;
  /** Also delivers this person's microphone in the quality a voice copy needs. */
  listenClosely?(id: string): void;
  /** To everyone, or only to the people named in `to`. */
  sendData(data: Uint8Array, reliable: boolean, to?: string[]): void;
  close(): Promise<void>;
}
