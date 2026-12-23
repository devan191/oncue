import { getSettings } from './settings';

/** Short, soft tones made on the spot, so there are no audio files to load. */
type Sound = 'join' | 'leave' | 'message' | 'hand' | 'waiting' | 'test';

const NOTES: Record<Sound, Array<[frequency: number, at: number]>> = {
  join: [
    [523, 0],
    [784, 0.09],
  ],
  leave: [
    [659, 0],
    [440, 0.09],
  ],
  message: [[880, 0]],
  hand: [
    [587, 0],
    [740, 0.07],
    [880, 0.14],
  ],
  test: [
    [523, 0],
    [659, 0.16],
    [784, 0.32],
    [1047, 0.48],
  ],
  waiting: [
    [698, 0],
    [698, 0.18],
  ],
};

let context: AudioContext | null = null;
let last = 0;

export function play(sound: Sound): void {
  if (!getSettings().sounds && sound !== 'test') return;
  // Several people arriving at once should be one chime, not ten.
  if (performance.now() - last < 250) return;
  last = performance.now();
  try {
    context ??= new AudioContext();
    // Chrome and Edge can send it to the chosen speaker. Elsewhere it uses the system's.
    (context as AudioContext & { setSinkId?: (id: string) => Promise<void> })
      .setSinkId?.(getSettings().speakerId)
      .catch(() => {});
    const loud = sound === 'test' ? 0.14 : 0.05;
    const start = context.currentTime + 0.02;
    for (const [frequency, at] of NOTES[sound]) {
      const tone = context.createOscillator();
      const gain = context.createGain();
      tone.type = 'sine';
      tone.frequency.value = frequency;
      gain.gain.setValueAtTime(0, start + at);
      gain.gain.linearRampToValueAtTime(loud, start + at + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + at + 0.38);
      tone.connect(gain).connect(context.destination);
      tone.start(start + at);
      tone.stop(start + at + 0.4);
    }
  } catch {
    // Sounds are a nicety.
  }
}
