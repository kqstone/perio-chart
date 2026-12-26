import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

export default defineConfig({
  resolve: {
    alias: [
      {
        find: '@kqstone/perio-chart/dsl-random',
        replacement: resolve(__dirname, 'packages/perio-chart/src/dsl/extensions/random.ts'),
      },
      {
        find: '@kqstone/perio-chart/dsl',
        replacement: resolve(__dirname, 'packages/perio-chart/src/dsl/index.ts'),
      },
      {
        find: '@kqstone/perio-chart',
        replacement: resolve(__dirname, 'packages/perio-chart/src/index.ts'),
      },
    ],
  },
  test: {
    include: ['packages/*/tests/**/*.test.ts', 'apps/*/tests/**/*.test.ts'],
  },
});
