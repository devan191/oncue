import type { LocalVideoTrack } from 'livekit-client';
import { isPlain, type Look } from './look';

/** Video effects are a large download, and most cameras run without them. */
let processor: Promise<typeof import('./processor')> | null = null;
let ready: typeof import('./processor') | null = null;

export async function applyLook(track: LocalVideoTrack, look: Look): Promise<void> {
  // Only as long as nothing was ever asked for. After that, "no effects" has to wait its turn behind the others.
  if (!processor && isPlain(look)) return;
  processor ??= import('./processor');
  try {
    ready = await processor;
  } catch (e) {
    processor = null;
    throw e;
  }
  return ready.applyLook(track, look);
}

export function compare(track: LocalVideoTrack | null, untouched: boolean): void {
  ready?.compare(track, untouched);
}
