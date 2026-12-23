import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Written by `pnpm hearing:setup` once the model has understood a recording quickly enough on this computer. */
export interface Installed {
  /** For people: "Qwen3-ASR 1.7B". */
  name: string;
  program: string;
  model: string;
  /** The part of the model that listens. The other one writes. */
  ears: string;
}

const NOTE = 'ready.json';
const bundled = import.meta.url.includes('/dist/');

export function hearingFolder(): string {
  return (
    process.env.HEARING_MODEL_PATH ??
    fileURLToPath(new URL(bundled ? '../models/hearing' : '../../models/hearing', import.meta.url))
  );
}

export const noteFile = (folder: string) => path.join(folder, NOTE);

/** Paths in the note are relative, so the project can be moved. */
export function hearingInstalled(folder = hearingFolder()): Installed | null {
  try {
    const note = JSON.parse(readFileSync(noteFile(folder), 'utf8')) as Installed;
    const at = (file: string) => path.join(folder, file);
    const found = { name: note.name, program: at(note.program), model: at(note.model), ears: at(note.ears) };
    return [found.program, found.model, found.ears].every(existsSync) ? found : null;
  } catch {
    return null;
  }
}
