'use client';

import { REACTIONS } from '@interject/contracts';
import {
  CaretUp,
  ClosedCaptioning,
  DotsThree,
  GearSix,
  HandPalm,
  Keyboard,
  Link as LinkIcon,
  Microphone,
  MicrophoneSlash,
  MonitorArrowUp,
  PhoneDisconnect,
  Smiley,
  Sparkle,
  VideoCamera,
  VideoCameraSlash,
} from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import type { Call, Person } from '@/lib/use-room';
import { Menu } from '../ui/Menu';
import { DeviceList } from './DeviceList';

interface Props {
  call: Call;
  me: Person | undefined;
  isHost: boolean;
  captionsOn: boolean;
  hasAgent: boolean;
  onCaptions: () => void;
  onCopyLink: () => void;
  onShortcuts: () => void;
  onSettings: () => void;
  onEffects: () => void;
  onEnd: () => void;
}

export function Dock(props: Props) {
  const { call, me, isHost, captionsOn, hasAgent, onCaptions, onCopyLink, onShortcuts, onSettings, onEffects, onEnd } =
    props;
  const [canShare, setCanShare] = useState(false);
  useEffect(() => setCanShare(Boolean(navigator.mediaDevices?.getDisplayMedia)), []);
  const micOn = me?.micOn ?? false;
  const cameraOn = Boolean(me?.camera);
  const sharing = Boolean(me?.screen);
  const handUp = me?.handUp ?? false;

  const captions = (
    <button
      type="button"
      className={captionsOn ? 'round on' : 'round'}
      aria-pressed={captionsOn}
      aria-label="Captions"
      title={hasAgent ? 'Captions (C)' : 'Captions need the AI in the call'}
      disabled={!hasAgent}
      onClick={onCaptions}
    >
      <ClosedCaptioning size={24} weight={captionsOn ? 'fill' : 'regular'} />
    </button>
  );

  return (
    <div className="dock" role="toolbar" aria-label="Call controls">
      <span className={micOn ? 'split' : 'split off'}>
        <button
          type="button"
          className="round"
          aria-label={micOn ? 'Mute' : 'Unmute'}
          title={micOn ? 'Mute (M)' : 'Unmute (M), or hold Space to talk'}
          onClick={() => call.setMic(!micOn)}
        >
          {micOn ? <Microphone size={24} weight="fill" /> : <MicrophoneSlash size={24} weight="fill" />}
        </button>
        <Menu
          label="Microphone and speaker"
          className="caret"
          place="up start"
          button={<CaretUp size={12} weight="bold" />}
        >
          <DeviceList kind="audioinput" />
          <DeviceList kind="audiooutput" />
        </Menu>
      </span>
      <span className={cameraOn ? 'split' : 'split off'}>
        <button
          type="button"
          className="round"
          aria-label={cameraOn ? 'Turn camera off' : 'Turn camera on'}
          title={cameraOn ? 'Turn camera off (V)' : 'Turn camera on (V)'}
          onClick={() => call.setCamera(!cameraOn)}
        >
          {cameraOn ? <VideoCamera size={24} weight="fill" /> : <VideoCameraSlash size={24} weight="fill" />}
        </button>
        <Menu label="Camera" className="caret" place="up start" button={<CaretUp size={12} weight="bold" />}>
          <DeviceList kind="videoinput" />
          <hr />
          <button type="button" onClick={onEffects}>
            <Sparkle size={18} /> Backgrounds and effects
          </button>
        </Menu>
      </span>
      {canShare && (
        <button
          type="button"
          className={sharing ? 'round on' : 'round'}
          aria-pressed={sharing}
          aria-label={sharing ? 'Stop sharing' : 'Share screen'}
          title={sharing ? 'Stop sharing' : 'Share screen (S)'}
          onClick={() => call.setScreen(!sharing)}
        >
          <MonitorArrowUp size={24} weight={sharing ? 'fill' : 'regular'} />
        </button>
      )}
      <button
        type="button"
        className={handUp ? 'round hand-on' : 'round'}
        aria-pressed={handUp}
        aria-label={handUp ? 'Lower hand' : 'Raise hand'}
        title={handUp ? 'Lower hand (H)' : 'Raise hand (H)'}
        onClick={() => call.raise(!handUp)}
      >
        <HandPalm size={24} weight={handUp ? 'fill' : 'regular'} />
      </button>
      <Menu label="React" className="round" place="up center reactions-menu" button={<Smiley size={24} />}>
        {REACTIONS.map((r) => (
          <button key={r} type="button" aria-label={`React with ${r}`} onClick={() => call.react(r)}>
            {r}
          </button>
        ))}
      </Menu>
      <span className="wide-only">{captions}</span>
      <Menu label="More" className="round" place="up center" button={<DotsThree size={26} weight="bold" />}>
        <button type="button" onClick={onCopyLink}>
          <LinkIcon size={18} /> Copy meeting link
        </button>
        <button type="button" onClick={onEffects}>
          <Sparkle size={18} /> Backgrounds and effects
        </button>
        <button type="button" onClick={onSettings}>
          <GearSix size={18} /> Settings
        </button>
        <button type="button" className="narrow-only" disabled={!hasAgent} onClick={onCaptions}>
          <ClosedCaptioning size={18} /> {captionsOn ? 'Hide captions' : 'Show captions'}
        </button>
        <button type="button" className="wide-only" onClick={onShortcuts}>
          <Keyboard size={18} /> Keyboard shortcuts <span className="end-key">?</span>
        </button>
      </Menu>
      {isHost ? (
        <Menu label="Leave" className="round leave" place="up end" button={<PhoneDisconnect size={24} weight="fill" />}>
          <button type="button" onClick={call.leave}>
            Leave
          </button>
          <button type="button" className="bad" onClick={onEnd}>
            End for everyone
          </button>
        </Menu>
      ) : (
        <button type="button" className="round leave" aria-label="Leave" title="Leave" onClick={call.leave}>
          <PhoneDisconnect size={24} weight="fill" />
        </button>
      )}
    </div>
  );
}
