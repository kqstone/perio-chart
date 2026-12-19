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
      {
        find: '@kqstone/perio-chart/css',
        replacement: resolve(__dirname, '../../packages/perio-chart/src/PerioChart.css'),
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
