import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { main: 'src/main.ts', 'voice-process': 'src/voice/process.ts' },
  format: 'esm',
  target: 'node22',
  clean: true,
  sourcemap: true,
  noExternal: [/^@interject\//],
});
