import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

export default defineConfig({
  root: resolve(__dirname),
  plugins: [react()],
  resolve: {
    alias: [
      {
        find: '@kqstone/perio-chart/css',
        replacement: resolve(__dirname, '../../packages/perio-chart/src/PerioChart.css'),
      },
      {
        find: '@kqstone/perio-chart/dsl-random',
        replacement: resolve(__dirname, '../../packages/perio-chart/src/dsl/extensions/random.ts'),
      },
      {
        find: '@kqstone/perio-chart/dsl',
        replacement: resolve(__dirname, '../../packages/perio-chart/src/dsl/index.ts'),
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

