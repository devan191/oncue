import { VOICE_CLIP_MAX_SECONDS, VOICE_CLIP_MIN_SECONDS, VOICE_SAMPLE_RATE } from '@interject/contracts';
import { getSettings } from './settings';

export interface Take {
  wav: Blob;
  seconds: number;
  /** What to do differently, or empty if the recording is good. */
  advice: string;
}
export interface Recorder {
  finish(): Promise<Take>;
  cancel(): void;
}

// Raw samples, because the compression browsers record with takes away part of what makes a voice.
const WORKLET = `registerProcessor('take', class extends AudioWorkletProcessor {
  process([input]) { if (input[0]) this.port.postMessage(input[0].slice()); return true; }
});`;

const SLOWEST_START_MS = 6000;

/** `onLevel` gets the loudness, 0 to 1, about 40 times a second. */
export async function record(onLevel: (level: number) => void): Promise<Recorder> {
  const { micId } = getSettings();
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      ...(micId ? { deviceId: micId } : {}),
      channelCount: 1,
      // Nothing is playing, and removing an echo that is not there only colours the voice.
      echoCancellation: false,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });
  const context = new AudioContext();
  const parts: Float32Array[] = [];
  let length = 0;
  let pending = 0;
  let count = 0;
  const release = () => {
    for (const t of stream.getTracks()) t.stop();
    void context.close().catch(() => {});
  };
  const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
  try {
    await context.audioWorklet.addModule(url);
  } catch (e) {
    release();
    throw e;
  } finally {
    URL.revokeObjectURL(url);
  }
  let heard = () => {};
  const started = new Promise<void>((resolve) => {
    heard = resolve;
    setTimeout(resolve, SLOWEST_START_MS);
  });
  const node = new AudioWorkletNode(context, 'take', { numberOfOutputs: 0 });
  node.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
    heard();
    if (length > context.sampleRate * VOICE_CLIP_MAX_SECONDS) return;
    parts.push(data);
    length += data.length;
    for (const v of data) pending += v * v;
    count += data.length;
    if (count >= context.sampleRate / 40) {
      onLevel(Math.min(1, Math.sqrt(pending / count) * 3.5));
      pending = count = 0;
    }
  };
  context.createMediaStreamSource(stream).connect(node);
  // Some computers take two or three seconds. Whoever starts reading before that loses the first words.
  await started;

  return {
    cancel: release,
    async finish() {
      const { sampleRate } = context;
      release();
      const whole = new Float32Array(length);
      let at = 0;
      for (const p of parts) {
        whole.set(p, at);
        at += p.length;
      }
      const sound = await resample(whole, sampleRate);
      return { wav: toWav(sound), seconds: sound.length / VOICE_SAMPLE_RATE, advice: advise(sound) };
    },
  };
}

async function resample(sound: Float32Array<ArrayBuffer>, rate: number): Promise<Float32Array> {
  const frames = Math.floor((sound.length / rate) * VOICE_SAMPLE_RATE);
  if (frames === 0) return new Float32Array(0);
  const offline = new OfflineAudioContext(1, frames, VOICE_SAMPLE_RATE);
  const buffer = offline.createBuffer(1, sound.length, rate);
  buffer.copyToChannel(sound, 0);
  const source = offline.createBufferSource();
  source.buffer = buffer;
  source.connect(offline.destination);
  source.start();
  return (await offline.startRendering()).getChannelData(0);
}

/** Simple checks at once. The agent looks more closely when it makes the voice. */
export function advise(x: Float32Array): string {
  if (x.length < VOICE_CLIP_MIN_SECONDS * VOICE_SAMPLE_RATE) return 'That was too short. Read the whole line.';
  const step = VOICE_SAMPLE_RATE / 50;
  const levels: number[] = [];
  let clipped = 0;
  for (let i = 0; i + step <= x.length; i += step) {
    let sum = 0;
    for (let k = i; k < i + step; k++) {
      const v = x[k] as number;
      sum += v * v;
      if (Math.abs(v) > 0.985) clipped++;
    }
    levels.push(Math.sqrt(sum / step));
  }
  levels.sort((a, b) => a - b);
  const at = (p: number) => levels[Math.floor(p * (levels.length - 1))] as number;
  if (at(0.85) < 0.006) return 'Almost nothing was recorded. Check which microphone is chosen under Audio.';
  if (clipped > x.length * 0.004) return 'That was too loud. Move back a little and read it again.';
  if (at(0.85) < 0.02) return 'That was quiet. Move closer and read it again.';
  if (at(0.85) / Math.max(at(0.08), 1e-5) < 5) return 'There is noise in the background. Try a quieter room.';
  return '';
}

export function toWav(x: Float32Array): Blob {
  const v = new DataView(new ArrayBuffer(44 + x.length * 2));
  const text = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i));
  };
  text(0, 'RIFF');
  v.setUint32(4, 36 + x.length * 2, true);
  text(8, 'WAVEfmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, VOICE_SAMPLE_RATE, true);
  v.setUint32(28, VOICE_SAMPLE_RATE * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  text(36, 'data');
  v.setUint32(40, x.length * 2, true);
  for (let i = 0; i < x.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x[i] as number)) * 32767, true);
  return new Blob([v], { type: 'audio/wav' });
}
