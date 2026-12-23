// Makes the small files in public/backdrops from the originals in assets/backdrops. Only needed after changing one:
//   node scripts/backdrops.mjs      (needs ffmpeg)
import { execFileSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const web = path.join(import.meta.dirname, '..');
const from = path.join(web, 'assets/backdrops');
/** The same as BackdropWidth in src/lib/effects/backdrops.ts: thumbnails, then backgrounds. */
const WIDTHS = [160, 320, 640, 1280];

for (const file of readdirSync(from).filter((f) => f.endsWith('.jpg'))) {
  for (const width of WIDTHS) {
    const to = path.join(web, 'public/backdrops', `${path.parse(file).name}-${width}.avif`);
    execFileSync('ffmpeg', [
      ...['-v', 'error', '-y', '-i', path.join(from, file)],
      ...['-vf', `scale=${width}:-2:flags=lanczos`, '-pix_fmt', 'yuv420p'],
      ...['-c:v', 'libaom-av1', '-still-picture', '1', '-crf', '26', '-cpu-used', '4'],
      to,
    ]);
    console.log(path.basename(to), statSync(to).size);
  }
}
