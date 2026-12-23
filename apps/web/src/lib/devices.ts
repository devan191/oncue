'use client';

import type { LocalAudioTrack, LocalVideoTrack } from 'livekit-client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { applyLook } from './effects';
import { hidesRoom } from './effects/look';
import { whenIdle } from './later';
import { getSettings, QUALITY, type Settings, useSettings } from './settings';

export const cameraOptions = (s: Settings) => ({
  resolution: QUALITY[s.quality].resolution,
  ...(s.cameraId ? { deviceId: s.cameraId } : {}),
});
export const micOptions = (s: Settings) => ({
  // Not a choice: without it Nova hears itself through everyone's speakers.
  echoCancellation: true,
  noiseSuppression: s.noiseSuppression,
  autoGainControl: s.autoGain,
  ...(s.micId ? { deviceId: s.micId } : {}),
});

export function explain(e: Error, what: 'camera' | 'microphone'): string {
  if (e.name === 'NotAllowedError') return `Your browser is blocking the ${what}. Allow it from the address bar.`;
  if (e.name === 'NotReadableError') return `Another app is using your ${what}. Close it and try again.`;
  if (e.name === 'NotFoundError' || e.name === 'OverconstrainedError') return `No ${what} found.`;
  return `The ${what} could not start.`;
}

export class EffectsFailed extends Error {}

/**
 * The camera with its effects already running. If the room was to be hidden and cannot be, there is no
 * picture at all rather than one that shows it.
 */
export async function openCamera(s: Settings = getSettings()): Promise<LocalVideoTrack> {
  // Loaded next to the page and not before it, so that the page can be used while the camera starts.
  const { createLocalVideoTrack } = await import('livekit-client');
  const track = await createLocalVideoTrack(cameraOptions(s)).catch((e: Error) => {
    // A camera that was unplugged since last time should not leave somebody without one.
    if (!s.cameraId || e.name === 'NotAllowedError') throw e;
    return createLocalVideoTrack(cameraOptions({ ...s, cameraId: '' }));
  });
  try {
    await applyLook(track, s.look);
  } catch (e) {
    console.warn('Video effects could not start', e);
    if (hidesRoom(s.look)) {
      track.stop();
      throw new EffectsFailed('Your background could not be hidden, so the camera stayed off.');
    }
  }
  return track;
}

/** Your camera on a page of its own: before a call, and in the settings. */
export function useCamera(on: boolean) {
  const { cameraId, quality, look } = useSettings();
  const [track, setTrack] = useState<LocalVideoTrack | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const video = useRef<HTMLVideoElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: another camera or size means starting over
  useEffect(() => {
    if (!on) return;
    let mine: LocalVideoTrack | null = null;
    let gone = false;
    setBusy(true);
    openCamera().then(
      (t) => {
        if (gone) return t.stop();
        mine = t;
        setTrack(t);
        setProblem('');
        setBusy(false);
      },
      (e: Error) => {
        if (gone) return;
        setProblem(e instanceof EffectsFailed ? e.message : explain(e, 'camera'));
        setBusy(false);
      },
    );
    return () => {
      gone = true;
      mine?.stop();
      setTrack(null);
    };
  }, [on, cameraId, quality]);

  useEffect(() => {
    const el = video.current;
    if (!track || !el) return;
    track.attach(el);
    return () => void track.detach(el);
  }, [track]);

  useEffect(() => {
    if (!track) return;
    let gone = false;
    setBusy(true);
    applyLook(track, look).then(
      () => !gone && setBusy(false),
      () => {
        if (gone) return;
        setProblem('Video effects could not start on this computer.');
        setBusy(false);
      },
    );
    return () => {
      gone = true;
    };
  }, [track, look]);

  return { video, track, problem, busy };
}

/**
 * One for all level meters. Starting the browser's audio system holds up the page for a fifth of a second, so it
 * happens once, and when nothing else is going on.
 */
const meterAudio = {
  context: null as AudioContext | null,
  users: 0,
  async open(): Promise<AudioContext> {
    this.users++;
    if (!this.context) await new Promise<void>((r) => void whenIdle(r));
    this.context ??= new AudioContext();
    if (this.users > 0) void this.context.resume();
    return this.context;
  },
  close(): void {
    if (--this.users === 0) void this.context?.suspend();
  },
};

/** Your microphone, with its level written to a CSS variable so that nothing re-renders 60 times a second. */
export function useMicrophone(on: boolean) {
  const { micId, noiseSuppression, autoGain } = useSettings();
  const [track, setTrack] = useState<LocalAudioTrack | null>(null);
  const [problem, setProblem] = useState('');
  const meters = useRef(new Set<HTMLElement>());

  // biome-ignore lint/correctness/useExhaustiveDependencies: another microphone or treatment means starting over
  useEffect(() => {
    if (!on) return;
    let mine: LocalAudioTrack | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    let metered = false;
    let frame = 0;
    let gone = false;
    (async () => {
      try {
        const { createLocalAudioTrack } = await import('livekit-client');
        if (gone) return;
        mine = await createLocalAudioTrack(micOptions(getSettings()));
        if (gone) return mine.stop();
        setTrack(mine);
        setProblem('');
        metered = true;
        const context = await meterAudio.open();
        if (gone) return;
        const analyser = context.createAnalyser();
        analyser.fftSize = 512;
        source = context.createMediaStreamSource(new MediaStream([mine.mediaStreamTrack]));
        source.connect(analyser);
        const data = new Float32Array(analyser.fftSize);
        const draw = () => {
          analyser.getFloatTimeDomainData(data);
          const rms = Math.sqrt(data.reduce((s, v) => s + v * v, 0) / data.length);
          for (const m of meters.current) m.style.setProperty('--level', String(Math.min(1, rms * 7)));
          frame = requestAnimationFrame(draw);
        };
        draw();
      } catch (e) {
        if (!gone) setProblem(explain(e as Error, 'microphone'));
      }
    })();
    return () => {
      gone = true;
      cancelAnimationFrame(frame);
      mine?.stop();
      source?.disconnect();
      if (metered) meterAudio.close();
      setTrack(null);
    };
  }, [on, micId, noiseSuppression, autoGain]);

  const meter = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    meters.current.add(el);
    return () => void meters.current.delete(el);
  }, []);
  return { track, problem, meter };
}

/** Devices of one kind, kept up to date as things are plugged in. Names are hidden until access is allowed. */
export function useDevices(kind: MediaDeviceKind, refresh?: unknown): MediaDeviceInfo[] {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: names appear once access is given
  useEffect(() => {
    const read = () =>
      navigator.mediaDevices
        ?.enumerateDevices()
        .then((all) => setDevices(all.filter((d) => d.kind === kind && d.deviceId)))
        .catch(() => {});
    void read();
    navigator.mediaDevices?.addEventListener('devicechange', read);
    return () => navigator.mediaDevices?.removeEventListener('devicechange', read);
  }, [kind, refresh]);
  return devices;
}

/** The part of a device's name people know it by: without "Default - " and the "(04f2:b6be)" at the end. */
export const deviceLabel = (d: MediaDeviceInfo, fallback: string) =>
  d.label.replace(/^(Default|Communications) - /, '').replace(/ \([0-9a-f]{4}:[0-9a-f]{4}\)$/i, '') || fallback;
