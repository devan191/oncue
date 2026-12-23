import { AGENT_IDENTITY_PREFIX } from '@interject/contracts';
import { AccessToken, RoomServiceClient, TrackSource } from 'livekit-server-sdk';
import type { Env } from './env.ts';

export const roomName = (meetingId: string) => `meeting_${meetingId}`;

export interface JoinInput {
  meetingId: string;
  identity: string;
  name: string;
  /** Shown to the others: picture, job title, pronouns. */
  attributes?: Record<string, string>;
}

export interface MediaServer {
  joinToken(input: JoinInput): Promise<string>;
  /** Names of the people in the call. Agents are left out. */
  whoIsHere(meetingId: string): Promise<string[]>;
  closeRoom(meetingId: string): Promise<void>;
  removePerson(meetingId: string, identity: string): Promise<void>;
  /** Mutes a microphone. Nobody can unmute somebody else. */
  mutePerson(meetingId: string, identity: string): Promise<void>;
}

export class LiveKitMedia implements MediaServer {
  private readonly rooms: RoomServiceClient;
  constructor(private readonly env: Env) {
    this.rooms = new RoomServiceClient(
      env.LIVEKIT_URL.replace(/^ws/, 'http'),
      env.LIVEKIT_API_KEY,
      env.LIVEKIT_API_SECRET,
    );
  }

  async joinToken({ meetingId, identity, name, attributes }: JoinInput) {
    const token = new AccessToken(this.env.LIVEKIT_API_KEY, this.env.LIVEKIT_API_SECRET, {
      identity,
      name,
      ...(attributes ? { attributes } : {}),
      // Only has to survive until the first connection; LiveKit refreshes it after that.
      ttl: '10m',
    });
    token.addGrant({
      roomJoin: true,
      room: roomName(meetingId),
      canSubscribe: true,
      canPublish: true,
      canPublishSources: [
        TrackSource.MICROPHONE,
        TrackSource.CAMERA,
        TrackSource.SCREEN_SHARE,
        TrackSource.SCREEN_SHARE_AUDIO,
      ],
      canPublishData: true,
      // Names and identities come from this server and cannot be changed from the browser.
      canUpdateOwnMetadata: false,
    });
    return token.toJwt();
  }

  async whoIsHere(meetingId: string) {
    let names: string[] = [];
    await ifPresent(async () => {
      const people = await this.rooms.listParticipants(roomName(meetingId));
      names = people.filter((p) => !p.identity.startsWith(AGENT_IDENTITY_PREFIX)).map((p) => p.name || 'Guest');
    });
    return names;
  }

  async closeRoom(meetingId: string) {
    await ifPresent(() => this.rooms.deleteRoom(roomName(meetingId)));
  }

  async removePerson(meetingId: string, identity: string) {
    await ifPresent(() => this.rooms.removeParticipant(roomName(meetingId), identity));
  }

  async mutePerson(meetingId: string, identity: string) {
    await ifPresent(async () => {
      const room = roomName(meetingId);
      const { tracks } = await this.rooms.getParticipant(room, identity);
      for (const t of tracks) {
        if (t.source === TrackSource.MICROPHONE && !t.muted)
          await this.rooms.mutePublishedTrack(room, identity, t.sid, true);
      }
    });
  }
}

/** The room or the person may be gone by the time the request arrives, which is what was wanted. */
async function ifPresent(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (e) {
    if ((e as { status?: number }).status !== 404) throw e;
  }
}
