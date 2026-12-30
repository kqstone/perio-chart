import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

export default defineConfig({
  root: resolve(__dirname),
  base: '/',
  plugins: [react()],
  resolve: {
    alias: [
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
    port: 3030,
  },
});
