import { defineConfig } from 'vitest/config';

// Windows lance les programmes 3 à 4 fois moins vite : un test qui appelle Go dix fois y dépasse la minute.
const testTimeout = process.platform === 'win32' ? 480_000 : 60_000;

export default defineConfig({ test: { include: ['test/**/*.test.ts'], testTimeout, hookTimeout: 30_000, maxWorkers: 2, maxConcurrency: 3 } });
