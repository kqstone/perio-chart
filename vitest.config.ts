import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

export default defineConfig({
  resolve: {
    alias: [
      {
        find: '@kqstone/dsl-ext-runtime/node',
        replacement: resolve(__dirname, 'packages/dsl-ext-runtime/src/node.ts'),
      },
      {
        find: '@kqstone/dsl-ext-runtime',
        replacement: resolve(__dirname, 'packages/dsl-ext-runtime/src/index.ts'),
      },
      {
        find: '@kqstone/perio-chart/dsl',
        replacement: resolve(__dirname, 'packages/perio-chart/src/dsl/index.ts'),
      },
      {
        find: '@kqstone/perio-chart/package',
        replacement: resolve(__dirname, 'packages/perio-chart/src/package/index.ts'),
      },
      {
        find: '@kqstone/perio-voice/llm',
        replacement: resolve(__dirname, 'packages/perio-voice/src/llm/index.ts'),
      },
      {
        find: '@kqstone/perio-voice/styles.css',
        replacement: resolve(__dirname, 'packages/perio-voice/src/styles/voice-panel.css'),
      },
      {
        find: /^@kqstone\/perio-voice$/,
        replacement: resolve(__dirname, 'packages/perio-voice/src/index.ts'),
      },
      {
        find: '@kqstone/perio-chart',
        replacement: resolve(__dirname, 'packages/perio-chart/src/index.ts'),
      },
    ],
  },
  test: {
    include: ['packages/*/tests/**/*.test.ts', 'apps/*/tests/**/*.test.ts', 'extensions/*/tests/**/*.test.ts'],
  },
});
