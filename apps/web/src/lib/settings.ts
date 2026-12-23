import { useSyncExternalStore } from 'react';
import { DEFAULT_LOOK, FILTERS, type Look } from './effects/look';
import { load, save } from './prefs';

export type Quality = 'low' | 'hd' | 'full';
interface Resolution {
  width: number;
  height: number;
  frameRate: number;
  aspectRatio: number;
}
const wide = (width: number, height: number, frameRate: number): Resolution => ({
  width,
  height,
  frameRate,
  aspectRatio: width / height,
});
/** Written out, and not taken from livekit-client: every page reads the settings, only calls need that library. */
export const QUALITY: Record<Quality, { label: string; resolution: Resolution }> = {
  low: { label: 'Data saver, 360p', resolution: wide(640, 360, 20) },
  hd: { label: 'HD, 720p', resolution: wide(1280, 720, 30) },
  full: { label: 'Full HD, 1080p', resolution: wide(1920, 1080, 30) },
};

/** Choices that belong to this browser: its camera, its speakers, its screen. Guests have them too. */
export interface Settings {
  theme: 'system' | 'light' | 'dark';
  sounds: boolean;
  spaceToTalk: boolean;
  captions: boolean;
  captionSize: 'small' | 'medium' | 'large';
  joinMuted: boolean;
  joinCameraOff: boolean;
  mirror: boolean;
  hideSelf: boolean;
  quality: Quality;
  cameraId: string;
  micId: string;
  speakerId: string;
  noiseSuppression: boolean;
  autoGain: boolean;
  /** How carefully the person is cut out: by itself, always the fine way, or always the light way. */
  outline: 'auto' | 'fine' | 'light';
  look: Look;
}

const DEFAULTS: Settings = {
  theme: 'system',
  sounds: true,
  spaceToTalk: true,
  captions: true,
  captionSize: 'medium',
  joinMuted: false,
  joinCameraOff: false,
  mirror: true,
  hideSelf: false,
  quality: 'hd',
  cameraId: '',
  micId: '',
  speakerId: '',
  noiseSuppression: true,
  autoGain: true,
  outline: 'auto',
  look: DEFAULT_LOOK,
};

/** What was stored may come from another version, so only values that still exist are used. */
function complete(stored: Partial<Settings>): Settings {
  const s = { ...DEFAULTS, ...stored, look: { ...DEFAULT_LOOK, ...stored.look } };
  if (!(s.quality in QUALITY)) s.quality = DEFAULTS.quality;
  if (!(s.look.filter in FILTERS)) s.look.filter = 'none';
  return s;
}

let current: Settings | null = null;
type Listener = (now: Settings, before: Settings) => void;
const listeners = new Set<Listener>();

export function getSettings(): Settings {
  if (typeof window === 'undefined') return DEFAULTS;
  current ??= complete(load('settings', {}));
  return current;
}
function replace(next: Settings) {
  const before = getSettings();
  current = next;
  for (const l of listeners) l(next, before);
}
export function changeSettings(change: Partial<Settings>): void {
  replace({ ...getSettings(), ...change });
  save('settings', current);
}
export const changeLook = (change: Partial<Look>): void =>
  changeSettings({ look: { ...getSettings().look, ...change } });

export function onSettings(listener: Listener): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

if (typeof window !== 'undefined') {
  // Another tab changed something.
  window.addEventListener('storage', (e) => {
    if (e.key === 'interject:settings') replace(complete(load('settings', {})));
  });
  onSettings(({ theme }) => {
    if (theme === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
  });
}
export const useSettings = (): Settings => useSyncExternalStore(onSettings, getSettings, () => DEFAULTS);
