import { defineConfig } from 'vite';

export default defineConfig({
  root: 'web',
  base: '/',
  build: {
    outDir: '../dist/web',
    emptyOutDir: true,
    target: 'es2020',
  },
  server: {
    host: true,
    // During `npm run dev:web`, proxy API calls to a running desktop app.
    proxy: {
      '/ws': { target: 'ws://127.0.0.1:7420', ws: true },
      '/api': 'http://127.0.0.1:7420',
      '/dl': 'http://127.0.0.1:7420',
    },
  },
});
