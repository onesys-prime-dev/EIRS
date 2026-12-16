import { defineConfig } from 'vitest/config';

// Unit tests: no database, no network. Database tests are in vitest.db.config.ts.
export default defineConfig({
  resolve: { conditions: ['@eirs/source'] },
  ssr: { resolve: { conditions: ['@eirs/source'] } },
  test: {
    include: ['packages/*/src/**/*.test.ts', 'apps/*/src/**/*.test.ts'],
    exclude: ['**/*.db.test.ts', '**/node_modules/**', '**/dist/**'],
    environment: 'node',
  },
});
