import { defineConfig } from 'vite';

export default defineConfig({
  server: { port: 5173, open: false },
  build: { chunkSizeWarningLimit: 1000 }, // three.js alone is ~550 kB
});
