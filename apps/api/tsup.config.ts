import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/main.ts', 'src/migrate.ts'],
  format: 'esm',
  target: 'node22',
  clean: true,
  sourcemap: true,
  // Workspace packages are TypeScript source, so they are compiled into the bundle.
  noExternal: [/^@interject\//],
});
