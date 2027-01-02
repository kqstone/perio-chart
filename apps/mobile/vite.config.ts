import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

export default defineConfig({
  root: resolve(__dirname),
  plugins: [react()],
  resolve: {
    alias: [
      // Standard Android flavor: exclude VoiceMobileWorkspace and voice CSS/engine (D9A).
      ...(process.env.VITE_VOICE_APP !== '1'
        ? [
            {
              find: /^\.\/VoiceMobileWorkspace$/,
              replacement: resolve(__dirname, 'src/voiceWorkspaceStub.tsx'),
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
  build: {
    outDir: resolve(__dirname, 'dist'),
    emptyOutDir: true,
  },
  server: {
    port: 5175,
    host: true,
  },
});

