import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

export default defineConfig({
  root: resolve(__dirname),
  plugins: [react()],
  resolve: {
    alias: [
      {
        find: '@kqstone/dsl-ext-runtime',
        replacement: resolve(__dirname, '../../packages/dsl-ext-runtime/src/index.ts'),
      },
      {
        find: '@kqstone/perio-chart/css',
        replacement: resolve(__dirname, '../../packages/perio-chart/src/PerioChart.css'),
      },
      {
        find: '@kqstone/perio-chart/dsl',
        replacement: resolve(__dirname, '../../packages/perio-chart/src/dsl/index.ts'),
      },
      {
        find: '@kqstone/perio-chart/package',
        replacement: resolve(__dirname, '../../packages/perio-chart/src/package/index.ts'),
      },
      {
        find: /^@kqstone\/perio-chart$/,
        replacement: resolve(__dirname, '../../packages/perio-chart/src/index.ts'),
      },
    ],
  },
  build: {
    outDir: resolve(__dirname, 'dist'),
    emptyOutDir: true,
  },
  server: {
    port: 5175,
    host: true,
  },
});

