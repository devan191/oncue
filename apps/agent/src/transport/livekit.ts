import { AGENT_IDENTITY_PREFIX, TOPIC } from '@interject/contracts';
import {
  AudioFrame,
  AudioSource,
  AudioStream,
  DisconnectReason,
  LocalAudioTrack,
  type RemoteParticipant,
  type RemoteTrack,
  Room,
  RoomEvent,
  TrackKind,
  TrackPublishOptions,
  TrackSource,
} from '@livekit/rtc-node';
import { AccessToken } from 'livekit-server-sdk';
import { INPUT_RATE, msToSamples, OUTPUT_RATE } from '../audio/pcm.ts';
import type { AudioSink, MeetingTransport, TransportHandlers } from './types.ts';

/** Short, because everything in this queue is audio we can no longer take back. */
const QUEUE_MS = 120;

export class LiveKitTransport implements MeetingTransport {
  private readonly room = new Room();
  private readonly source = new AudioSource(OUTPUT_RATE, 1, QUEUE_MS);
  private readonly readers = new Map<string, ReadableStreamDefaultReader<AudioFrame>>();
  private readonly tracks = new Map<string, RemoteTrack>();
  private readonly closely = new Set<string>();
  private handlers: TransportHandlers | null = null;
  private closing = false;
  readonly sink: AudioSink;

  constructor(
    private readonly options: {
      url: string;
      apiKey: string;
      apiSecret: string;
      roomName: string;
      meetingId: string;
      displayName: string;
    },
    private readonly onError: (e: unknown) => void,
  ) {
    const { source } = this;
    this.sink = {
      write: (frame) => source.captureFrame(new AudioFrame(frame, OUTPUT_RATE, 1, frame.length)),
      clear: () => {
        const unplayed = msToSamples(Math.max(0, source.queuedDuration), OUTPUT_RATE);
        source.clearQueue();
        return unplayed;
      },
      drained: () => source.waitForPlayout(),
    };
  }

  async connect(h: TransportHandlers): Promise<void> {
    const { room } = this;
    this.handlers = h;
    const join = (p: RemoteParticipant) =>
      h.onJoin({ id: p.identity, name: p.name || 'Guest', isAgent: p.identity.startsWith(AGENT_IDENTITY_PREFIX) });

    room.on(RoomEvent.ParticipantConnected, join);
    room.on(RoomEvent.ParticipantDisconnected, (p) => {
      this.stopReading(p.identity);
      this.closely.delete(p.identity);
      h.onLeave(p.identity);
    });
    // Microphones only. Receiving everyone's video would cost far more than everything else the agent
    // does, and sound from a shared screen is not something its owner said.
    const isMicrophone = (pub: { source?: TrackSource }) => pub.source === TrackSource.SOURCE_MICROPHONE;
    room.on(RoomEvent.TrackPublished, (pub) => {
      if (isMicrophone(pub)) pub.setSubscribed(true);
    });
    room.on(RoomEvent.TrackSubscribed, (track, pub, p) => {
      if (track.kind === TrackKind.KIND_AUDIO && isMicrophone(pub)) this.read(track, p.identity, h);
    });
    room.on(RoomEvent.TrackUnsubscribed, (_track, pub, p) => {
      if (isMicrophone(pub)) this.stopReading(p.identity);
    });
    room.on(RoomEvent.DataReceived, (payload, p, _kind, topic) => {
      if (topic === TOPIC && p) h.onData(p.identity, payload);
    });
    room.on(RoomEvent.Disconnected, (reason) => {
      if (!this.closing) h.onDisconnected(DisconnectReason[reason] ?? 'unknown');
    });

    const token = new AccessToken(this.options.apiKey, this.options.apiSecret, {
      identity: `${AGENT_IDENTITY_PREFIX}${this.options.meetingId}`,
      name: this.options.displayName,
      ttl: '10m',
    });
    token.addGrant({
      roomJoin: true,
      room: this.options.roomName,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    });
    await room.connect(this.options.url, await token.toJwt(), { autoSubscribe: false, dynacast: false });

    const track = LocalAudioTrack.createAudioTrack('agent-voice', this.source);
    await room.localParticipant?.publishTrack(
      track,
      new TrackPublishOptions({ source: TrackSource.SOURCE_MICROPHONE }),
    );
    for (const p of room.remoteParticipants.values()) {
      join(p);
      for (const pub of p.trackPublications.values()) if (isMicrophone(pub)) pub.setSubscribed(true);
    }
  }

  sendData(data: Uint8Array, reliable: boolean, to?: string[]): void {
    this.room.localParticipant
      ?.publishData(data, { reliable, topic: TOPIC, ...(to ? { destination_identities: to } : {}) })
      .catch(this.onError);
  }

  async close(): Promise<void> {
    this.closing = true;
    for (const id of [...this.readers.keys()]) this.stopReading(id);
    await this.room.disconnect();
    await this.source.close();
  }

  listenClosely(id: string): void {
    this.closely.add(id);
    const track = this.tracks.get(id);
    if (track) this.readClosely(track, id);
  }

  private read(track: RemoteTrack, id: string, h: TransportHandlers): void {
    this.stopReading(id);
    this.tracks.set(id, track);
    this.follow(track, id, INPUT_RATE, (samples) => h.onAudio(id, samples));
    if (this.closely.has(id)) this.readClosely(track, id);
  }

  private readClosely(track: RemoteTrack, id: string): void {
    this.follow(track, `${id}#voice`, OUTPUT_RATE, (samples) => this.handlers?.onVoice?.(id, samples));
  }

  private follow(track: RemoteTrack, key: string, sampleRate: number, use: (samples: Int16Array) => void): void {
    const stream = new AudioStream(track, { sampleRate, numChannels: 1, frameSizeMs: 20 });
    const reader = stream.getReader() as ReadableStreamDefaultReader<AudioFrame>;
    this.readers.set(key, reader);
    void (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return;
          use(value.data);
        }
      } catch (e) {
        if (!this.closing) this.onError(e);
      }
    })();
  }

  private stopReading(id: string): void {
    this.tracks.delete(id);
    for (const key of [id, `${id}#voice`]) {
      const reader = this.readers.get(key);
      this.readers.delete(key);
      reader?.cancel().catch(() => {});
    }
  }
}
