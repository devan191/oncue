// Background effects run in the browser. Their runtime and models are served from this site, not from a CDN.
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const web = path.join(import.meta.dirname, '..');
const target = path.join(web, 'public/vision');
const require = createRequire(import.meta.url);
const runtime = path.join(path.dirname(require.resolve('@mediapipe/tasks-vision')), 'wasm');
mkdirSync(target, { recursive: true });
for (const file of ['vision_wasm_internal.js', 'vision_wasm_internal.wasm']) {
  if (!existsSync(path.join(target, file))) cpSync(path.join(runtime, file), path.join(target, file));
}
for (const file of ['selfie_segmenter.tflite', 'portrait.json', 'portrait.bin']) {
  cpSync(path.join(web, 'assets', file), path.join(target, file));
}
