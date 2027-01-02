import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

export default defineConfig({
  // Docker/web deployment serves the workbench under /app/ (VITE_BASE=/app/);
  // desktop builds keep the default root base.
  base: process.env.VITE_BASE || '/',
  root: resolve(__dirname),
  plugins: [react()],
  resolve: {
    alias: [
      // Desktop (Electron) build: keep account-ui out of the bundle; the
      // local multi-user gate never renders web auth forms.
      ...(process.env.VITE_DESKTOP === '1'
        ? [
            {
              find: /^@kqstone\/account-ui-react$/,
              replacement: resolve(__dirname, 'src/accountUiStub.tsx'),
            },
          ]
        : []),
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
        find: '@kqstone/perio-voice/styles.css',
        replacement: resolve(__dirname, '../../packages/perio-voice/src/styles/voice-panel.css'),
      },
      {
        find: '@kqstone/perio-voice/llm',
        replacement: resolve(__dirname, '../../packages/perio-voice/src/llm/index.ts'),
      },
      {
        find: /^@kqstone\/perio-voice$/,
        replacement: resolve(__dirname, '../../packages/perio-voice/src/index.ts'),
      },
      {
        find: /^@kqstone\/perio-chart$/,
        replacement: resolve(__dirname, '../../packages/perio-chart/src/index.ts'),
      },
    ],
  },
  server: {
    port: 5174,
    proxy: {
      '/api': {
        target: 'http://localhost:8000',
        changeOrigin: true,
      },
    },
  },
});
