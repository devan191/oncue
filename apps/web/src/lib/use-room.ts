'use client';

import {
  AGENT_IDENTITY_PREFIX,
  AgentMessage,
  type ClientMessage,
  decodeMessage,
  encodeMessage,
  type JoinAdmitted,
  PeerMessage,
  type REACTIONS,
  TOPIC,
} from '@interject/contracts';
import {
  ConnectionQuality,
  ConnectionState,
  DisconnectReason,
  type LocalAudioTrack,
  type LocalVideoTrack,
  type Participant,
  Room,
  RoomEvent,
  Track,
  TrackEvent,
} from 'livekit-client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cameraOptions, EffectsFailed, explain, micOptions, openCamera } from './devices';
import { applyLook } from './effects';
import { hidesRoom } from './effects/look';
import { changeSettings, getSettings, onSettings } from './settings';
import { play } from './sounds';

type Of<T extends AgentMessage['t']> = Extract<AgentMessage, { t: T }>;
export type Caption = Of<'caption'>;
export type Decision = Of<'decision'>;
export type AgentState = Of<'state'>['state'];
export type Reaction = (typeof REACTIONS)[number];
export type Command = ClientMessage['command'];

export interface Person {
  id: string;
  name: string;
  isAgent: boolean;
  isMe: boolean;
  micOn: boolean;
  camera: Track | null;
  screen: Track | null;
  speaking: boolean;
  weak: boolean;
  photo: string;
  title: string;
  pronouns: string;
  handUp: boolean;
  /** Fixed for the call, so colours do not shuffle when somebody leaves. */
  slot: number;
}
export interface Message {
  id: string;
  from: string;
  isMe: boolean;
  isAgent: boolean;
  isPrivate: boolean;
  text: string;
  at: number;
}
export interface Toast {
  id: number;
  text: string;
  from?: string;
  bad?: boolean;
  /** Not worth showing while the chat itself is open. */
  chat?: boolean;
}
export interface FloatingReaction {
  id: number;
  emoji: Reaction;
  name: string;
  left: number;
}

const isAgentId = (id: string) => id.startsWith(AGENT_IDENTITY_PREFIX);
const RELIABLE = { reliable: true, topic: TOPIC };
/** The news that somebody has joined and what they send take different ways, up to 0.1 seconds apart in tests. */
const NEWS_SPREADS_MS = 500;
const LONGEST_HOLD_MS = 5000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let counter = 0;

/**
 * Waits before asking for the camera again. A browser that lost its camera process usually has another within six
 * seconds, but not always. Before the last two, people are told.
 */
const CAMERA_RETRIES_MS = [300, 1000, 2000, 4000, 8000];
/** Asking again changes nothing about these. */
const isFinal = (e: Error) => e instanceof EffectsFailed || e.name === 'NotAllowedError';
const cameraProblem = (e: Error) => (e instanceof EffectsFailed ? e.message : explain(e, 'camera'));

const LEFT: Partial<Record<DisconnectReason, string>> = {
  [DisconnectReason.CLIENT_INITIATED]: 'You left the meeting',
  [DisconnectReason.ROOM_DELETED]: 'The host ended the meeting',
  [DisconnectReason.PARTICIPANT_REMOVED]: 'The host removed you from the meeting',
  [DisconnectReason.DUPLICATE_IDENTITY]: 'You joined from another tab or device',
};

export function useRoom(
  session: JoinAdmitted,
  start: { mic: boolean; camera: boolean },
  onLeft: (reason: string) => void,
) {
  const [room, setRoom] = useState<Room | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [connection, setConnection] = useState<ConnectionState>(ConnectionState.Connecting);
  const [needsTap, setNeedsTap] = useState(false);
  const [hands, setHands] = useState<ReadonlySet<string>>(new Set());
  const [messages, setMessages] = useState<Message[]>([]);
  const [reactions, setReactions] = useState<FloatingReaction[]>([]);
  const [toasts, setToasts] = useState<Toast[]>([]);

  const [agentState, setAgentState] = useState<AgentState>('idle');
  const [agentHand, setAgentHand] = useState('');
  const [captions, setCaptions] = useState<Caption[]>([]);
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [latency, setLatency] = useState<Of<'latency'> | null>(null);
  const [catchingUp, setCatchingUp] = useState(false);

  const slots = useRef(new Map<string, number>());
  const handUp = useRef(false);
  /** Done when the others know that this person is here. Whatever arrives before that is dropped, as from nobody. */
  const known = useRef<Promise<unknown>>(Promise.resolve());
  const latest = useRef({ onLeft, start });
  latest.current.onLeft = onLeft;

  const toast = useCallback((text: string, extra: Omit<Toast, 'id' | 'text'> = {}) => {
    const id = ++counter;
    setToasts((t) => [...t.filter((x) => x.text !== text), { id, text, ...extra }].slice(-3));
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), extra.bad ? 9000 : 5000);
  }, []);

  const float = useCallback((emoji: Reaction, name: string) => {
    const id = ++counter;
    setReactions((r) => [...r, { id, emoji, name, left: 8 + Math.random() * 20 }].slice(-24));
    setTimeout(() => setReactions((r) => r.filter((x) => x.id !== id)), 4200);
  }, []);

  /** Camera changes wait for each other, so quick clicks cannot leave it on by accident. */
  const cameraQueue = useRef<Promise<unknown>>(Promise.resolve());
  const switchCamera = useCallback(
    (room: Room, on: boolean, patient = false) => {
      const me = room.localParticipant;
      const current = () => me.getTrackPublication(Track.Source.Camera)?.track as LocalVideoTrack | undefined;
      const inTurn = (change: () => Promise<void>) => {
        const next = cameraQueue.current.then(change);
        cameraQueue.current = next.catch(() => {});
        return next;
      };

      /** False if the call was gone, or being reconnected, once the camera was open. */
      const start = async (): Promise<boolean> => {
        // Opened with its effects running, and only then sent: nobody sees the room behind it first.
        const track = await openCamera();
        if (room.state !== ConnectionState.Connected) {
          track.stop();
          return false;
        }
        // Nothing here ever mutes a camera. LiveKit does, when it broke down and could not be restarted at once.
        track.once(TrackEvent.Muted, () => void inTurn(() => bringBack(track)));
        try {
          await me.publishTrack(track, { source: Track.Source.Camera });
        } catch (e) {
          track.stop();
          throw e;
        }
        return true;
      };

      /** Asks until the camera is on. Null if there was no call left to turn it on in. */
      const tryFor = async (waits: readonly number[], notice = ''): Promise<'on' | Error | null> => {
        let problem: Error | null = null;
        for (const [i, wait] of waits.entries()) {
          if (notice && i === waits.length - 2) toast(notice, { bad: true });
          if (wait) await new Promise((r) => setTimeout(r, wait));
          if (room.state === ConnectionState.Disconnected) return null;
          if (room.state !== ConnectionState.Connected) continue;
          try {
            if (await start()) return 'on';
          } catch (e) {
            problem = e as Error;
            if (isFinal(problem)) break;
          }
        }
        return room.state === ConnectionState.Disconnected ? null : problem;
      };

      const bringBack = async (lost: LocalVideoTrack) => {
        if (current() !== lost) return;
        // Left in the call, the dead one would keep the camera button from opening another.
        await me.unpublishTrack(lost, true);
        const result = await tryFor(CAMERA_RETRIES_MS, 'Your camera stopped. Trying to open it again.');
        if (result === 'on') toast('Your camera stopped for a moment. It is back.');
        else if (result)
          toast(
            isFinal(result)
              ? cameraProblem(result)
              : 'Your camera stopped and could not be opened again. Check it, then turn it on.',
            { bad: true },
          );
      };

      return inTurn(async () => {
        const old = current();
        if (!on) {
          if (old) await me.unpublishTrack(old, true);
          return;
        }
        if (old || room.state !== ConnectionState.Connected) return;
        const result = patient
          ? await tryFor([0, ...CAMERA_RETRIES_MS], 'Your camera is not ready yet. Trying again.')
          : await tryFor([0]);
        if (result && result !== 'on') toast(cameraProblem(result), { bad: true });
      });
    },
    [toast],
  );

  useEffect(() => {
    const { start } = latest.current;
    const settings = getSettings();
    const room = new Room({
      // Ask for the size each tile needs, and pause pictures nobody can see.
      adaptiveStream: true,
      dynacast: true,
      audioCaptureDefaults: micOptions(settings),
      videoCaptureDefaults: cameraOptions(settings),
      ...(settings.speakerId ? { audioOutput: { deviceId: settings.speakerId } } : {}),
      publishDefaults: { dtx: true, red: true, simulcast: true },
    });
    setRoom(room);
    let active = true;
    const sinks = new Map<string, HTMLMediaElement>();
    known.current = Promise.race([
      room.localParticipant.waitUntilActive().then(() => sleep(NEWS_SPREADS_MS)),
      new Promise<void>((r) => room.once(RoomEvent.Connected, () => r())).then(() => sleep(LONGEST_HOLD_MS)),
    ]);

    const refresh = () => {
      if (!active) return;
      const all: Participant[] = [room.localParticipant, ...room.remoteParticipants.values()];
      setPeople(
        all
          .filter((p) => p.identity)
          .map((p): Person => {
            const isAgent = isAgentId(p.identity);
            if (!isAgent && !slots.current.has(p.identity)) slots.current.set(p.identity, slots.current.size);
            const live = (source: Track.Source) => {
              const pub = p.getTrackPublication(source);
              return pub?.track && !pub.isMuted ? pub.track : null;
            };
            return {
              id: p.identity,
              name: p.name || 'Guest',
              isAgent,
              isMe: p === room.localParticipant,
              micOn: p.isMicrophoneEnabled,
              camera: live(Track.Source.Camera),
              screen: live(Track.Source.ScreenShare),
              speaking: p.isSpeaking,
              weak: p.connectionQuality === ConnectionQuality.Poor || p.connectionQuality === ConnectionQuality.Lost,
              handUp: false,
              // Set by our server when somebody joins with an account.
              photo: p.attributes.photo?.startsWith('/api/') ? p.attributes.photo : '',
              title: p.attributes.title ?? '',
              pronouns: p.attributes.pronouns ?? '',
              slot: slots.current.get(p.identity) ?? 0,
            };
          })
          // Nova goes last, so people keep their places when it comes and goes.
          .sort((a, b) => Number(a.isAgent) - Number(b.isAgent) || a.slot - b.slot),
      );
    };

    const setHand = (id: string, up: boolean) =>
      setHands((h) => {
        if (h.has(id) === up) return h;
        const next = new Set(h);
        if (up) next.add(id);
        else next.delete(id);
        return next;
      });

    const fromAgent = (m: AgentMessage, name: string) => {
      switch (m.t) {
        case 'state':
          return setAgentState(m.state);
        case 'hand':
          return setAgentHand(m.raised ? m.reason : '');
        case 'latency':
          return setLatency(m);
        case 'decision':
          return setDecisions((d) => [m, ...d].slice(0, 80));
        case 'notice':
          return toast(m.text, { bad: m.level === 'warning' });
        case 'chat':
          if (m.private) setCatchingUp(false);
          setMessages((all) =>
            [
              ...all,
              { id: m.id, from: name, isMe: false, isAgent: true, isPrivate: m.private, text: m.text, at: Date.now() },
            ].slice(-300),
          );
          // A title and its address on two lines: links are for the chat itself.
          toast(m.text.replace(/\n[^\n]*\nhttps?:\/\/\S+/g, '').trim(), { from: name, chat: true });
          return play('message');
        case 'caption':
          return setCaptions((c) => {
            const i = c.findIndex((x) => x.id === m.id);
            // Unreliable captions can arrive after the final one.
            if (i >= 0 && c[i]?.final && !m.final) return c;
            const next = i >= 0 ? c.with(i, m) : [...c, m];
            return next.filter((x) => x.text || !x.final).slice(-200);
          });
      }
    };

    const fromPeer = (m: PeerMessage, p: Participant) => {
      const name = p.name || 'Guest';
      if (m.t === 'reaction') float(m.emoji, name);
      else if (m.t === 'raise') {
        setHand(p.identity, m.raised);
        if (m.raised) {
          toast('raised a hand', { from: name });
          play('hand');
        }
      } else {
        setMessages((all) =>
          [
            ...all,
            {
              id: `${p.identity}:${m.id}`,
              from: name,
              isMe: false,
              isAgent: false,
              isPrivate: false,
              text: m.text,
              at: Date.now(),
            },
          ].slice(-300),
        );
        toast(m.text, { from: name, chat: true });
        play('message');
      }
    };

    room
      .on(RoomEvent.TrackSubscribed, (track) => {
        if (track.kind !== Track.Kind.Audio) return;
        const el = track.attach();
        el.hidden = true;
        document.body.append(el);
        sinks.set(track.sid ?? '', el);
      })
      .on(RoomEvent.TrackUnsubscribed, (track) => {
        if (track.kind === Track.Kind.Audio) for (const el of track.detach()) el.remove();
      })
      .on(RoomEvent.AudioPlaybackStatusChanged, () => setNeedsTap(!room.canPlaybackAudio))
      .on(RoomEvent.ConnectionStateChanged, (s) => active && setConnection(s))
      .on(RoomEvent.ParticipantConnected, (p) => {
        play('join');
        toast('joined', { from: p.name || 'Guest' });
        // Data only reaches people who are here, so tell newcomers about a hand that is already up.
        if (handUp.current) {
          const data = encodeMessage({ t: 'raise', raised: true });
          void room.localParticipant.publishData(data, { ...RELIABLE, destinationIdentities: [p.identity] });
        }
      })
      .on(RoomEvent.ParticipantDisconnected, (p) => {
        play('leave');
        toast('left', { from: p.name || 'Guest' });
        setHand(p.identity, false);
        if (!isAgentId(p.identity)) return;
        setAgentState('idle');
        setAgentHand('');
        setCatchingUp(false);
      })
      .on(RoomEvent.Disconnected, (reason) => {
        if (active) latest.current.onLeft((reason && LEFT[reason]) || 'The connection was lost');
      })
      .on(RoomEvent.MediaDevicesError, (e) => toast(explain(e, 'microphone'), { bad: true }))
      .on(RoomEvent.DataReceived, (data, from, _kind, topic) => {
        if (topic !== TOPIC || !from) return;
        // Anyone in the room can send data. Only the server can hand out the agent's identity.
        if (isAgentId(from.identity)) {
          const m = decodeMessage(AgentMessage, data);
          if (m) fromAgent(m, (from.name || 'Nova').replace(/ \(AI.*\)$/, ''));
        } else {
          const m = decodeMessage(PeerMessage, data);
          if (m) fromPeer(m, from);
        }
      });
    for (const e of [
      RoomEvent.Connected,
      RoomEvent.Reconnected,
      RoomEvent.ParticipantConnected,
      RoomEvent.ParticipantDisconnected,
      RoomEvent.ActiveSpeakersChanged,
      RoomEvent.ConnectionQualityChanged,
      RoomEvent.TrackMuted,
      RoomEvent.TrackUnmuted,
      RoomEvent.TrackPublished,
      RoomEvent.TrackUnpublished,
      RoomEvent.TrackSubscribed,
      RoomEvent.TrackUnsubscribed,
      RoomEvent.LocalTrackPublished,
      RoomEvent.LocalTrackUnpublished,
    ] as const)
      room.on(e, refresh);

    // React mounts twice in development. Waiting one turn means the first, discarded mount never connects.
    const connect = setTimeout(async () => {
      try {
        await room.connect(session.url, session.token);
      } catch {
        if (active) latest.current.onLeft('Could not connect to the meeting');
        return;
      }
      if (!active) return;
      refresh();
      setNeedsTap(!room.canPlaybackAudio);
      const me = room.localParticipant;
      // Each on its own and both at once: a missing camera does not cost you your microphone, and a microphone
      // that takes seconds to start does not keep your picture away. Errors become toasts.
      await Promise.all([
        start.mic && me.setMicrophoneEnabled(true).catch(() => {}),
        // The camera was closed a moment ago, before the call. Some browsers cannot open it again right away.
        start.camera && switchCamera(room, true, true),
      ]);
      refresh();
    }, 0);

    // Settings can be changed during the call, and take effect at once.
    const stopListening = onSettings((now, before) => {
      const camera = room.localParticipant.getTrackPublication(Track.Source.Camera)?.track as
        | LocalVideoTrack
        | undefined;
      const mic = room.localParticipant.getTrackPublication(Track.Source.Microphone)?.track as
        | LocalAudioTrack
        | undefined;
      if (now.speakerId !== before.speakerId) {
        void room.switchActiveDevice('audiooutput', now.speakerId || 'default').catch(() => {});
      }
      if (camera && (now.cameraId !== before.cameraId || now.quality !== before.quality)) {
        camera.restartTrack(cameraOptions(now)).catch((e: Error) => toast(explain(e, 'camera'), { bad: true }));
      }
      if (
        now.micId !== before.micId ||
        now.noiseSuppression !== before.noiseSuppression ||
        now.autoGain !== before.autoGain
      ) {
        room.options.audioCaptureDefaults = micOptions(now);
        if (mic && !mic.isMuted) {
          mic.restartTrack(micOptions(now)).catch((e: Error) => toast(explain(e, 'microphone'), { bad: true }));
        } else if (mic) {
          // Opened again on unmuting. Restarting it now could let sound through while muted.
          void room.localParticipant.unpublishTrack(mic, true);
        }
      }
      if (camera && now.look !== before.look) {
        applyLook(camera, now.look).catch(() => {
          if (hidesRoom(now.look)) void switchCamera(room, false);
          toast('Video effects could not start on this computer.', { bad: true });
        });
      }
    });

    return () => {
      active = false;
      clearTimeout(connect);
      stopListening();
      for (const el of sinks.values()) el.remove();
      void room.disconnect();
      room.removeAllListeners();
    };
  }, [session, toast, float, switchCamera]);

  const me = room?.localParticipant;
  const send = useCallback(
    (m: PeerMessage | ClientMessage) =>
      void known.current
        .then(() => me?.publishData(encodeMessage(m), RELIABLE))
        .catch(() => {
          if (m.t === 'chat') toast('Your message could not be sent. Check your connection.', { bad: true });
        }),
    [me, toast],
  );

  const actions = useMemo(
    () => ({
      setMic: async (on: boolean) => {
        await me?.setMicrophoneEnabled(on).catch(() => {});
      },
      setCamera: async (on: boolean) => {
        if (room) await switchCamera(room, on);
      },
      setScreen: async (on: boolean) => {
        // Rejecting the browser's picker is a choice, not an error.
        await me
          ?.setScreenShareEnabled(on, { audio: true, contentHint: 'detail', selfBrowserSurface: 'exclude' })
          .catch(() => {});
      },
      setDevice: (kind: MediaDeviceKind, id: string) => {
        const key = ({ audioinput: 'micId', videoinput: 'cameraId', audiooutput: 'speakerId' } as const)[kind];
        changeSettings({ [key]: id });
      },
      react: (emoji: Reaction) => {
        send({ t: 'reaction', emoji });
        float(emoji, 'You');
      },
      raise: (raised: boolean) => {
        if (!me) return;
        handUp.current = raised;
        send({ t: 'raise', raised });
        setHands((h) => {
          const next = new Set(h);
          if (raised) next.add(me.identity);
          else next.delete(me.identity);
          return next;
        });
      },
      say: (text: string) => {
        const clean = text.trim().slice(0, 2000);
        if (!clean || !me) return;
        const id = crypto.randomUUID();
        send({ t: 'chat', id, text: clean });
        setMessages((all) => [
          ...all,
          { id, from: 'You', isMe: true, isAgent: false, isPrivate: false, text: clean, at: Date.now() },
        ]);
      },
      command: (command: Command) => {
        send({ t: 'command', command });
        if (command === 'catch_up') {
          setCatchingUp(true);
          setTimeout(() => setCatchingUp(false), 15_000);
        }
      },
      leave: () => void room?.disconnect(),
      startAudio: () => void room?.startAudio(),
    }),
    [room, me, send, float, switchCamera],
  );

  return {
    ...actions,
    room,
    people: people.map((p) => ({ ...p, handUp: hands.has(p.id) })),
    connection,
    needsTap,
    messages,
    reactions,
    toasts,
    toast,
    myCamera: (me?.getTrackPublication(Track.Source.Camera)?.track as LocalVideoTrack | undefined) ?? null,
    agentState,
    agentHand,
    captions,
    decisions,
    latency,
    catchingUp,
  };
}

export type Call = ReturnType<typeof useRoom>;
