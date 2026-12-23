import { defineConfig } from 'vitest/config';

// Sessions run in real time, because timing is what they are testing.
export default defineConfig({ test: { testTimeout: 20_000, hookTimeout: 20_000 } });
