'use client';

import { CaretUpDown, Microphone, Sparkle, SpeakerHigh, Stop } from '@phosphor-icons/react';
import type { LocalAudioTrack, LocalVideoTrack } from 'livekit-client';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { deviceLabel, useCamera, useDevices, useMicrophone } from '@/lib/devices';
import { useOutline } from '@/lib/effects/finder';
import { changeSettings, getSettings, QUALITY, type Quality, type Settings, useSettings } from '@/lib/settings';
import { play } from '@/lib/sounds';
import { Switch } from '../ui/Field';
import { Segments } from '../ui/Segments';
import { Effects } from './later';

/** A label with a choice on the right, as in the system settings. */
export function Choice<T extends string>({
  label,
  name,
  hint,
  value,
  options,
  onChange,
  children,
}: {
  label: string;
  /** For screen readers, where the label alone would be vague. */
  name?: string;
  hint?: string;
  value: T;
  options: ReadonlyArray<{ id: T; label: string }>;
  onChange: (v: T) => void;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <div className="set-row">
      <label htmlFor={id}>
        <b>{label}</b>
        {hint && <small>{hint}</small>}
      </label>
      <span className="set-value">
        <span className="popup">
          <select id={id} aria-label={name} value={value} onChange={(e) => onChange(e.target.value as T)}>
            {options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
          <CaretUpDown size={14} weight="bold" aria-hidden="true" />
        </span>
        {children}
      </span>
    </div>
  );
}

const KINDS = {
  videoinput: { key: 'cameraId', label: 'Camera' },
  audioinput: { key: 'micId', label: 'Microphone' },
  audiooutput: { key: 'speakerId', label: 'Speaker' },
} as const;

function DeviceChoice({ kind, refresh, children }: { kind: MediaDeviceKind; refresh?: unknown; children?: ReactNode }) {
  const devices = useDevices(kind, refresh);
  const settings = useSettings();
  const { key, label } = KINDS[kind];
  if (devices.length === 0 && kind === 'audiooutput') {
    return (
      <div className="set-row">
        <span>
          <b>Device</b>
          <small>This browser uses the speaker chosen in your system.</small>
        </span>
        {children}
      </div>
    );
  }
  const chosen = devices.find((d) => d.deviceId === settings[key]) ?? devices[0];
  return (
    <Choice
      label="Device"
      name={label}
      value={chosen?.deviceId ?? ''}
      options={
        devices.length
          ? devices.map((d) => ({ id: d.deviceId, label: deviceLabel(d, label) }))
          : [{ id: '', label: 'None found' }]
      }
      onChange={(id) => changeSettings({ [key]: id })}
    >
      {children}
    </Choice>
  );
}

const toggle = (key: keyof Settings) => (e: { target: { checked: boolean } }) =>
  changeSettings({ [key]: e.target.checked });

export function GeneralSettings() {
  const s = useSettings();
  return (
    <>
      <section className="card">
        <h2>Appearance</h2>
        <div className="themes">
          {(['light', 'dark', 'system'] as const).map((t) => (
            <label key={t} className="theme">
              <input type="radio" name="theme" checked={s.theme === t} onChange={() => changeSettings({ theme: t })} />
              <span className={`theme-picture ${t}`} aria-hidden="true">
                <i />
                <i />
              </span>
              {{ light: 'Light', dark: 'Dark', system: 'Auto' }[t]}
            </label>
          ))}
        </div>
      </section>
      <section className="card">
        <h2>Captions</h2>
        <div className="rows">
          <Switch
            label="Show captions"
            hint="What people say, as text under the pictures."
            checked={s.captions}
            onChange={toggle('captions')}
          />
          <div className="set-row">
            <b>Size</b>
            <span className="set-value narrow">
              <Segments
                label="Caption size"
                value={s.captionSize}
                options={[
                  { id: 'small', label: 'Small' },
                  { id: 'medium', label: 'Medium' },
                  { id: 'large', label: 'Large' },
                ]}
                onChange={(captionSize) => changeSettings({ captionSize })}
              />
            </span>
          </div>
        </div>
      </section>
      <section className="card">
        <h2>In a call</h2>
        <div className="rows">
          <Switch
            label="Sounds"
            hint="When people come and go, raise a hand or write."
            checked={s.sounds}
            onChange={toggle('sounds')}
          />
          <Switch
            label="Hold Space to talk"
            hint="While you are muted."
            checked={s.spaceToTalk}
            onChange={toggle('spaceToTalk')}
          />
        </div>
      </section>
    </>
  );
}

const qualities = (Object.keys(QUALITY) as Quality[]).map((id) => ({ id, label: QUALITY[id].label }));

export function VideoRows({ refresh }: { refresh?: unknown }) {
  const s = useSettings();
  return (
    <div className="rows">
      <DeviceChoice kind="videoinput" refresh={refresh} />
      <Choice
        label="Quality"
        hint="Lowered by itself when the connection is slow."
        value={s.quality}
        options={qualities}
        onChange={(quality) => changeSettings({ quality })}
      />
      <Switch
        label="Mirror my video"
        hint="Only for you. Others see you the right way round."
        checked={s.mirror}
        onChange={toggle('mirror')}
      />
      <Switch label="Hide my own picture in calls" checked={s.hideSelf} onChange={toggle('hideSelf')} />
      <Switch label="Join with my camera off" checked={s.joinCameraOff} onChange={toggle('joinCameraOff')} />
    </div>
  );
}

export function Preview({
  children,
  on = true,
}: {
  children: (track: LocalVideoTrack | null) => ReactNode;
  on?: boolean;
}) {
  const { video, track, problem, busy } = useCamera(on);
  const { mirror } = useSettings();
  return (
    <>
      <section className="preview" aria-label="Your camera">
        <video ref={video} autoPlay playsInline muted className={mirror ? 'mirror' : ''} hidden={!track} />
        {problem && <p className="preview-note">{problem}</p>}
        {busy && !problem && <span className="spinner" />}
      </section>
      {children(track)}
    </>
  );
}

function Outline() {
  const { outline } = useSettings();
  const now = useOutline();
  return (
    <div className="set-row wide">
      <span>
        <b>Outline</b>
        <small>
          How carefully you are cut out of the picture. {now === 'fine' && 'Right now: fine, down to single hairs.'}
          {now === 'light' && 'Right now: light, which suits this computer.'}
          {now === 'trying' && 'Trying out what this computer can do…'}
        </small>
      </span>
      <span className="set-value narrow">
        <Segments
          label="Outline"
          value={outline}
          options={[
            { id: 'auto', label: 'Auto' },
            { id: 'fine', label: 'Fine' },
            { id: 'light', label: 'Light' },
          ]}
          onChange={(v) => changeSettings({ outline: v })}
        />
      </span>
    </div>
  );
}

/** The settings page has room for the camera next to what changes it. */
export function VideoSettings() {
  return (
    <Preview>
      {(track) => (
        <>
          <section className="card">
            <h2>Backgrounds and effects</h2>
            <Effects track={track} />
          </section>
          <section className="card">
            <div className="rows">
              <Outline />
            </div>
          </section>
          <section className="card">
            <h2>Camera</h2>
            <VideoRows refresh={track} />
          </section>
        </>
      )}
    </Preview>
  );
}

export function AudioSettings({ inCall = false }: { inCall?: boolean }) {
  const s = useSettings();
  // During a call the microphone is already in use, and what it hears is nobody's business here.
  const { track, problem, meter } = useMicrophone(!inCall);
  return (
    <>
      <section className="card">
        <h2>Microphone</h2>
        <div className="rows">
          <DeviceChoice kind="audioinput" refresh={track} />
          {!inCall && (
            <>
              <div className="set-row">
                <span>
                  <b>Level</b>
                  <small>{problem || 'Say something. The bar should move.'}</small>
                </span>
                <span className="set-value">
                  <span className="meter" ref={meter} />
                </span>
              </div>
              <div className="set-row">
                <span>
                  <b>Hear yourself</b>
                  <small>Records 4 seconds and plays them back. Nothing is saved.</small>
                </span>
                <span className="set-value">
                  <TryMicrophone track={track} />
                </span>
              </div>
            </>
          )}
          <Switch
            label="Remove background noise"
            hint="Turn it off for music."
            checked={s.noiseSuppression}
            onChange={toggle('noiseSuppression')}
          />
          <Switch label="Adjust my volume by itself" checked={s.autoGain} onChange={toggle('autoGain')} />
          <Switch label="Join muted" checked={s.joinMuted} onChange={toggle('joinMuted')} />
        </div>
      </section>
      <section className="card">
        <h2>Speaker</h2>
        <DeviceChoice kind="audiooutput" refresh={track}>
          <button type="button" className="btn small" onClick={() => play('test')}>
            <SpeakerHigh size={16} weight="fill" /> Test
          </button>
        </DeviceChoice>
      </section>
    </>
  );
}

const RECORD_MS = 4000;

/** Records a few seconds and plays them back, which is the only honest answer to "how do I sound?". */
function TryMicrophone({ track }: { track: LocalAudioTrack | null }) {
  const [state, setState] = useState<'idle' | 'recording' | 'playing'>('idle');
  const stop = useRef<() => void>(() => {});
  useEffect(() => () => stop.current(), []);
  if (typeof MediaRecorder === 'undefined') return null;

  const start = () => {
    if (!track) return;
    const recorder = new MediaRecorder(new MediaStream([track.mediaStreamTrack]));
    const parts: Blob[] = [];
    const timer = setTimeout(() => recorder.state === 'recording' && recorder.stop(), RECORD_MS);
    let cancelled = false;
    recorder.ondataavailable = (e) => parts.push(e.data);
    recorder.onstop = () => {
      clearTimeout(timer);
      if (cancelled) return;
      const url = URL.createObjectURL(new Blob(parts, { type: recorder.mimeType }));
      const audio = new Audio(url);
      let over = false;
      const done = () => {
        if (over) return;
        over = true;
        audio.pause();
        URL.revokeObjectURL(url);
        setState('idle');
      };
      audio.onended = done;
      stop.current = done;
      setState('playing');
      // Some browsers cannot choose, and a chosen speaker may be unplugged. Then it is the computer's own.
      const chosen = audio.setSinkId?.(getSettings().speakerId) ?? Promise.resolve();
      chosen
        .catch(() => {})
        .then(() => (over ? undefined : audio.play()))
        .catch(done);
    };
    stop.current = () => {
      cancelled = true;
      if (recorder.state === 'recording') recorder.stop();
      setState('idle');
    };
    recorder.start();
    setState('recording');
  };

  return (
    <button
      type="button"
      className="btn small"
      disabled={!track}
      onClick={() => (state === 'idle' ? start() : stop.current())}
    >
      {state === 'idle' ? <Microphone size={16} weight="fill" /> : <Stop size={16} weight="fill" />}
      {{ idle: 'Record a test', recording: 'Recording…', playing: 'Playing…' }[state]}
    </button>
  );
}

/** The settings that matter around a call, small enough for a sheet. */
export function QuickSettings({ inCall, onEffects }: { inCall: boolean; onEffects: () => void }) {
  const [tab, setTab] = useState<'audio' | 'video' | 'general'>('audio');
  return (
    <div className="sheet-body quick">
      <Segments
        label="Settings"
        value={tab}
        options={[
          { id: 'audio', label: 'Audio' },
          { id: 'video', label: 'Video' },
          { id: 'general', label: 'General' },
        ]}
        onChange={setTab}
      />
      {tab === 'audio' && <AudioSettings inCall={inCall} />}
      {tab === 'video' && (
        <section className="card">
          <VideoRows />
          <button type="button" className="btn" onClick={onEffects}>
            <Sparkle size={18} weight="fill" /> Backgrounds and effects
          </button>
        </section>
      )}
      {tab === 'general' && <GeneralSettings />}
    </div>
  );
}
