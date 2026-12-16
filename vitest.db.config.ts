import { defineConfig } from 'vitest/config';

// Database tests: need MySQL and the eirs_test schema (see README). Run one file at a time.
export default defineConfig({
  resolve: { conditions: ['@eirs/source'] },
  ssr: { resolve: { conditions: ['@eirs/source'] } },
  test: {
    include: ['packages/*/src/**/*.db.test.ts', 'apps/*/src/**/*.db.test.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 30_000,
  },
});
