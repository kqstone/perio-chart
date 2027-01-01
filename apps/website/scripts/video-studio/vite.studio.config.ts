import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname);
const REPO = resolve(ROOT, '../../../..');

export default defineConfig({
  root: ROOT,
  publicDir: resolve(REPO, 'apps/website/public'),
  plugins: [react()],
  resolve: {
    alias: [
      {
        find: '@kqstone/perio-chart/dsl',
        replacement: resolve(REPO, 'packages/perio-chart/src/dsl/index.ts'),
      },
      {
        find: '@kqstone/perio-chart/css',
        replacement: resolve(REPO, 'packages/perio-chart/src/PerioChart.css'),
      },
      {
        find: /^@kqstone\/perio-chart$/,
        replacement: resolve(REPO, 'packages/perio-chart/src/index.ts'),
      },
      {
        find: 'antd',
        replacement: resolve(REPO, 'apps/web/node_modules/antd'),
      },
      {
        find: '@ant-design/icons',
        replacement: resolve(REPO, 'apps/web/node_modules/@ant-design/icons'),
      },
      {
        find: 'react',
        replacement: resolve(REPO, 'apps/web/node_modules/react'),
      },
      {
        find: 'react-dom',
        replacement: resolve(REPO, 'apps/web/node_modules/react-dom'),
      },
    ],
    dedupe: ['react', 'react-dom', 'antd'],
  },
  server: {
    host: '127.0.0.1',
    port: 3099,
    strictPort: true,
    fs: {
      allow: [REPO],
    },
  },
});
