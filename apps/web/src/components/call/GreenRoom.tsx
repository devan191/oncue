'use client';

import type { MeetingLobby } from '@interject/contracts';
import {
  CaretDown,
  CaretLeft,
  Eye,
  GearSix,
  Microphone,
  MicrophoneSlash,
  Sparkle,
  SpeakerHigh,
  VideoCamera,
  VideoCameraSlash,
} from '@phosphor-icons/react';
import { type FormEvent, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { deviceLabel, useCamera, useDevices, useMicrophone } from '@/lib/devices';
import { compare } from '@/lib/effects';
import { isPlain } from '@/lib/effects/look';
import { whenIdle } from '@/lib/later';
import { load, save } from '@/lib/prefs';
import { useSettings } from '@/lib/settings';
import { play } from '@/lib/sounds';
import { day, time } from '@/lib/voices';
import { Effects, preloadSettings, QuickSettings } from '../settings/later';
import { Avatar } from '../ui/Avatar';
import { Field } from '../ui/Field';
import { Menu } from '../ui/Menu';
import { Pebble } from '../ui/Pebble';
import { Sheet } from '../ui/Sheet';
import { DeviceList } from './DeviceList';

export interface Start {
  mic: boolean;
  camera: boolean;
}
interface Props {
  lobby: MeetingLobby;
  start: Start;
  waiting: boolean;
  error: string;
  onStart: (s: Start) => void;
  onJoin: (name: string) => void;
  onCancel: () => void;
}

export function GreenRoom({ lobby, start, waiting, error, onStart, onJoin, onCancel }: Props) {
  const [name, setName] = useState('');
  const [me, setMe] = useState<{ photo: string | null } | null>(null);
  const [effects, setEffects] = useState(false);
  const [settings, setSettings] = useState(false);
  const [comparing, setComparing] = useState(false);
  const { mirror, look } = useSettings();
  const camera = useCamera(start.camera);
  const mic = useMicrophone(start.mic);

  useEffect(() => {
    setName(load('name', ''));
    api.me().then(
      (u) => {
        if (!u) return;
        setName(u.name);
        setMe(u);
      },
      () => {},
    );
  }, []);

  useEffect(() => whenIdle(preloadSettings), []);

  const showOriginal = (on: boolean) => {
    setComparing(on);
    compare(camera.track, on);
  };
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!me) save('name', name.trim());
    onJoin(name);
  }
  const problem = camera.problem || mic.problem;

  return (
    <div className="green">
      <div className="green-main">
        <section className="preview" aria-label="Your camera">
          {start.camera && !camera.problem ? (
            <video
              ref={camera.video}
              autoPlay
              playsInline
              muted
              className={mirror ? 'mirror' : ''}
              hidden={!camera.track}
            />
          ) : (
            <Avatar name={name || '?'} photo={me?.photo} size="7rem" />
          )}
          {camera.busy && (
            <span className="preview-busy" role="status">
              <span className="spinner" /> Getting your camera ready
            </span>
          )}
          {camera.track && !isPlain(look) && (
            <button
              type="button"
              className="preview-compare"
              aria-pressed={comparing}
              onPointerDown={() => showOriginal(true)}
              onPointerUp={() => showOriginal(false)}
              onPointerLeave={() => comparing && showOriginal(false)}
              onKeyDown={(e) => e.key === ' ' && !e.repeat && showOriginal(true)}
              onKeyUp={() => showOriginal(false)}
            >
              <Eye size={16} weight="fill" /> {comparing ? 'Without effects' : 'Hold to compare'}
            </button>
          )}
          <div className="preview-tools">
            <span className={start.mic ? 'split' : 'split off'}>
              <button
                type="button"
                className="round"
                aria-pressed={start.mic}
                aria-label={start.mic ? 'Turn microphone off' : 'Turn microphone on'}
                onClick={() => onStart({ ...start, mic: !start.mic })}
              >
                <span ref={mic.meter} className="level" />
                {start.mic ? <Microphone size={22} weight="fill" /> : <MicrophoneSlash size={22} weight="fill" />}
              </button>
            </span>
            <span className={start.camera ? 'split' : 'split off'}>
              <button
                type="button"
                className="round"
                aria-pressed={start.camera}
                aria-label={start.camera ? 'Turn camera off' : 'Turn camera on'}
                onClick={() => onStart({ ...start, camera: !start.camera })}
              >
                {start.camera ? <VideoCamera size={22} weight="fill" /> : <VideoCameraSlash size={22} weight="fill" />}
              </button>
            </span>
            <span className="split">
              <button
                type="button"
                className={effects ? 'round on' : 'round'}
                aria-pressed={effects}
                aria-label="Backgrounds and effects"
                title="Backgrounds and effects"
                disabled={!start.camera}
                onClick={() => setEffects(!effects)}
              >
                <Sparkle size={23} weight={effects || !isPlain(look) ? 'fill' : 'regular'} />
              </button>
            </span>
          </div>
        </section>
        <div className="green-devices">
          <DevicePill kind="audioinput" refresh={mic.track} />
          <DevicePill kind="audiooutput" refresh={mic.track} />
          <DevicePill kind="videoinput" refresh={camera.track} />
          <button
            type="button"
            className="icon-btn"
            aria-label="Settings"
            title="Settings"
            onClick={() => setSettings(true)}
          >
            <GearSix size={20} />
          </button>
        </div>
      </div>

      {effects && start.camera ? (
        <section className="green-side effects-side" aria-label="Backgrounds and effects">
          <button type="button" className="back link" onClick={() => setEffects(false)}>
            <CaretLeft size={14} weight="bold" /> Back to joining
          </button>
          <h2>Backgrounds and effects</h2>
          <Effects track={camera.track} />
        </section>
      ) : (
        <form className="green-side stack" onSubmit={submit} noValidate>
          <div className="stack-sm">
            <h1>{lobby.title}</h1>
            <p className="soft">
              Hosted by {lobby.hostName}
              {lobby.scheduledFor && `. ${day(lobby.scheduledFor)} at ${time(lobby.scheduledFor)}`}
            </p>
            <p className="here">{whoIsHere(lobby.present)}</p>
          </div>
          {waiting ? (
            <div className="stack" role="status">
              <p className="row" style={{ flexWrap: 'nowrap' }}>
                <span className="spinner" /> Waiting for {lobby.hostName} to let you in
              </p>
              <button type="button" className="btn" onClick={onCancel}>
                Cancel
              </button>
            </div>
          ) : (
            <>
              {!me && (
                <Field
                  label="Your name"
                  name="name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={60}
                  autoComplete="name"
                  error={error}
                />
              )}
              {me && error && (
                <p className="problem" role="alert">
                  {error}
                </p>
              )}
              {problem && <p className="notice bad">{problem} You can also join without it.</p>}
              <button type="submit" className="btn primary large" style={{ width: '100%' }}>
                {lobby.waitingRoom && !lobby.isHost ? 'Ask to join' : 'Join'}
              </button>
            </>
          )}
          {lobby.agentName && (
            <div className="ai-note">
              <Pebble size={44} />
              <p className="small">
                <b>
                  {lobby.agentName} is an AI{lobby.representing ? ` standing in for ${lobby.representing}` : ''}.
                </b>{' '}
                While it is here, what people say and write is sent to AI services, and the host keeps a transcript.
              </p>
            </div>
          )}
        </form>
      )}

      <Sheet title="Settings" open={settings} onClose={() => setSettings(false)}>
        <QuickSettings
          inCall={false}
          onEffects={() => {
            setSettings(false);
            onStart({ ...start, camera: true });
            setEffects(true);
          }}
        />
      </Sheet>
    </div>
  );
}

const PILL = {
  audioinput: { icon: Microphone, label: 'Microphone', key: 'micId' },
  audiooutput: { icon: SpeakerHigh, label: 'Speaker', key: 'speakerId' },
  videoinput: { icon: VideoCamera, label: 'Camera', key: 'cameraId' },
} as const;

/** Says which device is in use, so a wrong one is noticed before the call and not by the others. */
function DevicePill({ kind, refresh }: { kind: MediaDeviceKind; refresh: unknown }) {
  const { icon: Icon, label, key } = PILL[kind];
  const devices = useDevices(kind, refresh);
  const settings = useSettings();
  const chosen = devices.find((d) => d.deviceId === settings[key]) ?? devices[0];
  if (kind === 'audiooutput' && !chosen) {
    return (
      <button type="button" className="device-pill" onClick={() => play('test')}>
        <Icon size={16} /> <span>Test speaker</span>
      </button>
    );
  }
  return (
    <Menu
      label={`Choose a ${label.toLowerCase()}`}
      className="device-pill"
      place="up start"
      button={
        <>
          <Icon size={16} />
          <span>{chosen ? deviceLabel(chosen, label) : `No ${label.toLowerCase()}`}</span>
          <CaretDown size={11} weight="bold" />
        </>
      }
    >
      <DeviceList kind={kind} />
      {kind === 'audiooutput' && (
        <>
          <hr />
          <button type="button" onClick={() => play('test')}>
            <span className="tick" /> Play a test sound
          </button>
        </>
      )}
    </Menu>
  );
}

function whoIsHere({ count, names }: MeetingLobby['present']): string {
  if (count === 0) return 'Nobody else is here yet.';
  if (names.length === 0) return count === 1 ? 'One person is here.' : `${count} people are here.`;
  const shown = names.slice(0, 3);
  const rest = count - shown.length;
  const list = rest > 0 ? [...shown, `${rest} more`] : shown;
  const text = list.length === 1 ? list[0] : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`;
  return `${text} ${count === 1 ? 'is' : 'are'} here.`;
}
