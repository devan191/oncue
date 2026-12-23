'use client';

import {
  DotsThree,
  HandPalm,
  MicrophoneSlash,
  MonitorArrowUp,
  PushPin,
  PushPinSlash,
  UserMinus,
  WifiSlash,
} from '@phosphor-icons/react';
import type { Room, Track } from 'livekit-client';
import { useCallback, useEffect, useRef } from 'react';
import { AGENT_STATE } from '@/lib/agent-state';
import { useSettings } from '@/lib/settings';
import type { AgentState, Person } from '@/lib/use-room';
import { Avatar } from '../ui/Avatar';
import { Menu } from '../ui/Menu';
import { Pebble } from '../ui/Pebble';

export interface TileActions {
  onPin: (key: string | null) => void;
  /** Only for the host. */
  onMute?: ((p: Person) => void) | undefined;
  onRemove?: ((p: Person) => void) | undefined;
}

function Picture({ track, className }: { track: Track; className?: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    track.attach(el);
    return () => void track.detach(el);
  }, [track]);
  return <video ref={ref} autoPlay playsInline muted className={className} />;
}

function Pin({ id, pinned, onPin }: { id: string; pinned: boolean; onPin: TileActions['onPin'] }) {
  return (
    <button type="button" onClick={() => onPin(pinned ? null : id)}>
      {pinned ? <PushPinSlash size={18} /> : <PushPin size={18} />}
      {pinned ? 'Unpin' : 'Pin to the stage'}
    </button>
  );
}

export function PersonTile({
  person: p,
  pinned,
  onPin,
  onMute,
  onRemove,
}: { person: Person; pinned: boolean } & TileActions) {
  const { mirror } = useSettings();
  return (
    <article className={`tile tint-${p.slot % 6}${p.speaking && p.micOn ? ' speaking' : ''}`} aria-label={p.name}>
      {p.camera ? (
        <Picture track={p.camera} className={p.isMe && mirror ? 'mirror' : ''} />
      ) : (
        <Avatar name={p.name} photo={p.photo} slot={p.slot} size="calc(var(--tile) * 0.36)" />
      )}
      <footer className="tag">
        {p.handUp && <HandPalm size={16} weight="fill" className="tag-hand" aria-label="Hand raised" />}
        {!p.micOn && <MicrophoneSlash size={15} weight="fill" aria-label="Microphone off" />}
        {p.weak && <WifiSlash size={15} weight="bold" aria-label="Weak connection" />}
        <span>{p.isMe ? 'You' : p.name}</span>
      </footer>
      <div className="tile-menu">
        <Menu
          label={`Options for ${p.isMe ? 'you' : p.name}`}
          className="chip"
          button={<DotsThree size={22} weight="bold" />}
        >
          <Pin id={p.id} pinned={pinned} onPin={onPin} />
          {!p.isMe && onMute && p.micOn && (
            <button type="button" onClick={() => onMute(p)}>
              <MicrophoneSlash size={18} /> Mute
            </button>
          )}
          {!p.isMe && onRemove && (
            <button type="button" className="bad" onClick={() => onRemove(p)}>
              <UserMinus size={18} /> Remove from meeting
            </button>
          )}
        </Menu>
      </div>
    </article>
  );
}

export function ScreenTile({
  person,
  pinned,
  onPin,
}: {
  person: Person;
  pinned: boolean;
  onPin: TileActions['onPin'];
}) {
  if (!person.screen) return null;
  return (
    <article className="tile screen" aria-label={`${person.name}’s screen`}>
      <Picture track={person.screen} />
      <footer className="tag">
        <MonitorArrowUp size={16} weight="fill" />
        <span>{person.name}</span>
      </footer>
      <div className="tile-menu">
        <Menu label="Options for the shared screen" className="chip" button={<DotsThree size={22} weight="bold" />}>
          <Pin id={`screen:${person.id}`} pinned={pinned} onPin={onPin} />
        </Menu>
      </div>
    </article>
  );
}

/** Reads a participant's loudness straight from the call, for drawing. */
export function useLevel(room: Room | null, id: string) {
  return useCallback(() => Math.min(1, (room?.remoteParticipants.get(id)?.audioLevel ?? 0) * 2.4), [room, id]);
}

interface AgentTileProps {
  person: Person;
  room: Room | null;
  name: string;
  state: AgentState;
  hand: string;
  size?: number;
  pinned: boolean;
  onPin: TileActions['onPin'];
}

export function AgentTile({ person, room, name, state, hand, size = 200, pinned, onPin }: AgentTileProps) {
  const level = useLevel(room, person.id);
  const { label, mood } = AGENT_STATE[state];
  const speaking = state === 'speaking' || state === 'ducked';
  return (
    <article className={`tile nova-tile${speaking ? ' speaking' : ''}`} aria-label={`${name}, AI`}>
      <Pebble size={Math.round(Math.min(340, Math.max(56, size * 0.62)))} mood={mood} level={level} />
      <p className="nova-state" role="status">
        {label}
      </p>
      <footer className="tag">
        {hand && <HandPalm size={16} weight="fill" className="tag-hand" aria-label="Has something to say" />}
        <span>{name}</span>
        <abbr title="Artificial intelligence">AI</abbr>
      </footer>
      <div className="tile-menu">
        <Menu label={`Options for ${name}`} className="chip" button={<DotsThree size={22} weight="bold" />}>
          <Pin id={person.id} pinned={pinned} onPin={onPin} />
        </Menu>
      </div>
    </article>
  );
}
