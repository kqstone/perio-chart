import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'playground',
  plugins: [react()],
  build: {
    outDir: '../dist-playground',
    emptyOutDir: true,
  },
  server: {
    port: 3020,
  },
});
